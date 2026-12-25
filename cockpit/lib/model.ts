import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { paths, ATLAS_HOME } from "@/lib/paths";
import { writeJsonAtomic } from "@/lib/jsonStore";
import { childEnv } from "@/lib/childEnv";

const runExec = promisify(execFile);

export const PYTHON = process.env.PYTHON_BIN || "/usr/bin/python3";
export const CLAUDE_BIN =
  process.env.CLAUDE_BIN || `claude`;

/** Run a process, piping `stdinData` to its stdin, and resolve with stdout. */
export function runWithStdin(
  bin: string,
  args: string[],
  stdinData: string,
  timeoutMs = 60_000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], env: childEnv() });
    const chunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => chunks.push(d));
    child.stderr.on("data", (d: Buffer) => errChunks.push(d));
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const errText = Buffer.concat(errChunks).toString().trim();
        reject(new Error(`exit ${code}: ${errText}`));
      } else {
        resolve(Buffer.concat(chunks).toString());
      }
    });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.stdin.write(stdinData);
    child.stdin.end();
  });
}

export interface Runtime {
  claude_capped?: boolean;
  claude_capped_until?: string | null;
  openrouter_model?: string;
  /** Kill-switch for autonomous capped-BUILD agents (t-1783040997456). Fail-closed: only `true` enables the write path. */
  capped_build_enabled?: boolean;
  /** Gap (minutes) at/below which a cap counts as SHORT -> park + auto-resume (t-1783075223971). Default 30. */
  short_reset_threshold_min?: number;
  /** Master kill-switch for the short-reset park/auto-resume path. Default true; false => always capped fallback. */
  pause_resume_enabled?: boolean;
  [key: string]: unknown;
}

/** Default short-reset threshold (minutes) when runtime doesn't specify one. */
export const DEFAULT_SHORT_RESET_THRESHOLD_MIN = 30;

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export function readRuntime(): Runtime {
  try {
    return JSON.parse(fs.readFileSync(paths.runtime, "utf8"));
  } catch {
    return {};
  }
}

export function isClaudeCapped(rt: Runtime): boolean {
  if (!rt.claude_capped) return false;
  const until = rt.claude_capped_until;
  if (!until) return true;
  try {
    return new Date() < new Date(until);
  } catch {
    return true;
  }
}

/** Is the pause/auto-resume path enabled? Default TRUE (the desired unattended behavior). */
export function pauseResumeEnabled(rt: Runtime): boolean {
  return rt.pause_resume_enabled !== false;
}

/**
 * Cap state distilled into the four inputs the short/long-reset decision needs
 * (design §2). `capped` mirrors isClaudeCapped (same 'Z'/offset parse + auto-expiry).
 * `gapMin` = minutes until the reset (offset-aware, null when unknown). `shortReset`
 * is true IFF the cap is live, the stamp is a concrete FUTURE moment, and the gap is
 * in (0, threshold]. Every uncertain input (missing/un-parseable stamp, gap<=0, or an
 * absurd gap >24h from clock skew) independently yields shortReset=false - the
 * FAIL-SAFE default is "not short" so an unsure caller uses the always-progressing
 * capped fallback rather than parking on a stamp it can't trust.
 *
 * NOTE: this reads gap from the stamp only; the pause_resume_enabled kill-switch is a
 * SEPARATE gate applied at the routing chokepoint (resolveAgentRoute), so capState stays
 * a pure description of the timestamp.
 */
export interface CapState {
  capped: boolean;
  until: string | null;
  gapMin: number | null;
  shortReset: boolean;
}

export function capState(rt: Runtime): CapState {
  const capped = isClaudeCapped(rt);
  const until = rt.claude_capped_until ?? null;
  if (!capped || !until) {
    return { capped, until, gapMin: null, shortReset: false };
  }
  const ms = new Date(until).getTime();
  if (Number.isNaN(ms)) {
    return { capped, until, gapMin: null, shortReset: false };
  }
  const gapMin = (ms - Date.now()) / 60_000;
  const rawThreshold = rt.short_reset_threshold_min;
  const threshold =
    typeof rawThreshold === "number" && Number.isFinite(rawThreshold) && rawThreshold > 0
      ? rawThreshold
      : DEFAULT_SHORT_RESET_THRESHOLD_MIN;
  // clamp: gap must be positive, within the threshold, and not an absurd (>24h) skew.
  const shortReset = gapMin > 0 && gapMin <= threshold && gapMin <= 24 * 60;
  return { capped, until, gapMin, shortReset };
}

export async function callOpenRouterPython(
  systemPrompt: string,
  messages: ChatMessage[],
  scriptPath: string,
): Promise<string> {
  const payload = JSON.stringify({ system: systemPrompt, messages });
  const stdout = await runWithStdin(PYTHON, [scriptPath], payload, 60_000);
  return stdout.trim();
}

/**
 * True when `text` carries a real Claude usage-wall message (t-311). Ports
 * scripts/wall_probe.py's `_text_indicates_wall` so a request-path failure can
 * tell "Claude is genuinely capped mid-request" apart from an unrelated bug
 * (bad prompt, network blip, timeout) - keep the two patterns in sync if either
 * changes. Deliberately excludes a transient "rate limit" 429, which is NOT the
 * subscription wall and must never false-positive into an OpenRouter failover.
 */
export function looksLikeCapWall(text: string): boolean {
  const t = (text || "").toLowerCase();
  if (t.includes("usage_limit") || t.includes("weekly_limit") || t.includes("weekly limit")) return true;
  if (t.includes("usage limit reached") || t.includes("5-hour limit reached")) return true;
  if (t.includes("limit reached") && !t.includes("rate limit")) return true;
  return false;
}

/**
 * Best-effort: flip claude_capped -> true in runtime.json so callers made AFTER
 * this one (ask, chat/send, agents/draft, ...) skip the now-known-dead Claude path
 * instead of each re-discovering the wall on their own request. Deliberately
 * un-held (capped_manual_hold untouched) - this is a live PROBE result, not a
 * deliberate operator override, so wall_probe's normal reconciler still owns
 * clearing it once Claude is actually available again (config/runtime.json
 * _comment, capped_manual_hold semantics). Never touches an already-capped
 * runtime (don't clobber an existing manual hold's `until`/other fields) and
 * never throws - a failed write must not mask the OpenRouter answer we already
 * have in hand.
 */
export function markClaudeCappedBestEffort(): void {
  try {
    const current = JSON.parse(fs.readFileSync(paths.runtime, "utf8"));
    if (current.claude_capped) return;
    writeJsonAtomic(paths.runtime, { ...current, claude_capped: true });
  } catch {
    /* best-effort only */
  }
}

/**
 * Call Claude headless; if it fails because Claude is genuinely capped
 * (looksLikeCapWall), fail over to the OpenRouter shim instead of surfacing a
 * bare 502 (t-311 - this was the request-path gap: isClaudeCapped only gated
 * which path a call STARTED on, nothing caught a live wall hit mid-request and
 * retried on the other path). Any other failure (bad prompt, timeout, network)
 * is rethrown unchanged so a real bug is never silently reinterpreted as a
 * routing problem.
 */
export async function callClaudeWithFailover(
  systemPrompt: string,
  messages: ChatMessage[],
  scriptPath: string,
  opts: HeadlessOpts = {},
): Promise<{ answer: string; modelPath: string; failedOver: boolean }> {
  try {
    const answer = await callClaudeHeadless(systemPrompt, messages, opts);
    return { answer, modelPath: "claude-headless (-p)", failedOver: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!looksLikeCapWall(msg)) throw err;
    const answer = await callOpenRouterPython(systemPrompt, messages, scriptPath);
    markClaudeCappedBestEffort();
    return { answer, modelPath: "openrouter-free (failover, wall hit mid-request)", failedOver: true };
  }
}

/**
 * Path to the shared EMPTY strict MCP config (`{"mcpServers":{}}`) used by
 * callClaudeHeadless (g-075). These calls (roundtable/draft/forge/ask) need no
 * MCP at all - without a strict config they would attach EVERY ambient claude.ai
 * connector (Gmail/Slack/Calendar/Drive/…). Written into the
 * same gen dir the per-agent files use (AGENT_SETTINGS_GEN_DIR overridable, mirrors
 * bridge.ts); rewritten atomically on EVERY call so a pre-planted file is never
 * trusted (writeJsonAtomic keeps a concurrent-call race benign). A write
 * failure throws - the headless call fails rather than spawning unfenced.
 */
function emptyMcpConfigPath(): string {
  const genDir =
    process.env.AGENT_SETTINGS_GEN_DIR ||
    path.join(ATLAS_HOME, "cockpit", "config", ".generated");
  const p = path.join(genDir, "mcp.empty.json");
  // UNCONDITIONAL atomic write (Athena, t-235): an existsSync guard would trust a
  // pre-planted file - a poisoned mcp.empty.json could re-add a send-capable server.
  writeJsonAtomic(p, { mcpServers: {} });
  return p;
}

export interface HeadlessOpts {
  /** Tools to allow in the headless run, e.g. ["WebSearch"]. Omit to keep CLI defaults. */
  allowedTools?: string[];
  timeoutMs?: number;
}

export async function callClaudeHeadless(
  systemPrompt: string,
  messages: ChatMessage[],
  opts: HeadlessOpts = {},
): Promise<string> {
  const userText =
    messages.length === 1 && messages[0].role === "user"
      ? messages[0].content
      : messages
          .map((m) => `${m.role === "user" ? "User" : "Atlas"}: ${m.content}`)
          .join("\n\n");

  let fullPrompt = `${systemPrompt}\n\n${userText}`;
  // The claude CLI's arg parser treats a `-p` value starting with "-" as an
  // unknown option (e.g. a native-def system prompt beginning with the "---"
  // frontmatter fence), even though execFile passes it as one argv element,
  // not through a shell. A single leading space defeats that misparse without
  // altering the prompt's meaning.
  if (fullPrompt.startsWith("-")) fullPrompt = ` ${fullPrompt}`;
  // g-075 outward fence: strict + empty - no MCP server exists in these runs.
  const args = ["-p", fullPrompt, "--mcp-config", emptyMcpConfigPath(), "--strict-mcp-config"];
  if (opts.allowedTools?.length) {
    args.push("--allowedTools", opts.allowedTools.join(","));
  }
  const { stdout } = await runExec(CLAUDE_BIN, args, {
    timeout: opts.timeoutMs ?? 90_000,
    maxBuffer: 1024 * 1024 * 8,
    env: childEnv(),
  });
  return stdout.trim();
}
