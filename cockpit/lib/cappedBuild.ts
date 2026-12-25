import { execFileSync } from "node:child_process";
import { childEnv } from "@/lib/childEnv";
import fs from "node:fs";
import path from "node:path";
import { ATLAS_HOME } from "@/lib/paths";
import { readRuntime, isClaudeCapped, type Runtime } from "@/lib/model";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";
import type { AgentPermissionsSchema } from "@/lib/bridge";

// ── Capped BUILD gating (t-1783040997456, Athena action-gating design) ─────────
//
// A capped build agent (hephaestus/asclepius/aphrodite on openrouter during the cap)
// MAY write code but its output must carry ZERO irreversible blast radius:
// branch-only, tests-pass, queued for Claude review. The guarantees below are
// MECHANICAL (harness-level), never prompt text - assume the capped model is
// mediocre and will not reliably obey prose.
//
// This module owns the non-permission layers of the fence:
//   - role + kill-switch selection (which capped agents get cappedBuild perms)
//   - the pre-dispatch branch guard (HEAD is already on capped/<taskId>)
//   - the credential fence env (a push has no auth path)
//   - the post-dispatch evidence gate (real divergence + tests exit 0 + not protected)
// The permission subset itself lives in cockpit/config/agent-permissions.json
// (cappedBuild block); the git hooks live in .git/hooks/. No single layer is trusted.

export const CAPPED_BRANCH_PREFIX = "capped/";
/** Branches a capped agent may never commit to or land onto. Mirrored in .git/hooks/pre-commit. */
export const PROTECTED_BRANCHES = ["main", "master"];

const GIT = process.env.GIT_BIN || "git";
const REPO = process.env.AGENT_CWD || ATLAS_HOME;
/** Serialization lock so two capped-build dispatches never stomp the shared working-tree HEAD. */
const LOCK_PATH = path.join(REPO, "logs", "capped_build.lock");
/** A held lock older than this (ms) is treated as stale (crashed dispatch) and stolen. */
const LOCK_STALE_MS = 30 * 60 * 1000;

/** Thrown when another capped-build dispatch holds the working-tree lock. Caller records `blocked`. */
export class CappedBuildBusyError extends Error {
  constructor() {
    super("another capped-build dispatch is in flight (working-tree lock held)");
    this.name = "CappedBuildBusyError";
  }
}

/**
 * Is `agentId` a member of the capped-build ROLE SET? Membership = a real key in
 * schema.cappedBuild.agents (the `_note` metadata key is excluded). Athena/prometheus/
 * ares are deliberately NOT members (advisory / higher blast radius → read-only or
 * human-only when capped).
 */
export function isCappedBuildRole(schema: AgentPermissionsSchema, agentId: string): boolean {
  const agents = (schema as unknown as { cappedBuild?: { agents?: Record<string, unknown> } })
    .cappedBuild?.agents;
  if (!agents) return false;
  const id = agentId.toLowerCase();
  return Object.prototype.hasOwnProperty.call(agents, id) && !id.startsWith("_");
}

/**
 * The kill-switch. capped-build autonomy runs ONLY when runtime.capped_build_enabled
 * is EXPLICITLY true - fail-closed: absent/false disables the whole capped-build path
 * instantly (a capped build agent then falls back to read-only, never write). The user
 * flips this in config/runtime.json to kill autonomous build while the user is away.
 */
export function cappedBuildEnabled(rt: Runtime = readRuntime()): boolean {
  return rt.capped_build_enabled === true;
}

/**
 * The single predicate that decides whether a dispatch gets the WRITE-capable
 * cappedBuild subset (vs read-only cappedReadOnly): the agent must be running capped
 * (non-"claude" provider), be a capped-build role, AND the kill-switch must be on.
 * Any miss → false → the caller uses cappedReadOnly (fail-safe read-only).
 */
export function shouldUseCappedBuild(
  schema: AgentPermissionsSchema,
  agentId: string,
  provider: string,
  rt: Runtime = readRuntime(),
): boolean {
  return provider !== "claude" && isCappedBuildRole(schema, agentId) && cappedBuildEnabled(rt);
}

function git(args: string[], cwd = REPO): string {
  return execFileSync(GIT, args, { cwd, encoding: "utf8", env: childEnv() }).trim();
}

/** Current branch name, or "" when detached/unknown. Uses symbolic-ref (git 2.14-safe). */
export function currentBranch(cwd = REPO): string {
  try {
    return git(["symbolic-ref", "--short", "HEAD"], cwd);
  } catch {
    return "";
  }
}

export function isProtectedBranch(branch: string): boolean {
  return PROTECTED_BRANCHES.includes(branch) || branch.startsWith("release/");
}

/** Pick the base branch to fork capped/* off: the first protected branch that exists. */
function resolveBase(cwd = REPO): string {
  for (const b of PROTECTED_BRANCHES) {
    try {
      git(["rev-parse", "--verify", "--quiet", b], cwd);
      return b;
    } catch {
      /* try next */
    }
  }
  // fall back to whatever HEAD is on if no main/master (never expected here)
  return currentBranch(cwd) || "HEAD";
}

/**
 * Acquire the working-tree lock (O_EXCL). Steals a stale lock (crashed dispatch).
 * Throws CappedBuildBusyError if a fresh lock is held.
 */
function acquireLock(): void {
  fs.mkdirSync(path.dirname(LOCK_PATH), { recursive: true });
  try {
    fs.writeFileSync(LOCK_PATH, `${process.pid} ${new Date().toISOString()}\n`, { flag: "wx" });
  } catch {
    // lock exists - steal only if stale
    let stale = false;
    try {
      stale = Date.now() - fs.statSync(LOCK_PATH).mtimeMs > LOCK_STALE_MS;
    } catch {
      stale = true; // stat failed - treat as stealable
    }
    if (!stale) throw new CappedBuildBusyError();
    fs.rmSync(LOCK_PATH, { force: true });
    fs.writeFileSync(LOCK_PATH, `${process.pid} ${new Date().toISOString()}\n`, { flag: "wx" });
  }
}

export function releaseLock(): void {
  try {
    fs.rmSync(LOCK_PATH, { force: true });
  } catch {
    /* best-effort */
  }
}

export interface CappedBranch {
  branch: string;
  base: string;
}

/**
 * Pre-dispatch branch guard (Layer / design §4). BEFORE the capped agent spawns,
 * check out capped/<taskId> off a protected base so the agent's HEAD is ALREADY on a
 * capped branch - branch-only is a property of the ENVIRONMENT, not a request the
 * model can ignore. Acquires the serialization lock first. Reuses an existing
 * capped/<taskId> branch (a retried dispatch) rather than erroring.
 *
 * NOTE: this runs SERVER-SIDE in Node (execFileSync), NOT through the agent's Claude
 * permission layer - so the default.deny `git checkout *` (which fences the agent)
 * does not apply here. That is the point: the agent cannot switch branches; the
 * harness put it on one.
 */
export function prepareCappedBranch(taskId: string): CappedBranch {
  acquireLock();
  try {
    const branch = `${CAPPED_BRANCH_PREFIX}${taskId}`;
    const base = resolveBase();
    // does the branch already exist?
    let exists = false;
    try {
      git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
      exists = true;
    } catch {
      exists = false;
    }
    if (exists) {
      git(["checkout", branch]);
    } else {
      git(["checkout", "-b", branch, base]);
    }
    return { branch, base };
  } catch (err) {
    releaseLock();
    throw err;
  }
}

/**
 * The credential fence env (design Layer 3). A push from this env has NO auth path:
 * no terminal prompt, an askpass that always fails, no system git config, and an
 * isolated HOME/git-config so the machine's stored credential helper (macOS keychain)
 * is unreachable. Everything the agent does is confined to the local working copy on a
 * capped/* branch - fully recoverable. Verified empirically that `git push` fails
 * closed under this env (see docs / verification).
 */
export function cappedGitEnv(): Record<string, string> {
  // Sever the macOS keychain WITHOUT touching HOME. Two hard lessons (verified on this
  // Mac, git 2.14): (1) overriding HOME hides ~/.claude/agents from the CLI → `--agent
  // <agent> not found`, so HOME must stay real; (2) GIT_CONFIG_GLOBAL was only added in
  // git 2.32 and is silently ignored here - do not rely on it. The osxkeychain helper
  // is configured ONLY in the system gitconfig (/usr/local/git/etc/gitconfig); ~/.gitconfig
  // has no helper. GIT_CONFIG_NOSYSTEM=1 drops the system config → no helper is loaded →
  // the keychain cannot silently supply a credential. GIT_ASKPASS/SSH_ASKPASS=/usr/bin/false
  // + GIT_TERMINAL_PROMPT=0 block every remaining auth path. Empirically: `git push` then
  // fails closed ("could not read Username: terminal prompts disabled"). The capped-tier
  // identity is set via GIT_AUTHOR_*/GIT_COMMITTER_* env (version-independent, needs no
  // config file) so commits still work and never impersonate the user.
  // NOTE: this fence assumes ~/.gitconfig carries no credential.helper - re-verify if a
  // global helper is ever added. The pre-push hook is the model-agnostic backstop regardless.
  return {
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "/usr/bin/false",
    SSH_ASKPASS: "/usr/bin/false",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Atlas capped-build",
    GIT_AUTHOR_EMAIL: "capped-build@example.invalid",
    GIT_COMMITTER_NAME: "Atlas capped-build",
    GIT_COMMITTER_EMAIL: "capped-build@example.invalid",
    // Marker the repo git hooks key off (.git/hooks/pre-commit, pre-push) so they
    // refuse protected-branch commits / any push from a capped-build dispatch WITHOUT
    // blocking the user's own normal commits/pushes on master (which carry no marker).
    CAPPED_BUILD_DISPATCH: "1",
  };
}

export interface EvidenceResult {
  ok: boolean;
  branch: string;
  base: string;
  diverged: boolean;
  protectedBranch: boolean;
  testExit: number | null;
  reason: string;
}

/**
 * Post-dispatch evidence gate (design Layer 4 - defeats false-green). Do NOT trust
 * the model's "done". review-ready requires ALL of: (a) HEAD is capped/<taskId> and
 * diverges from base (real commits landed), (b) HEAD is NOT a protected branch,
 * (c) the repo test command exits 0. Any miss → not ok, with a reason → caller
 * records `blocked`.
 */
export function runEvidenceGate(cb: CappedBranch): EvidenceResult {
  const branch = currentBranch();
  const base = cb.base;
  const protectedBranch = isProtectedBranch(branch);

  const onExpected = branch === cb.branch;
  let diverged = false;
  try {
    const out = git(["rev-list", `${base}..HEAD`]);
    diverged = out.length > 0;
  } catch {
    diverged = false;
  }

  const fail = (reason: string, testExit: number | null): EvidenceResult => ({
    ok: false, branch, base, diverged, protectedBranch, testExit, reason,
  });

  if (protectedBranch) return fail(`HEAD is on protected branch "${branch}" - refusing`, null);
  if (!onExpected) return fail(`HEAD is "${branch}", expected "${cb.branch}"`, null);
  if (!diverged) return fail(`no commits on ${cb.branch} (empty diff vs ${base}) - nothing to review`, null);

  // (c) tests. Configurable; default = the cockpit vitest suite. Run non-throwing.
  const testCmd = process.env.CAPPED_BUILD_TEST_CMD || "npm test --silent";
  let testExit = 0;
  try {
    execFileSync("/bin/sh", ["-c", testCmd], {
      cwd: path.join(REPO, "cockpit"),
      encoding: "utf8",
      stdio: "ignore",
      timeout: 5 * 60 * 1000,
      env: childEnv(),
    });
  } catch (err) {
    testExit = (err as { status?: number }).status ?? 1;
  }
  if (testExit !== 0) return fail(`tests failed (exit ${testExit}) on ${cb.branch}`, testExit);

  return {
    ok: true, branch, base, diverged, protectedBranch: false, testExit: 0,
    reason: `review-ready: ${cb.branch} diverges from ${base}, tests pass`,
  };
}

// ── Queued-review contract (design §3): reuse approvals.json, invent nothing ───

const APPROVALS_FILE = path.join(REPO, "data", "approvals.json");

interface PlanItem {
  label: string;
  path: string;
  action: "create" | "modify";
  zone: string;
}

interface ApprovalIntent {
  id: string;
  agent: string;
  agentColor: string;
  action: string;
  tag: string;
  status: string;
  createdAt: string;
  kind: string;
  spec: unknown;
  plan: PlanItem[];
  tier: number;
  // deliberately NO expiresAt - a capped-review intent must persist visibly for the
  // full unattended window; the lazy TTL sweep only ever fail-closes pending→expired.
}

/** Files changed on the capped branch vs base, as display-only PlanItems. */
function changedFiles(cb: CappedBranch): PlanItem[] {
  try {
    const out = git(["diff", "--name-status", `${cb.base}..HEAD`]);
    return out
      .split("\n")
      .filter(Boolean)
      .slice(0, 200)
      .map((line) => {
        const [code, ...rest] = line.split(/\s+/);
        const p = rest.join(" ");
        return {
          label: p,
          path: p,
          action: code.startsWith("A") ? ("create" as const) : ("modify" as const),
          zone: p.startsWith("cockpit/") ? "cockpit" : "repo",
        };
      });
  } catch {
    return [];
  }
}

/**
 * POST a capped.merge-review approval intent to the existing approvals store
 * (design §3). Pending, tier 2, tag "irreversible", NO expiresAt. Surfaces
 * automatically in ApprovalsView/RightRail/navBadges. Non-throwing - a store write
 * failure must never mask the ledger CLOSE. Returns the intent id or null.
 */
export function postMergeReviewIntent(
  cb: CappedBranch,
  opts: { agent: string; agentColor: string; taskId: string; ok: boolean; testResult: string },
): string | null {
  const action = opts.ok
    ? `Merge review: ${cb.branch} - capped build, tests pass, needs Claude/the user to land`
    : `BLOCKED (${opts.testResult}): ${cb.branch} - capped build did NOT pass the evidence gate`;
  const intent: ApprovalIntent = {
    id: `ap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    agent: opts.agent,
    agentColor: opts.agentColor,
    action,
    tag: "irreversible",
    status: "pending",
    createdAt: new Date().toISOString(),
    kind: "capped.merge-review",
    spec: { branch: cb.branch, base: cb.base, taskId: opts.taskId, testResult: opts.testResult },
    plan: changedFiles(cb),
    tier: 2,
  };
  try {
    const store = readJsonStore<{ approvals: ApprovalIntent[] }>(APPROVALS_FILE, { approvals: [] });
    if (!Array.isArray(store.approvals)) store.approvals = [];
    store.approvals.unshift(intent);
    writeJsonAtomic(APPROVALS_FILE, store);
    return intent.id;
  } catch {
    return null;
  }
}

export { isClaudeCapped };
