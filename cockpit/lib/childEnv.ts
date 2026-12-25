import * as cp from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { promisify } from "node:util";

/**
 * Environment variables that must never reach an agent or any other child
 * process the cockpit spawns. Agents can run `echo $VAR`, so a secret that
 * gates human-only actions (or the path to it) cannot live in their environment.
 */
export const CHILD_ENV_DENY = ["COCKPIT_APPROVER_TOKEN", "COCKPIT_APPROVER_TOKEN_FILE"] as const;

/** A copy of process.env (plus `extra`) with every denied variable removed. */
export function childEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const k of CHILD_ENV_DENY) delete env[k];
  return env;
}

/** promisify(execFile) that always hands the child a sanitized environment (string output). */
export function execFileClean(
  file: string,
  args: readonly string[] = [],
  opts: cp.ExecFileOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  const run = promisify(cp.execFile) as unknown as (
    f: string,
    a: readonly string[],
    o: object,
  ) => Promise<{ stdout: string; stderr: string }>;
  return run(file, args, { encoding: "utf8", ...opts, env: childEnv((opts.env as Record<string, string>) ?? {}) });
}

/**
 * The approver gate state lives on globalThis, not in a module variable:
 * Next bundles this file separately into the instrumentation hook and into
 * each route, so module-level state set at startup is invisible to the route.
 */
type Captured = { envToken: string | null; file: string | null };
const KEY = Symbol.for("atlas.cockpit.approver");
type G = typeof globalThis & { [KEY]?: Captured };

export type ApproverState = { enabled: boolean; token: string };

/**
 * Called once at server start (instrumentation.ts): remember how the token was
 * configured, then delete both variables from process.env so every child
 * process inherits a clean environment by default.
 */
export function captureApproverToken(): void {
  const g = globalThis as G;
  const envToken = process.env.COCKPIT_APPROVER_TOKEN;
  const file = process.env.COCKPIT_APPROVER_TOKEN_FILE;
  if (envToken !== undefined || file !== undefined) {
    g[KEY] = { envToken: envToken ?? null, file: file ?? null };
  }
  if (file !== undefined && !readTokenFile(file)) {
    // Never log the token or its value, only that the configured file is unusable.
    console.warn(
      "cockpit: COCKPIT_APPROVER_TOKEN_FILE is set but unusable (missing, empty, a symlink, not a regular file, not owned by this user, or group/world readable); every approval will be denied",
    );
  }
  for (const k of CHILD_ENV_DENY) delete process.env[k];
}

/**
 * Read the token file or return "" (which callers treat as deny). Refuses a
 * symlink (lstat, plus O_NOFOLLOW on open), anything that is not a regular
 * file, a file not owned by the current user, and one readable by group or others.
 */
function readTokenFile(file: string): string {
  let fd = -1;
  try {
    const l = lstatSync(file);
    if (l.isSymbolicLink() || !l.isFile()) return "";
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || (st.mode & 0o077) !== 0) return "";
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) return "";
    return readFileSync(fd, "utf-8").trim();
  } catch {
    return "";
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}

function readState(cfg: Captured): ApproverState {
  // File mode wins when both are set: it is the supported, preferred mode.
  if (cfg.file !== null) {
    return { enabled: true, token: readTokenFile(cfg.file) };
  }
  // Configured but empty or whitespace-only is a misconfiguration: enabled, no usable token.
  return { enabled: true, token: (cfg.envToken ?? "").trim() };
}

/**
 * {enabled:false} only when no token was ever configured. Whenever one was
 * configured but cannot be read, empty, or the file is group/world readable,
 * the state is {enabled:true, token:""}, which callers must treat as deny.
 */
export function getApproverState(): ApproverState {
  const captured = (globalThis as G)[KEY];
  if (captured) return readState(captured);
  const envToken = process.env.COCKPIT_APPROVER_TOKEN;
  const file = process.env.COCKPIT_APPROVER_TOKEN_FILE;
  if (envToken === undefined && file === undefined) return { enabled: false, token: "" };
  return readState({ envToken: envToken ?? null, file: file ?? null });
}
