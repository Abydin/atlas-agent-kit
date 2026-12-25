import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { writeJsonAtomic } from "@/lib/jsonStore";
import { ATLAS_HOME } from "@/lib/paths";
import { childEnv } from "@/lib/childEnv";
import { registerSession, reapSession } from "@/lib/sessions";
import { readAtlasPermissionMode, type AtlasPermissionMode } from "@/lib/permissionMode";
import { AGENT_NAMES } from "@/lib/agents";
import { resolveAgentRoute, type ResolvedRoute } from "@/lib/modelRouting";
import { appendLedger, type LedgerStatus } from "@/lib/ledger";
import { appendReport, newReportId, REPORT_BODY_CAP_BYTES, type Report } from "@/lib/reports";
import {
  shouldUseCappedBuild,
  prepareCappedBranch,
  cappedGitEnv,
  runEvidenceGate,
  releaseLock,
  postMergeReviewIntent,
  CappedBuildBusyError,
  type CappedBranch,
} from "@/lib/cappedBuild";

const runBase = promisify(execFile);
// Every process the cockpit spawns (tmux servers included) gets a sanitized environment.
const run = ((file: string, args: readonly string[], opts: object = {}) =>
  (runBase as unknown as (f: string, a: readonly string[], o: object) => Promise<{ stdout: string; stderr: string }>)(
    file, args, { ...opts, env: childEnv((opts as { env?: Record<string, string> }).env ?? {}) },
  )) as typeof runBase;

const TMUX = process.env.TMUX_BIN || "/opt/homebrew/bin/tmux";
export const SESSION = process.env.ATLAS_SESSION || "atlas";
const CLAUDE_BIN = process.env.CLAUDE_BIN || `claude`;
// see docs/agents-permission-bridge-spec.md A.4 / C - repo-local policy + contained cwd.
// FLAGGED for Atlas: these spawn flags are t-62a's security-gated autonomy change (Phobos
// gate). They are env-overridable and only affect an agent spawned via ensureSession; the
// recovery build does not depend on them. Do not treat as a ruled-on decision.
//
// AGENT_SETTINGS points to the v2 per-agent schema file (NOT a raw Claude settings file).
// bridge.ts reads it, merges default + agent-specific overrides via buildAgentSettings(), and
// writes a resolved Claude settings file to AGENT_SETTINGS_GEN_DIR at spawn time (t-149).
const AGENT_SETTINGS =
  process.env.AGENT_SETTINGS ||
  `${process.env.ATLAS_HOME || path.resolve(process.cwd(), "..")}/cockpit/config/agent-permissions.json`;
const AGENT_CWD =
  process.env.AGENT_CWD || `${process.env.ATLAS_HOME || path.resolve(process.cwd(), "..")}`;
const ROUNDTABLE_SESSION = process.env.ROUNDTABLE_SESSION || "roundtable";

// ── Per-agent permissions schema (v2) ──────────────────────────────────────────
// The v2 schema is NOT a valid Claude settings file - it has extra top-level keys.
// Never pass AGENT_SETTINGS directly to --settings; always go through resolveAgentSettingsPath().

/** Shape of cockpit/config/agent-permissions.json v2. */
export interface AgentPermissionsSchema {
  _version: number;
  default: { allow: string[]; deny: string[] };
  /**
   * Per-agent overrides. DENY-ONLY by design (structural invariant, t-149 HARDENING #1):
   * agent entries may only add deny rules - they may NOT expand the allow set. This makes
   * "tighten-only" a code invariant rather than a convention. Any agent.allow entries in
   * the JSON file are intentionally ignored by buildAgentSettings. To loosen an agent's
   * effective allow, edit default.allow (which requires its own review cycle).
   */
  agents: Record<string, { deny?: string[] }>;
  /**
   * REVIVED (t-1783002257008, Athena finding #1): the read-only allow subset used
   * for non-"claude" providers (headless local/openrouter dispatch - see
   * runHeadlessDispatch). Interactive tmux sessions (provider "claude") never read
   * this block; they use `default` as before. Deny-only override shape mirrors
   * `agents` above.
   */
  cappedReadOnly: {
    default: { allow: string[]; deny: string[] };
    agents: Record<string, { deny?: string[] }>;
  };
  /**
   * WRITE-CAPABLE-but-fenced subset for a CAPPED build agent (t-1783040997456,
   * Athena action-gating design). Selected by buildAgentSettings ONLY when the
   * caller passes useCappedBuild=true (provider !== "claude" AND the agent is a
   * cappedBuild.agents role member AND the runtime kill-switch is on - computed in
   * resolveAgentSettingsPath via cappedBuild.shouldUseCappedBuild). `agents` doubles
   * as the role set (key presence = membership) and per-agent deny-only tightening.
   * Optional so older schema fixtures without the block still typecheck.
   */
  cappedBuild?: {
    default: { allow: string[]; deny: string[] };
    agents: Record<string, { deny?: string[] }>;
  };
  /**
   * Process-boundary fence for the FAILOVER fallback Atlas (t-245 S2 / t-253,
   * design §4.3). A TOP-LEVEL sibling block, NOT a per-agent override, because
   * the schema's structural invariant is deny-only per-agent overrides - a
   * `cappedReadOnly.agents.atlas` entry could never ADD the two helper allows.
   * `default.allow` here carries ONLY the additions to the cappedReadOnly
   * read-only baseline (the two harness helpers); `default.deny` carries the
   * corrected t-248 deny set. Composition happens in
   * buildFallbackAtlasSettings - the JSON never duplicates the baseline, so
   * cappedReadOnly changes can't drift out of sync. Optional so older schema
   * fixtures still typecheck; an ABSENT block fails CLOSED (the builder
   * throws and the spawn aborts).
   */
  fallbackAtlas?: {
    default: { allow: string[]; deny: string[] };
    /**
     * t-254 (S3): the closed set of agents `bin/agent-dispatch` may target - the
     * fenced fallback's ONLY delegation surface. Config-driven, but the shim
     * additionally hardcodes a never-dispatch net (atlas + cappedBuild-role
     * agents + ares) that holds even if this list is edited.
     */
    dispatchAllowlist?: string[];
  };
  /**
   * Server-level MCP outward fence (g-075). Agents spawn with `--mcp-config
   * <generated file> --strict-mcp-config`, so ONLY the servers resolved here
   * exist in the session - every ambient claude.ai connector / plugin server
   * (Gmail/Slack/Calendar/Drive/Notion/Supabase/PostHog/Figma) is physically
   * absent, not merely deny-ruled. `agents.<id>.drop` is DROP-ONLY (mirrors the
   * deny-only invariant above): an agent entry can remove a default server, never
   * add one. Optional so older schema fixtures still typecheck; an absent block
   * fails CLOSED (empty server set - see buildAgentMcpConfig).
   */
  mcp?: {
    default: { servers: Record<string, McpServerDef> };
    agents?: Record<string, { drop?: string[] }>;
  };
}

/**
 * One MCP server definition in the schema's `mcp` block and in the generated
 * agent-mcp.<id>.json. v1 is stdio-only: `type` must be "stdio" - an http/sse
 * entry is refused at generation, because a remote transport is exactly how a
 * send-capable server would sneak back inside the fence.
 */
export interface McpServerDef {
  type: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

/**
 * Merge the per-agent schema into a resolved Claude settings object for `agentId`.
 * Falls back to `default` if `agents[agentId]` is absent (unknown/future agents).
 *
 * `provider` selects which allow/deny baseline is used (t-1783002257008):
 *   - "claude" (default, interactive tmux path): default.allow / default.deny.
 *   - anything else (headless local/openrouter dispatch, runHeadlessDispatch):
 *     cappedReadOnly.default.allow (a strictly read-only subset - no Write/Edit,
 *     no mutating Bash, no `gh api`/PostHog exec) with cappedReadOnly.agents[agentId]
 *     deny overrides. The top-level deny set (including data/**) is ALWAYS
 *     included regardless of provider - capped dispatch only ever tightens.
 *
 * INVARIANT: effective allow = the selected baseline's allow only (agent entries
 * cannot loosen it). effective deny = default.deny ++ (capped default.deny) ++
 * agents[agentId].deny ++ (capped agents[agentId].deny) - agents may only tighten.
 * Arrays are deduplicated into sets - order/duplicates are semantically irrelevant
 * to Claude Code's allow/deny matching (deny > ask > allow > default precedence).
 *
 * This is a PURE function: no I/O, no side-effects. Export it so the validation
 * script and tests call the exact same logic (no re-implementation risk).
 */
export function buildAgentSettings(
  agentId: string,
  schema: AgentPermissionsSchema,
  provider: string = "claude",
  useCappedBuild: boolean = false,
): { permissions: { allow: string[]; deny: string[] } } {
  const id = agentId.toLowerCase();
  const isCapped = provider !== "claude";
  const def = schema.default ?? { allow: [], deny: [] };
  const cappedRO = schema.cappedReadOnly?.default ?? { allow: [], deny: [] };
  const cappedB = schema.cappedBuild?.default ?? { allow: [], deny: [] };
  const override = (schema.agents ?? {})[id] ?? {};
  const cappedROOverride = (schema.cappedReadOnly?.agents ?? {})[id] ?? {};
  const cappedBOverride = (schema.cappedBuild?.agents ?? {})[id] ?? {};

  // Which baseline: "claude" (uncapped tmux) → default; capped → cappedBuild iff the
  // caller opted in (role + kill-switch, resolved upstream), else cappedReadOnly.
  const mode: "claude" | "build" | "readonly" = !isCapped
    ? "claude"
    : useCappedBuild
      ? "build"
      : "readonly";

  // allow: baseline only - agent entries cannot extend the allow set (deny-only invariant).
  const baselineAllow =
    mode === "build" ? cappedB.allow : mode === "readonly" ? cappedRO.allow : def.allow;
  const allow = [...new Set(baselineAllow ?? [])];

  // deny: default.deny ALWAYS applies (the floor); the selected capped subset layers
  // its own deny (secrets, self-widening, sub-shells) plus per-agent overrides on top -
  // never a subtraction from the floor. cappedBuild does NOT inherit cappedReadOnly's
  // deny (different subset) and vice-versa; both inherit default.deny.
  const deny = [
    ...new Set([
      ...(def.deny ?? []),
      ...(mode === "readonly" ? cappedRO.deny ?? [] : []),
      ...(mode === "build" ? cappedB.deny ?? [] : []),
      ...(override.deny ?? []),
      ...(mode === "readonly" ? cappedROOverride.deny ?? [] : []),
      ...(mode === "build" ? cappedBOverride.deny ?? [] : []),
    ]),
  ];
  // Permission patterns may reference $ATLAS_HOME; Claude settings cannot expand
  // env vars, so resolve it to the real path at generation time.
  const expand = (s: string) => s.split("$ATLAS_HOME").join(ATLAS_HOME);
  return { permissions: { allow: allow.map(expand), deny: deny.map(expand) } };
}

/**
 * Build the resolved Claude settings for the FAILOVER fallback Atlas process
 * (t-245 S2 / t-253, design §4.3 fence (b)) - the sibling of buildAgentSettings
 * for the one runtime that is not an agent dispatch: the supervisor-spawned
 * read-only fallback orchestrator cycle.
 *
 * Composition (all in code, never duplicated in JSON - no drift):
 *   allow = cappedReadOnly.default.allow  (the read-only baseline)
 *         ∪ fallbackAtlas.default.allow   (EXACTLY the two harness helpers:
 *                                          bin/agent-dispatch, bin/queue-intent)
 *   deny  = default.deny                  (the always-applied floor: data/**,
 *                                          secrets, outward sends, spend, …)
 *         ∪ cappedReadOnly.default.deny   (secret-read tightening)
 *         ∪ fallbackAtlas.default.deny    (the CORRECTED t-248 set:
 *                                          Task/Agent/Workflow/RemoteTrigger,
 *                                          Write/Edit/NotebookEdit, git
 *                                          mutations, curl/launchctl/ssh, and
 *                                          the load-bearing Bash(claude*) -
 *                                          t-248 proved Bash+claude spawns
 *                                          fresh UNFENCED agents)
 *
 * FAIL-CLOSED: an absent/malformed fallbackAtlas block THROWS - the caller
 * (fallback-spawn-config.mjs -> atlas_supervisor._spawn_cycle) must abort the
 * spawn, never fall back to a wider settings file. PURE function, same
 * contract as buildAgentSettings: tests and the spawn path share the exact
 * logic.
 */
export function buildFallbackAtlasSettings(
  schema: AgentPermissionsSchema,
): { permissions: { allow: string[]; deny: string[] } } {
  const fb = schema.fallbackAtlas?.default;
  if (!fb || !Array.isArray(fb.allow) || !Array.isArray(fb.deny)) {
    throw new Error(
      "buildFallbackAtlasSettings: schema has no valid fallbackAtlas block - refusing (fail-closed)",
    );
  }
  const cappedRO = schema.cappedReadOnly?.default;
  if (!cappedRO || !Array.isArray(cappedRO.allow)) {
    throw new Error(
      "buildFallbackAtlasSettings: schema has no cappedReadOnly baseline - refusing (fail-closed)",
    );
  }
  const allow = [...new Set([...cappedRO.allow, ...fb.allow])];
  const deny = [
    ...new Set([
      ...(schema.default?.deny ?? []),
      ...(cappedRO.deny ?? []),
      ...fb.deny,
    ]),
  ];
  return { permissions: { allow, deny } };
}

/**
 * Write the generated fallback-Atlas settings file and return its path -
 * sibling of resolveAgentSettingsPath, minus the AGENT_NAMES check (the filename
 * is a fixed constant, no caller-controlled interpolation, so there is no
 * path-traversal surface). Reads AGENT_SETTINGS, composes via
 * buildFallbackAtlasSettings (throws fail-closed on a missing block), writes
 * agent-permissions.fallback-atlas.json into AGENT_SETTINGS_GEN_DIR.
 */
export function resolveFallbackAtlasSettingsPath(): string {
  const schema: AgentPermissionsSchema = JSON.parse(fs.readFileSync(AGENT_SETTINGS, "utf8"));
  const merged = buildFallbackAtlasSettings(schema);
  const genDir =
    process.env.AGENT_SETTINGS_GEN_DIR ||
    path.join(path.dirname(AGENT_SETTINGS), ".generated");
  fs.mkdirSync(genDir, { recursive: true });
  const genPath = path.join(genDir, "agent-permissions.fallback-atlas.json");
  fs.writeFileSync(genPath, JSON.stringify(merged, null, 2));
  return genPath;
}

/**
 * Merge the schema's `mcp` block into the strict MCP config for `agentId` - the
 * content of the generated agent-mcp.<id>.json passed to `--mcp-config` alongside
 * `--strict-mcp-config` (g-075). PURE function, sibling of buildAgentSettings: no
 * I/O, no side-effects; tests and the validation script exercise the exact
 * logic the spawn paths use.
 *
 * FAIL-CLOSED semantics, in order:
 *   - absent/malformed `mcp` block → `{ mcpServers: {} }` (an agent spawns with NO
 *     servers rather than the ambient set - the flags are still passed).
 *   - baseline = mcp.default.servers; keys in mcp.agents[id].drop are removed.
 *     Agent entries are DROP-ONLY - any add-shaped key on an agent entry is ignored.
 *   - each surviving entry is validated copying ONLY known keys (type/command/
 *     args/env): `type` must be exactly "stdio" (http/sse refused - a remote
 *     transport is how a send server sneaks back in), `command` a non-empty
 *     string (a leading `~/` expands via os.homedir() at GENERATION time, so
 *     the file the CLI reads carries a real path), `args` all-strings if
 *     present, `env` a string→string record if present. Any entry failing any
 *     check is silently DROPPED - it never aborts the other entries.
 *   - never copy secrets into the output: v1 entries carry none, and unknown
 *     keys (urls, headers, tokens…) are stripped, not forwarded.
 */
export function buildAgentMcpConfig(
  agentId: string,
  schema: AgentPermissionsSchema,
): { mcpServers: Record<string, McpServerDef> } {
  const id = agentId.toLowerCase();
  const baseline = schema.mcp?.default?.servers ?? {};
  const agentEntry = (schema.mcp?.agents ?? {})[id] ?? {};
  const drop = new Set(Array.isArray(agentEntry.drop) ? agentEntry.drop : []);
  const mcpServers: Record<string, McpServerDef> = {};
  for (const [name, raw] of Object.entries(baseline)) {
    if (name.startsWith("_")) continue; // _note-style annotation keys are not servers
    if (drop.has(name)) continue;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entry = raw as Partial<McpServerDef> & Record<string, unknown>;
    if (entry.type !== "stdio") continue; // v1: stdio only - refuse http/sse
    if (typeof entry.command !== "string" || !entry.command.trim()) continue;
    const command = entry.command.startsWith("~/")
      ? path.join(os.homedir(), entry.command.slice(2))
      : entry.command;
    let args: string[] | undefined;
    if (entry.args !== undefined) {
      if (!Array.isArray(entry.args) || entry.args.some((a) => typeof a !== "string")) continue;
      args = [...(entry.args as string[])];
    }
    let env: Record<string, string> | undefined;
    if (entry.env !== undefined) {
      const e = entry.env;
      if (
        !e || typeof e !== "object" || Array.isArray(e) ||
        Object.values(e).some((v) => typeof v !== "string")
      ) {
        continue;
      }
      env = { ...(e as Record<string, string>) };
    }
    // copy ONLY the known keys - unknown keys on the source entry are stripped.
    mcpServers[name] = {
      type: "stdio",
      command,
      ...(args !== undefined ? { args } : {}),
      ...(env !== undefined ? { env } : {}),
    };
  }
  return { mcpServers };
}

/**
 * Resolve the path to a per-agent generated Claude settings file.
 * Reads AGENT_SETTINGS (the v2 schema), calls buildAgentSettings(), and writes the
 * merged result to a deterministic path in AGENT_SETTINGS_GEN_DIR. The generated
 * file is a valid Claude settings JSON (only `permissions.allow` / `.deny`).
 * This indirection is necessary because tmux joins command tokens into a shell
 * string, which would mangle inline JSON braces/quotes passed to --settings.
 *
 * SECURITY (B1, t-149): agentId is validated against the known roster BEFORE it is
 * interpolated into a file path. This prevents path-traversal writes
 * ("../../../somewhere/clobber") because no known agent name contains `/` or `.`.
 * Callers must sanitize/validate agentId before reaching this function; ensureSession
 * does so by deriving agentId from sessionNameFor which also lowercases/trims.
 *
 * `provider` (t-1783002257008) is forwarded to buildAgentSettings so a non-"claude"
 * (headless local/openrouter) spawn gets the read-only cappedReadOnly subset
 * instead of the normal default.allow. The generated filename is provider-scoped
 * too, so a capped and an interactive settings file for the same agent never collide
 * or race each other on disk.
 */
function resolveAgentSettingsPath(agentId: string, provider: string = "claude"): string {
  const id = agentId.toLowerCase();
  if (!(AGENT_NAMES as ReadonlyArray<string>).includes(id)) {
    throw new Error(`resolveAgentSettingsPath: unknown agent "${agentId}" - refusing to write settings file`);
  }
  const schema: AgentPermissionsSchema = JSON.parse(fs.readFileSync(AGENT_SETTINGS, "utf8"));
  // WRITE-capable cappedBuild subset only when the agent is a capped-build role AND the
  // runtime kill-switch is on (t-1783040997456). Any miss → cappedReadOnly (read-only).
  const useCappedBuild = shouldUseCappedBuild(schema, id, provider);
  const merged = buildAgentSettings(id, schema, provider, useCappedBuild);
  const genDir =
    process.env.AGENT_SETTINGS_GEN_DIR ||
    path.join(path.dirname(AGENT_SETTINGS), ".generated");
  fs.mkdirSync(genDir, { recursive: true });
  // filename is provider- AND mode-scoped so a cappedBuild and a cappedReadOnly
  // settings file for the same agent never collide on disk.
  const suffix =
    provider === "claude" ? "" : useCappedBuild ? `.${provider}.build` : `.${provider}`;
  const genPath = path.join(genDir, `agent-permissions.${id}${suffix}.json`);
  fs.writeFileSync(genPath, JSON.stringify(merged, null, 2));
  return genPath;
}

/**
 * Resolve the path to a per-agent generated strict MCP config file (g-075),
 * sibling of resolveAgentSettingsPath: validates agentId against AGENT_NAMES BEFORE
 * any path interpolation (same B1 path-traversal defense), reads AGENT_SETTINGS,
 * merges via buildAgentMcpConfig, and writes `agent-mcp.<id>.json` into
 * AGENT_SETTINGS_GEN_DIR.
 *
 * NO provider/mode suffix: the sanctioned server set is provider-invariant in
 * v1 (the same two read-only stdio servers whether the agent is interactive,
 * capped read-only, or capped build), so one file per agent suffices. The write
 * is ATOMIC (writeJsonAtomic: tmp + rename) because an interactive ensureSession
 * and a headless runHeadlessDispatch for the same agent can race on this one
 * path - atomicity makes the race benign (each reader sees a complete file).
 *
 * FAIL-CLOSED: any throw here (unknown agent, unreadable/corrupt AGENT_SETTINGS,
 * write failure) propagates to the caller - ensureSession aborts the spawn and
 * runHeadlessDispatch records status "failed". An agent is never spawned without
 * both fence flags.
 */
export function resolveAgentMcpConfigPath(agentId: string): string {
  const id = agentId.toLowerCase();
  if (!(AGENT_NAMES as ReadonlyArray<string>).includes(id)) {
    throw new Error(`resolveAgentMcpConfigPath: unknown agent "${agentId}" - refusing to write mcp config file`);
  }
  const schema: AgentPermissionsSchema = JSON.parse(fs.readFileSync(AGENT_SETTINGS, "utf8"));
  const config = buildAgentMcpConfig(id, schema);
  const genDir =
    process.env.AGENT_SETTINGS_GEN_DIR ||
    path.join(path.dirname(AGENT_SETTINGS), ".generated");
  const genPath = path.join(genDir, `agent-mcp.${id}.json`);
  writeJsonAtomic(genPath, config);
  return genPath;
}

export type ChatMsg = { role: "you" | "atlas"; text: string };

// ── Agent color map (shared with feed/route.ts) ─────────────────────────────────
const AGENT_COLORS: Record<string, string> = {
  atlas:      "#22d3ee",
  zeus:       "#f59e0b",
  hephaestus: "#fb923c",
  athena:     "#818cf8",
  hermes:     "#fbbf24",
  aphrodite:  "#f472b6",
  apollo:     "#38bdf8",
  hestia:     "#4ade80",
  mnemosyne:  "#a78bfa",
  phobos:     "#f87171",
  ares:       "#ef4444",
  pheme:      "#e879f9",
  asclepius:  "#34d399",
  calliope:   "#c084fc",
  plutus:     "#34d399",
  auxesis:    "#2dd4bf",
};

export function agentColorFor(name: string): string {
  return AGENT_COLORS[name.toLowerCase()] ?? "#2dd4e8";
}

export interface SessionMeta {
  name: string;
  created: number; // unix seconds
  activity: number; // unix seconds
}

/** List all live tmux sessions. Returns [] if tmux is not running. */
export async function listSessions(): Promise<SessionMeta[]> {
  try {
    const { stdout } = await run(TMUX, [
      "list-sessions", "-F",
      "#{session_name} #{session_created} #{session_activity}",
    ]);
    return stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [name, created, activity] = line.split(" ");
        return { name, created: parseInt(created, 10) || 0, activity: parseInt(activity, 10) || 0 };
      });
  } catch {
    return [];
  }
}

/**
 * Map a tmux session name to an agentId. Inverse of sessionNameFor.
 * `agent-X` -> `X`, `atlas` -> `atlas`, anything else passes through.
 */
export function agentNameFromSession(session: string): string {
  if (session === "atlas") return "atlas";
  if (session.startsWith("agent-")) return session.slice(6);
  return session;
}

/**
 * Map an agentId to its tmux session name. atlas (or a null/empty agent - the default
 * cockpit chat) runs in the `atlas` session; every other agent runs in `agent-<id>`.
 * Inverse of agentNameFromSession (`agent-X` -> `X`, `atlas` -> `atlas`).
 */
export function sessionNameFor(agentId?: string | null): string {
  const id = (agentId || "").trim().toLowerCase();
  if (!id || id === "atlas") return SESSION;
  return `agent-${id}`;
}

/**
 * Validate that a string is a plausible agent tmux session name (`agent-<id>`, id
 * matching the same shape sessionNameFor produces - lowercase alnum/dash/underscore,
 * starting with a letter). Used as an API-boundary allowlist before any kill
 * operation reaches tmux, so a client can never smuggle an arbitrary session name
 * (or non-session string) into a kill call. The `atlas` session never matches this
 * (it is a fixed literal, not `agent-<id>` shaped) - closeSession() also refuses it,
 * but rejecting it here means the reason surfaces as a 400, not a 200 no-op.
 */
const AGENT_SESSION_RE = /^agent-[a-z][a-z0-9_-]*$/;

export function isAgentSessionName(session: string): boolean {
  return typeof session === "string" && AGENT_SESSION_RE.test(session);
}

export async function sessionAlive(session: string = SESSION): Promise<boolean> {
  try {
    await run(TMUX, ["has-session", "-t", session]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Build the `claude` argv for spawning/respawning the interactive `atlas` session.
 * Pure and side-effect-free so the flag combination is unit-testable without a
 * real tmux/claude spawn.
 *
 * t-283: `--continue` resumes the most-recent conversation in $HOME so a
 * permission-mode change (which requires a launch-time-flag respawn, see
 * restartAtlasSession) doesn't blow away the user's thread. It is ONLY safe to
 * pass when a prior conversation is known to exist - verified manually against a
 * fresh scratch dir: interactive `claude --continue` with NO prior conversation
 * prints "No conversation found to continue" and the process exits immediately
 * (headless `-p` mode degrades gracefully and starts a fresh conversation
 * instead, but the interactive TUI does not - this function serves the
 * interactive spawn only). `opts.continueSession` must therefore default to
 * false/absent for every FIRST-EVER cold spawn (e.g. the ask-bar hitting an
 * offline session) and is only ever set true by restartAtlasSession, whose sole
 * call site kills and immediately respawns a session that was just alive.
 *
 * `route.args` (t-311) appends the routing table's flags for atlas's OWN
 * entry (config/model-routing.json "atlas": capped -> openrouter) - e.g.
 * `--model minimax/minimax-m3` - so a cold spawn while Claude is capped picks
 * the same model the table already declares. Omit/pass `{provider:"claude",
 * args:[], env:{}}` for the normal (uncapped) path, unchanged from before.
 */
export function buildAtlasSpawnArgs(
  mode: AtlasPermissionMode,
  opts: { continueSession?: boolean } = {},
  route?: ResolvedRoute,
): string[] {
  const args = [CLAUDE_BIN, "--permission-mode", mode];
  if (opts.continueSession) args.push("--continue");
  if (route?.args.length) args.push(...route.args);
  return args;
}

/**
 * Pure claude argv for the dedicated `roundtable` synthesis session. Modeled on the ATLAS
 * branch of ensureSession (plain claude, no fence) but simpler: roundtable is only ever
 * used on the UNCAPPED (provider "claude") synthesis path, so it needs no model-routing
 * env/args and no permission-mode read - a fixed `default` mode is right for a worker that
 * runs no tools. NO --agent/--settings/--mcp-config: it is not an agent. Pure and
 * side-effect-free so the flag set is unit-testable, mirroring buildAtlasSpawnArgs.
 */
export function buildRoundtableSpawnArgs(): string[] {
  return [CLAUDE_BIN, "--permission-mode", "default"];
}

/**
 * Idempotently ensure the dedicated `roundtable` plain-claude tmux session exists, spawning
 * it cold on first use (plain claude, cwd $HOME - the same shape as the ATLAS branch of
 * ensureSession, minus the --agent/--settings fence). This is a DEDICATED session on
 * purpose: NOT the shared `atlas` session (sending synthesis prompts there would pollute
 * the user's Ask-Atlas / terminal conversation) and NOT an agent session (roundtable is not in
 * AGENT_NAMES). Registers the record with a REAL tmuxName "roundtable" - which finally makes
 * the Slice 1 roundtable visibility record a real, reapable session. The Slice 1 idle
 * reaper handles cleanup: kind "roundtable" with a real tmuxName is reaped when idle and
 * respawned cold on the next round, which is the intended lifecycle (warm during an active
 * meeting, cold on the first round after idle).
 */
export async function ensureRoundtableSession(): Promise<string> {
  const session = ROUNDTABLE_SESSION;
  let cold = false;
  if (!(await sessionAlive(session))) {
    cold = true;
    await run(TMUX, [
      "new-session", "-d", "-s", session, "-c", process.env.HOME || AGENT_CWD,
      ...buildRoundtableSpawnArgs(),
    ]);
  }
  try {
    registerSession({
      id: session,
      kind: "roundtable",
      label: "Round Table",
      tmuxName: session,
      mode: "watch",
      createdAt: Date.now(),
      lastActivity: Date.now(),
    });
  } catch {}
  // A cold TUI paints in ~1.5s (plain claude) and only ACCEPTS input a few seconds after;
  // wait so the first sendAndAwaitReply lands on a ready prompt (sendToSessionVerified
  // still guards the input-not-yet-accepting window on top of this). Warm sessions pass
  // the first poll and lose nothing.
  if (cold) await waitForReady(session, 30_000);
  return session;
}

/**
 * Idempotently ensure an agent's tmux session exists, spawning a Claude Code CLI process
 * for it on first use. No-op if the session is already alive. atlas is never spawned
 * here (it is the human's own interactive session) - only `agent-<id>` sessions.
 * Spawn flags follow docs/agents-permission-bridge-spec.md A.4 (FLAGGED above).
 *
 * `opts.continueSession` (t-283) is exclusively for restartAtlasSession's
 * mode-change respawn - see buildAtlasSpawnArgs for why it must never be set on
 * a normal first-ever cold spawn.
 */
export async function ensureSession(
  agentId?: string | null,
  opts: { continueSession?: boolean } = {},
): Promise<string> {
  const session = sessionNameFor(agentId);
  if (session === SESSION) {
    // t-257: this used to return without spawning ("never auto-spawn the atlas
    // session"), so the ask-bar (agent=null) dead-ended - chat/send found the session
    // offline and 409'd, and "Ask Atlas" never reached Atlas. Cold-spawn Atlas with
    // the SAME invocation as agent/atlas_terminal.sh (plain interactive `claude`,
    // cwd $HOME - the Atlas persona loads from ~/.claude/CLAUDE.md). No --agent /
    // --settings fence: Atlas is the full-trust orchestrator, not a fenced agent.
    // ttyd's `new-session -A -s atlas` attaches to this same session later, so the
    // web terminal and the ask-bar share one Atlas.
    if (!(await sessionAlive(session))) {
      // t-267: --permission-mode comes from config/runtime.json (atlas_permission_mode,
      // fail-safe "default" - see lib/permissionMode.ts). agent/atlas_session.sh (the
      // ttyd web-terminal spawn path) reads the SAME key so both spawn paths of the one
      // shared `atlas` session stay in lockstep. Launch-time flag only: changing the
      // mode requires a kill + cold respawn (restartAtlasSession).
      const permissionMode = readAtlasPermissionMode();
      // t-311 FIX: config/model-routing.json has always carried an explicit "atlas"
      // row (capped -> openrouter/minimax-m3), but this branch never consulted it -
      // every atlas cold spawn ran plain `claude` regardless of cap state, so the
      // main cockpit chat (CommandSpine ask-bar -> chat/send agent=null/atlas -> here)
      // never failed over to OpenRouter no matter what runtime.json said. Resolve
      // atlas's own route exactly like an agent session does (below) and thread its
      // env/args into the spawn. "claude" (normal/uncapped) adds nothing - unchanged
      // spawn behavior. A capped short-reset PARK / "defer" throw here propagates to
      // chat/send's existing ParkedAgentError/DeferredAgentError handling (same as agents).
      const route = resolveAgentRoute("atlas");
      const envFlags = Object.entries(route.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
      await run(TMUX, [
        "new-session", "-d", "-s", session, "-c", process.env.HOME || AGENT_CWD,
        ...envFlags,
        ...buildAtlasSpawnArgs(permissionMode, opts, route),
      ]);
    }
    try {
      registerSession({
        id: session,
        kind: session === "atlas" ? "atlas" : "agent",
        label: session === "atlas" ? "Atlas" : agentNameFromSession(session).replace(/^\w/, (c) => c.toUpperCase()),
        tmuxName: session,
        mode: "watch",
        createdAt: Date.now(),
        lastActivity: Date.now(),
      });
    } catch {}
    return session;
  }
  if (await sessionAlive(session)) return session; // warm session - no spawn, no settings write.
  // NOTE: --settings is a launch-time flag; changes to agent-permissions.json only take
  // effect on the NEXT cold spawn of this session. A warm, already-running TUI is
  // unaffected until the session is killed and re-created.
  const agent = session.replace(/^agent-/, "");
  // Resolve provider+model routing (t-1782996266492) BEFORE settings, so a capped
  // interactive spawn (provider "local"/"openrouter") also gets the read-only
  // cappedReadOnly subset (t-1783002257008) rather than the normal default.allow.
  // "claude" (the normal, uncapped state) adds nothing - current spawn behavior
  // is unchanged. "defer" throws DeferredAgentError - the caller (chat/send route)
  // must not spawn and surfaces a 409 instead.
  const route = resolveAgentRoute(agent);
  // Resolve per-agent settings: reads the v2 schema, merges default + overrides
  // (provider-aware), writes a valid Claude settings file, and returns its path
  // (t-149, t-1783002257008).
  const agentSettingsPath = resolveAgentSettingsPath(agent, route.provider);
  // g-075 outward fence: BOTH flags, UNCONDITIONALLY, for every provider/mode.
  // --mcp-config alone MERGES with the ambient server set (verified empirically -
  // useless as a fence); --strict-mcp-config makes the passed file the ONLY
  // source, shedding every claude.ai connector + plugin server. Passed as a
  // FILE PATH, never inline JSON - tmux joins tokens into a shell string and
  // mangles braces. A throw here aborts the spawn (fail-closed).
  const mcpConfigPath = resolveAgentMcpConfigPath(agent);
  const envFlags = Object.entries(route.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  await run(TMUX, [
    "new-session",
    "-d",
    "-s",
    session,
    "-c",
    AGENT_CWD,
    ...envFlags,
    CLAUDE_BIN,
    "--agent",
    agent,
    "--permission-mode",
    "default",
    "--settings",
    agentSettingsPath,
    "--mcp-config",
    mcpConfigPath,
    "--strict-mcp-config",
    ...route.args,
  ]);
  try {
    registerSession({
      id: session,
      kind: session === "atlas" ? "atlas" : "agent",
      label: session === "atlas" ? "Atlas" : agentNameFromSession(session).replace(/^\w/, (c) => c.toUpperCase()),
      tmuxName: session,
      mode: "watch",
      createdAt: Date.now(),
      lastActivity: Date.now(),
    });
  } catch {}
  return session;
}

// ── capped-path headless dispatch (t-1782999949297) ────────────────────────────
//
// Reconciles capped task-dispatch with the routing table: resolveAgentRoute is the
// SOLE authority for provider/model, including under the cap. This replaces the
// old agent_loop.py fork (archive/facade-2026-07-02/) which routed an allowlist of
// agents to a homegrown OpenRouter agent loop regardless of what the table said.
//
// Contract preserved from the old path (chat/send/route.ts, ledger.ts):
//   - the caller writes the OPEN ledger record before dispatch.
//   - this is FIRE-AND-FORGET: it runs to completion asynchronously and writes its
//     own CLOSE ledger record (status done/failed) - the caller has already
//     returned {ok:true, path:"agent"} to the client by then.
//   - a JSON result lands in logs/agent_results/<dispatchId>.json (audit trail
//     only - verified against scripts/reconcile_loops.py before this change that
//     the reconciler/UI key off the ledger CLOSE record, never this file).
//
// Permissions: SAME chokepoint as the interactive tmux path - resolveAgentSettingsPath
// (buildAgentSettings) generates the settings file and `claude -p ... --settings
// <path> --permission-mode default` is spawned exactly like ensureSession's tmux
// spawn, just non-interactively. REVIVED (t-1783002257008, Athena finding #1): a
// capped (non-"claude" provider) agent now gets buildAgentSettings' cappedReadOnly
// subset (Read/Grep/Glob/read-only Bash/codegraph read tools, no Write/Edit/
// mutating Bash), not the normal default.allow - the old agent_loop.py
// restriction this mirrors is gone, but the read-only property it enforced is
// back via this path. A denied/unlisted tool call fails closed with no prompt
// (no interactive terminal to answer one) - intended, not a bug.
const HEADLESS_DISPATCH_TIMEOUT_MS = 180_000; // generous vs. the old 120s cap - real agent work, not a stub call

/**
 * Redact any injected env secret VALUES that appear verbatim in `text` before it
 * is persisted into a ledger/audit record (Athena finding #4, t-1783002257008).
 * `env` is the exact provider env triple this dispatch was spawned with
 * (ANTHROPIC_AUTH_TOKEN/ANTHROPIC_API_KEY/etc. - see resolveAgentRoute) - a stderr
 * blob (e.g. a curl/auth error from the local/openrouter proxy) can otherwise
 * echo the token back verbatim. Only non-empty values are matched (an empty
 * string would match everything). Exported for tests.
 */
export function redactSecrets(text: string, env: Record<string, string>): string {
  let out = text;
  for (const value of Object.values(env)) {
    if (!value) continue;
    out = out.split(value).join("[redacted]");
  }
  return out;
}

/**
 * Reconstruct a headless dispatch's answer from raw `--output-format stream-json
 * --verbose` output (t-136, Asclepius root cause): the `claude` CLI's own
 * text/json `result` synthesis comes back empty ("") for OpenRouter-backed
 * models whose turn emits its `text` content block BEFORE trailing
 * `thinking`/`redacted_thinking` blocks - even though the real answer is right
 * there in the raw transcript. Concatenates every `content[].type === "text"`
 * string from `assistant` events, in transcript order, ignoring `thinking`,
 * `redacted_thinking`, `tool_use`, and `tool_result` blocks (the last of which
 * arrive on `user` events, not `assistant` ones, so they're skipped by the
 * event-type filter alone).
 *
 * Each line of `stdout` is one JSON object (JSONL); blank lines and lines that
 * fail to parse (partial writes, non-JSON stderr bleed) are skipped rather than
 * thrown on, so a malformed line never aborts extraction of the rest.
 *
 * A transcript with no real assistant text (thinking-only, tool-use-only, or
 * fully empty stdout) returns "" - this must stay true so the `!answer` "no
 * false green" gate in runHeadlessDispatch still fires on a genuine empty turn.
 */
export function extractAnswerFromStreamJson(stdout: string): string {
  const parts: string[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let event: unknown;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue; // not a JSON line - ignore rather than abort the whole parse
    }
    if (
      typeof event !== "object" ||
      event === null ||
      (event as { type?: unknown }).type !== "assistant"
    ) {
      continue;
    }
    const content = (event as { message?: { content?: unknown } }).message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (
        block &&
        typeof block === "object" &&
        (block as { type?: unknown }).type === "text" &&
        typeof (block as { text?: unknown }).text === "string"
      ) {
        parts.push((block as { text: string }).text);
      }
    }
  }
  return parts.join("\n").trim();
}

/** Shape written to logs/agent_results/<dispatchId>.json - audit parity with the retired dispatch_agent.py payload. */
export interface HeadlessDispatchResult {
  dispatchId: string;
  taskId: string;
  agent: string;
  provider: string;
  model?: string;
  question: string;
  answer: string | null;
  error: string | null;
  ts: string;
  // capped-BUILD only (t-1783040997456): the parked branch, the evidence-gate verdict,
  // and the merge-review approval intent id. Absent for read-only capped dispatches.
  cappedBuild?: boolean;
  branch?: string;
  reviewReady?: boolean;
  intentId?: string | null;
  gateReason?: string;
}

/**
 * Run a capped task-dispatch headlessly through the Claude Code CLI, honoring
 * `route` (from resolveAgentRoute - provider is "local" or "openrouter" here; the
 * caller uses the tmux path for "claude" and never reaches here for "defer",
 * which throws before a route exists). Writes the CLOSE ledger record itself;
 * the caller owns the OPEN record and must NOT await this - see spawnHeadlessDispatch.
 */
export async function runHeadlessDispatch(opts: {
  agent: string;
  taskId: string;
  dispatchId: string;
  question: string;
  route: ResolvedRoute;
}): Promise<HeadlessDispatchResult> {
  const { agent, taskId, dispatchId, question, route } = opts;
  let answer: string | null = null;
  let error: string | null = null;

  // Is this a capped-BUILD dispatch (write-capable, fenced) vs a read-only capped
  // dispatch? role + kill-switch (t-1783040997456). Read the schema once; a read
  // failure fails safe (isCappedBuild=false → read-only path, unchanged behavior).
  let schema: AgentPermissionsSchema | null = null;
  try {
    schema = JSON.parse(fs.readFileSync(AGENT_SETTINGS, "utf8")) as AgentPermissionsSchema;
  } catch {
    schema = null;
  }
  const isCappedBuild = !!schema && shouldUseCappedBuild(schema, agent, route.provider);

  let cb: CappedBranch | null = null;
  let gate: ReturnType<typeof runEvidenceGate> | null = null;
  let busy = false;

  // ── Pre-dispatch branch guard + credential fence (design §4 / Layer 3) ────────
  // Put HEAD on capped/<taskId> BEFORE spawning, so branch-only is a property of the
  // environment, not a request. Acquires the serialization lock (released below).
  let extraEnv: Record<string, string> = {};
  if (isCappedBuild) {
    try {
      cb = prepareCappedBranch(taskId);
      extraEnv = cappedGitEnv();
    } catch (e) {
      if (e instanceof CappedBuildBusyError) {
        busy = true;
      } else {
        error = redactSecrets((e as Error).message, route.env);
      }
    }
  }

  // Only spawn if we are not busy and the branch guard (when required) succeeded.
  if (!busy && !(isCappedBuild && !cb)) {
    try {
      const agentSettingsPath = resolveAgentSettingsPath(agent, route.provider); // same chokepoint as ensureSession, capped-aware
      // g-075: same outward fence as the tmux path - both flags, unconditionally,
      // for ALL providers (claude/openrouter/local). A throw → status "failed".
      const mcpConfigPath = resolveAgentMcpConfigPath(agent);
      // t-136 (Asclepius root cause): the CLI's own -p text/json `result` synthesis
      // comes back empty for OpenRouter-backed models (confirmed: kimi-k2.6,
      // minimax-m3) whose turn emits its `text` block before trailing
      // thinking/redacted_thinking blocks. For non-"claude" providers only, ask
      // for the raw transcript instead and reconstruct the answer ourselves -
      // the "claude" (uncapped) path is untouched, byte-for-byte, below.
      const { stdout } = await run(
        CLAUDE_BIN,
        [
          "-p", question,
          "--agent", agent,
          "--permission-mode", "default",
          "--settings", agentSettingsPath,
          "--mcp-config", mcpConfigPath,
          "--strict-mcp-config",
          ...(route.provider === "claude" ? [] : ["--output-format", "stream-json", "--verbose"]),
          ...route.args,
        ],
        {
          cwd: AGENT_CWD,
          env: childEnv({ ...route.env, ...extraEnv }),
          timeout: HEADLESS_DISPATCH_TIMEOUT_MS,
          // 32MB (was 8MB): non-claude dispatches now capture full
          // --output-format stream-json --verbose output, which inlines every
          // tool_result payload - heavy research dispatches (e.g. hermes
          // reading large pages) can exceed 8MB and make execFile throw,
          // producing a spurious "failed". Shared with the claude path too;
          // this only raises the ceiling, never lowers it.
          maxBuffer: 32 * 1024 * 1024,
        },
      );
      answer = route.provider === "claude" ? stdout.trim() : extractAnswerFromStreamJson(stdout);
    } catch (err) {
      error = redactSecrets((err as Error).message, route.env);
    }

    // ── Evidence gate (design Layer 4 - do NOT trust the model's "done") ────────
    if (isCappedBuild && cb) {
      try {
        gate = runEvidenceGate(cb);
      } catch (e) {
        gate = null;
        error = error ?? (e as Error).message;
      }
    }
  }

  // release the working-tree lock only AFTER the evidence gate has read the branch.
  if (isCappedBuild) releaseLock();

  // Status truth table. For a capped BUILD dispatch the EVIDENCE GATE - not stdout,
  // not the model's word - decides review-ready vs blocked (Athena finding #3 / #4).
  let status: LedgerStatus;
  if (busy) {
    status = "blocked";
    error = "capped-build dispatch skipped: another capped build is in flight";
    answer = null;
  } else if (error) {
    status = "failed";
  } else if (isCappedBuild) {
    if (!cb) {
      status = "blocked";
      error = error ?? "capped-build branch guard failed - nothing dispatched";
    } else if (gate?.ok) {
      status = "done"; // review-ready: parked on capped/<taskId>, approval intent pending
    } else {
      status = "blocked";
      error = gate?.reason ?? "capped-build evidence gate failed";
    }
  } else if (!answer) {
    // Athena finding #2 (no false green): clean exit + empty stdout is NOT success.
    status = "blocked";
    error = "headless dispatch produced empty or whitespace-only stdout - no answer to accept";
    answer = null;
  } else {
    status = "done";
  }

  // Post the capped.merge-review approval intent (design §3) whenever a branch was
  // parked - both the review-ready and the BLOCKED (tests-fail) cases, so the branch
  // is always visibly accounted for. Merge authority stays with Claude/the user (the
  // executor refuses a capped approver - see api/approvals/merge).
  let intentId: string | null = null;
  if (isCappedBuild && cb) {
    intentId = postMergeReviewIntent(cb, {
      agent,
      agentColor: agentColorFor(agent),
      taskId,
      ok: !!gate?.ok,
      testResult: gate?.reason ?? error ?? "no evidence",
    });
  }

  const result: HeadlessDispatchResult = {
    dispatchId, taskId, agent,
    provider: route.provider,
    model: route.model,
    question, answer, error,
    ts: new Date().toISOString(),
    ...(isCappedBuild
      ? {
          cappedBuild: true,
          branch: cb?.branch,
          reviewReady: !!gate?.ok,
          intentId,
          gateReason: gate?.reason,
        }
      : {}),
  };

  try {
    const resultsDir = path.join(ATLAS_HOME, "logs", "agent_results");
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.writeFileSync(path.join(resultsDir, `${dispatchId}.json`), JSON.stringify(result, null, 2));
  } catch {
    // audit trail only - never let a write failure mask the ledger CLOSE below
  }

  const provenance = isCappedBuild
    ? `[capped-tier] ${route.provider} (${route.model ?? "default"}) · ${cb?.branch ?? "no-branch"} · re-review when Claude returns`
    : `${route.provider}-model (${route.model ?? "default"}) · triage-grade · re-review when Claude returns`;
  const snippet = (answer || "").slice(0, 160).replace(/\n/g, " ");
  appendLedger({
    dispatchId, taskId, agent,
    path: "agent",
    session: "headless",
    status,
    ts: result.ts,
    summary: (status !== "done" ? `${isCappedBuild ? "[capped-tier] " : ""}headless dispatch ${status}: ${error}` : `[${provenance}] ${snippet}`).slice(0, 280),
  });

  // Durable Report for this dispatch (Phase B close-and-report). appendReport is
  // the canonical validated store-writer. The deriver dedups on terminal-ledger
  // existence and bridge wrote the terminal record above, so the deriver will NOT
  // also write a Report for this dispatchId, no double-Report.
  try {
    const outcomeText = status === "done" ? (answer || "") : (error || "no evidence");
    const title = (question.split("\n")[0] || `Dispatch ${taskId}`).slice(0, 80);
    const excerpt = outcomeText.slice(0, 200).replace(/\n/g, " ");
    let bodyField: Pick<Report, "body"> | Pick<Report, "bodyPath"> | Record<string, never> = {};
    if (Buffer.byteLength(outcomeText, "utf-8") < REPORT_BODY_CAP_BYTES) {
      bodyField = outcomeText ? { body: outcomeText } : {};
    } else {
      const bodyPath = path.join(ATLAS_HOME, "logs", "agent_results", `${dispatchId}.body.md`);
      try { fs.writeFileSync(bodyPath, outcomeText); bodyField = { bodyPath }; } catch {}
    }
    const report: Report = {
      id: newReportId(), taskId, dispatchId, agent, title,
      category: isCappedBuild ? "build" : "research", kind: "markdown",
      status, date: result.ts, excerpt, goal: question, ...bodyField,
    };
    appendReport(report);
  } catch { /* best-effort, never mask the dispatch result */ }

  try { reapSession(`dispatch-${opts.dispatchId}`); } catch {}

  return result;
}

/**
 * Fire-and-forget wrapper for runHeadlessDispatch - the HTTP route calls this and
 * returns immediately (matches the old spawnAgentDispatch contract). cockpit is a
 * long-lived launchd-managed Next.js server (not serverless), so an un-awaited
 * promise keeps running after the response is sent; a mid-dispatch server restart
 * orphans the OPEN ledger record the same way a killed detached child process used
 * to. CORRECTION (Athena finding #4, t-1783002257008): there is NO auto-close for
 * that case today - reaper.ts only closes an agent's *tmux session* given an already-
 * terminal ledger record; it does not fabricate a CLOSE record for an orphaned
 * OPEN one. An orphaned OPEN record from a mid-dispatch restart currently sits
 * open until a human/reconciler change closes it - track separately if that
 * becomes a real problem.
 */
export function spawnHeadlessDispatch(opts: {
  agent: string;
  taskId: string;
  dispatchId: string;
  question: string;
  route: ResolvedRoute;
}): void {
  try {
    registerSession({
      id: `dispatch-${opts.dispatchId}`,
      kind: "dispatch",
      label: opts.agent,
      tmuxName: null,
      mode: "watch",
      taskId: opts.taskId,
      createdAt: Date.now(),
      lastActivity: Date.now(),
    });
  } catch {}
  void runHeadlessDispatch(opts).catch((err) => {
    // runHeadlessDispatch catches its own errors internally; this only guards
    // against a truly unexpected throw (e.g. appendLedger somehow throwing).
    console.error(`[headless-dispatch] ${opts.dispatchId} unexpected failure:`, err);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * True when a Claude TUI pane has finished painting its input prompt and is idle -
 * i.e. it can actually accept keystrokes. The signal is the input prompt row (`❯`)
 * plus the box rules that frame it, and NOT mid-generation. Deliberately model-
 * independent: it must not key off "Opus" (agents can run Sonnet - see model-routing),
 * which would falsely time out a perfectly-ready agent.
 */
export function isReady(pane: string): boolean {
  const hasPrompt = /^\s*❯/m.test(pane); // input prompt row is painted
  const hasFrame = /^─{10,}/m.test(pane); // the box rules around the input row
  return hasPrompt && hasFrame && !isBusy(pane);
}

/**
 * Detect a one-time first-run onboarding screen that blocks a fresh TUI before it
 * reaches the input prompt (e.g. the "Mouse support" menu, theme picker, or a
 * "Press Enter to continue" gate). Strictly subordinate to isReady: returns false
 * the instant a `❯` prompt is painted, so a stray dismiss-Enter can never land in a
 * live input. NOTE: not reproducible on an already-onboarded machine - handled
 * defensively, not verified.
 */
function isOnboarding(pane: string): boolean {
  if (/^\s*❯/m.test(pane)) return false; // prompt is up - past any onboarding
  return /Mouse support|text style that looks best|Press Enter to continue|Use Claude'?s default|Choose the .* style/i.test(
    pane,
  );
}

/**
 * Poll a freshly-spawned session until its TUI input prompt is painted and idle,
 * dismissing the one-time onboarding screen if it appears, before any message is
 * sent. Returns true when ready, false on timeout. A cold spawn takes ~1.5s to
 * paint; the old fixed ~400ms timer fired keystrokes into a not-yet-painted input
 * and the submission was silently lost - the agent never received the message and the
 * UI span "researching…" forever (t-128). A warm, idle session passes on the first
 * poll, so this does not slow the happy path.
 */
export async function waitForReady(session: string, timeoutMs = 15000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pane = await capturePane(60, session).catch(() => "");
    if (isReady(pane)) return true;
    if (isOnboarding(pane)) {
      await run(TMUX, ["send-keys", "-t", session, "Enter"]).catch(() => {});
      await sleep(500);
      continue;
    }
    await sleep(250);
  }
  return false;
}

/**
 * Send a message into the interactive `atlas` claude session.
 * CRITICAL (proven by the bridge spike): the message text and the Enter must be
 * SEPARATE send-keys calls - bundling them races the claude TUI and never submits.
 * `-l --` sends the text literally so tmux doesn't interpret `;`, leading `-`, etc.
 *
 * t-291: a leading `/` (a slash command, e.g. `/clear`) submits FINE with this exact
 * literal-paste + single-Enter sequence when the pane is idle - that was NOT the bug.
 * Empirically (scratch tmux repro, Claude Code v2.1.202, 10+ trials): the real failure
 * is that when the pane is BUSY (mid-generation), the same send-keys sequence gets the
 * command QUEUED by the TUI instead of run - the pane shows the command boxed under
 * "Press up to edit queued messages," and it only actually executes once the CURRENT
 * turn finishes. A queued /clear can therefore sit un-run for the full length of
 * Atlas's in-flight turn (which can be minutes during a background dispatch), which is
 * exactly the "sticks in the input un-run" symptom observed live. Plain chat messages
 * are fine to queue (that's the TUI's normal multi-turn queueing), so only slash
 * commands wait out busy first - waiting for idle makes the command submit
 * immediately instead of silently deferring.
 */
export async function sendToSession(text: string, session: string = SESSION): Promise<void> {
  const clean = text.replace(/\r?\n/g, " ").trim();
  if (!clean) return;
  if (clean.startsWith("/")) {
    // t-291b: a slash command (e.g. /clear) must land on a CLEAN IDLE prompt or the
    // TUI queues it ("Press up to edit queued messages") and queued slash commands
    // never execute. Two failure modes proven live: (1) sent mid-generation -> queued;
    // (2) sent right after a turn ends (or after the route's waitForReady waited out a
    // busy turn) -> STILL queued, because the TUI is in a post-turn/queued state, not a
    // clean prompt. Fix: ALWAYS send Escape first for a slash command - it interrupts an
    // in-flight turn AND flushes any pending queue/input, leaving a clean idle prompt -
    // then wait for idle before submitting. Escape on an already-idle prompt is a no-op.
    // Verified end-to-end on a busy scratch session: essay mid-generation -> Escape
    // interrupts -> /clear clears.
    await run(TMUX, ["send-keys", "-t", session, "Escape"]);
    await sleep(400);
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const pane = await capturePane(30, session).catch(() => "");
      if (!isBusy(pane)) break;
      await run(TMUX, ["send-keys", "-t", session, "Escape"]); // still busy -> interrupt again
      await sleep(300);
    }
  }
  await run(TMUX, ["send-keys", "-t", session, "-l", "--", clean]);
  await sleep(400);
  await run(TMUX, ["send-keys", "-t", session, "Enter"]);
  // DEFENSIVE ONLY (t-291b): the cockpit no longer sends /clear through here -
  // the chat/send route intercepts it and calls clearSession (deterministic
  // kill + fresh respawn), because keystroke-driven /clear is racy. If a direct
  // caller still sends "/clear", at least drop the stale scrollback afterwards
  // so parseTranscript doesn't keep serving the pre-clear turns.
  if (clean === "/clear") {
    await sleep(1500); // let /clear repaint the fresh screen first
    await run(TMUX, ["clear-history", "-t", session]).catch(() => {});
  }
}

/**
 * Send with delivery verification - for COLD-SPAWNED sessions (t-257). A fresh
 * claude TUI paints its ❯ prompt at ~1s but only starts ACCEPTING input at ~4-5s
 * (measured empirically on v2.1.201), so waitForReady passes and the send-keys is
 * silently eaten - the exact "submit produces no reply" failure. After each send,
 * confirm the text echoed into the pane (or the session went busy processing it);
 * if neither, wait out the settle window and resend. Warm sessions pass on the
 * first attempt, so callers on the hot path lose nothing by using this.
 */
export async function sendToSessionVerified(
  text: string,
  session: string = SESSION,
  attempts = 3,
): Promise<boolean> {
  const clean = text.replace(/\r?\n/g, " ").trim();
  if (!clean) return true;
  const probe = clean.slice(0, 40);
  for (let i = 0; i < attempts; i++) {
    await sendToSession(clean, session);
    await sleep(800);
    const pane = await capturePane(200, session).catch(() => "");
    if (pane.includes(probe) || isBusy(pane)) return true;
    await sleep(2000); // settle window - the TUI wasn't accepting input yet
  }
  return false;
}

export interface SendAndAwaitReplyOpts {
  timeoutMs?: number;
  pollIntervalMs?: number;
  settlePolls?: number;
  captureLines?: number;
  io?: {
    capture: (lines: number, session: string) => Promise<string>;
    send: (text: string, session: string) => Promise<boolean>;
    sessionAlive?: (session: string) => Promise<boolean>;
    waitForReady?: (session: string, timeoutMs?: number) => Promise<boolean>;
  };
}

/**
 * Send `prompt` into a live claude TUI `session` and SYNCHRONOUSLY wait for the reply,
 * returning ONLY the new assistant turn's text. This is the warm-session counterpart to
 * the async chat/send + client-poll flow (which has no synchronous await): the Round Table
 * Facilitator needs the synthesis text back in-line, in seconds, from an already-running
 * session instead of a ~70s cold `claude -p` spawn.
 *
 * Dedicated-session only (R5): refuses the shared human `atlas` session outright - this
 * function drives roundtable/agent-* sessions, never the human's own.
 *
 * Completion detection is CONTENT-ANCHORED, not count-based (R1). The prior scheme
 * identified the reply by turn COUNT + slice(baselineCount) - on a warm session with
 * prior turns and a long reply, earlier turns can scroll off the capture window, which
 * silently truncated the reply or false-timed-out because the count no longer matched
 * what was visible. Instead:
 *   1. wait for the session to be idle before touching it (R3, waitForReady) so a prior
 *      in-flight turn is never mis-attributed as this call's reply, and the send is
 *      never queued behind someone else's busy turn.
 *   2. deliver the prompt with sendToSessionVerified (a cold TUI silently eats an
 *      un-echoed send; verified-send resends until the pane echoes or goes busy). Throw
 *      if delivery is never confirmed.
 *   3. poll a LARGE capture window (default 1200 lines, vs. the usual 400) so the
 *      prompt's echo and the reply both stay in view even on a busy scrollback. On each
 *      poll: parse the transcript and find the LAST "you" turn whose text contains a
 *      probe (the first ~40 chars of the prompt, flattened the same way
 *      sendToSessionVerified flattens it: `\r?\n` -> " "). That is the echo of what we
 *      just sent - the anchor. If it isn't there yet, keep waiting (submission not
 *      echoed, or a transient empty/clear repaint - both just mean "not yet").
 *   4. the reply is every "atlas" turn that appears AFTER the anchor in parse order,
 *      joined with "\n" - this is scroll-stable as long as the anchor stays in-window,
 *      regardless of how many earlier turns are no longer visible.
 *   5. completion is gated on `isReady(pane) && !detectPrompt(pane)` (R2), not a bare
 *      `!isBusy`: the TUI's input box only repaints once the WHOLE turn is done, and
 *      detectPrompt guards against a native permission prompt spuriously looking ready.
 *      This must hold for `settlePolls` CONSECUTIVE polls (default 3) to guard against a
 *      brief not-ready gap between tool steps.
 *   6. each poll also fails fast if the session has died (R4, sessionAlive) instead of
 *      spinning out to the full timeout.
 * The whole wait is bounded by `timeoutMs`; on expiry it THROWS so the caller can render
 * an honest failure notice rather than fabricate a reply.
 *
 * parseTranscript, isBusy, isReady and detectPrompt are pure, so the only tmux-touching
 * calls (capturePane, sendToSessionVerified, sessionAlive, waitForReady) are injectable
 * via `opts.io` for unit testing.
 */
export async function sendAndAwaitReply(
  session: string,
  prompt: string,
  opts: SendAndAwaitReplyOpts = {},
): Promise<string> {
  if (session === SESSION) {
    throw new Error(
      "sendAndAwaitReply: refuses the shared atlas session; use a dedicated session",
    );
  }

  const timeoutMs = opts.timeoutMs ?? 120_000;
  const pollIntervalMs = opts.pollIntervalMs ?? 750;
  const settlePolls = opts.settlePolls ?? 3;
  const captureLines = opts.captureLines ?? 1200;
  const capture = opts.io?.capture ?? capturePane;
  const send = opts.io?.send ?? ((t: string, s: string) => sendToSessionVerified(t, s));
  const checkAlive = opts.io?.sessionAlive ?? sessionAlive;
  const waitReady = opts.io?.waitForReady ?? waitForReady;

  // 1. R3 - don't touch a busy session: wait for it to be idle before baseline+send.
  const readyToSend = await waitReady(session, 15_000);
  if (!readyToSend) {
    throw new Error(`sendAndAwaitReply: session "${session}" was not ready to receive the prompt`);
  }

  // Unique per-call nonce (t-1b): the synthesis prompt built upstream (T3) always starts
  // with the same FACILITATOR_SYSTEM prefix, so every round's prompt shares identical
  // first-40-chars. A prefix-derived probe is therefore identical across rounds - in a
  // warm multi-round session, "the LAST you-turn matching the probe" can match a PRIOR
  // round's still-in-window prompt during the brief echo gap before the current prompt
  // paints, returning a STALE reply (and sendToSessionVerified's own includes(probe)
  // echo-check has the same blind spot). Prepending a unique nonce and anchoring on IT
  // instead of the prompt prefix means the anchor can never match a prior round: nonces
  // are generated fresh per call, so no two calls ever share one.
  const nonce = `rt-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  const stamped = `[[${nonce}]] ${prompt}`;

  // 2. deliver (verified) or fail loudly. The nonce is PREPENDED so it sits at the very
  // start of the sent text - always visible in the echoed you-turn even if the TUI
  // truncates a long input's tail.
  const delivered = await send(stamped, session);
  if (!delivered) {
    throw new Error(`sendAndAwaitReply: delivery to session "${session}" not confirmed`);
  }

  // The anchor probe: the nonce itself, unique per call - can never match a prior round.
  const probe = nonce;

  // 3-6. poll until the anchored reply is complete and settled
  const deadline = Date.now() + timeoutMs;
  let idleStreak = 0;
  while (Date.now() < deadline) {
    await sleep(pollIntervalMs);

    // 6. R4 - fail fast on a dead session instead of spinning to the deadline.
    if (!(await checkAlive(session))) {
      throw new Error(`sendAndAwaitReply: session died`);
    }

    const pane = await capture(captureLines, session).catch(() => "");
    const msgs = parseTranscript(pane);

    // find the LAST "you" turn that echoes our prompt (the anchor).
    let anchorIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === "you" && msgs[i].text.includes(probe)) {
        anchorIdx = i;
        break;
      }
    }
    if (anchorIdx === -1) {
      idleStreak = 0; // not echoed yet, or a transient empty/clear repaint - keep waiting
      continue;
    }

    const replyTurns = msgs.slice(anchorIdx + 1).filter((m) => m.role === "atlas");
    const settled = isReady(pane) && !detectPrompt(pane);
    if (replyTurns.length > 0 && settled) {
      idleStreak += 1;
      if (idleStreak >= settlePolls) {
        return replyTurns.map((t) => t.text).join("\n").trim();
      }
    } else {
      idleStreak = 0; // still generating, or a spurious not-ready gap
    }
  }
  throw new Error(
    `sendAndAwaitReply: no complete reply from session "${session}" within ${timeoutMs}ms`,
  );
}

export async function capturePane(lines = 400, session: string = SESSION): Promise<string> {
  // -J joins wrapped lines so long replies don't break mid-word at the pane edge.
  const { stdout } = await run(TMUX, ["capture-pane", "-t", session, "-p", "-J", "-S", `-${lines}`]);
  return stdout;
}

// lines that are claude-TUI chrome, not conversation
const CHROME = [
  /Claude Code v/,
  /Using .*\/model/,
  /Opus 4\.8 \|/, // statusline
  /for agents$/,
  /cwd:/i,
  /esc to interrupt/i,
  /^\s*[╭╮╰╯│─]+\s*$/, // box rules
];

function isChrome(line: string): boolean {
  if (/[▐▛▜▝▘█▌▎]/.test(line)) return true; // banner glyphs
  return CHROME.some((re) => re.test(line));
}

/**
 * Parse the captured pane into an ordered chat transcript.
 * `❯ text` = user turn; `⏺ text` (+ following continuation lines) = Atlas turn;
 * `✻ … for Ns` spinners, slash-commands, and TUI chrome are skipped.
 *
 * t-321 bug 1 (ghost/unsent user bubble): the ❯ glyph prefixes TWO different
 * things in the raw pane - a completed, submitted turn now sitting in
 * scrollback, AND the TUI's live input row (whatever text currently sits in
 * the box, typed or not, Enter pressed or not). Both render identically as
 * `❯ <text>`, so the old rule below treated the live, UNSENT input line as a
 * genuine "you" message. Proven live: `tmux capture-pane -t atlas` showed
 * "❯ start the attachments feature" sandwiched between a pair of `────…`
 * frame rules - the current input box, never submitted - while every real
 * historical turn (e.g. "❯ is client-a mac up") appears as a bare line with NO
 * framing around it. The frame-rule glyph is the same one isReady()/hasFrame
 * already uses to detect the input box, so the fix locates the LAST such
 * frame pair from the bottom and excludes any ❯ line inside it - that is
 * always the live, possibly-unsent input row, never a completed turn.
 */
export function parseTranscript(pane: string): ChatMsg[] {
  const lines = pane.split("\n");
  const isFrameLine = (s: string) => /^─{10,}/.test(s.trim());
  // scan from the bottom for the LAST pair of frame rules - the live input box.
  let liveInputStart = -1;
  let liveInputEnd = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (isFrameLine(lines[i])) {
      if (liveInputEnd === -1) liveInputEnd = i;
      else {
        liveInputStart = i;
        break;
      }
    }
  }
  const msgs: ChatMsg[] = [];
  let cur: ChatMsg | null = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/\s+$/, "");
    const t = line.trim();
    if (!t) {
      if (cur?.role === "atlas") cur.text += "\n";
      continue;
    }
    if (isChrome(t)) {
      cur = null;
      continue;
    }
    if (t.startsWith("❯")) {
      cur = null;
      const insideLiveInputBox = liveInputStart !== -1 && i > liveInputStart && i < liveInputEnd;
      if (insideLiveInputBox) continue; // live/unsent input row - never a completed turn
      const u = t.replace(/^❯\s*/, "").trim();
      if (u && !u.startsWith("/")) msgs.push({ role: "you", text: u });
      continue;
    }
    if (t.startsWith("⏺")) {
      cur = { role: "atlas", text: t.replace(/^⏺\s*/, "").trim() };
      msgs.push(cur);
      continue;
    }
    if (t.startsWith("✻") || t.startsWith("·")) {
      cur = null; // spinner / status line
      continue;
    }
    if (cur?.role === "atlas") cur.text += (cur.text ? "\n" : "") + t;
  }
  // tidy trailing whitespace in assistant turns
  for (const m of msgs) m.text = m.text.replace(/\n{2,}/g, "\n").trim();
  return msgs.filter((m) => m.text);
}

/**
 * Extract the context-window usage percentage from the Claude Code TUI status
 * line (t-289). The custom statusLine command (~/.claude/settings.json) prints
 * "<model> | Context: N% used | <cwd>" once context_window.used_percentage is
 * populated; a fresh/cleared session has no usage yet and the segment is simply
 * absent, so this returns null rather than 0 in that case. Scan the tail only -
 * the status line sits near the bottom, and matching the whole pane risks a
 * false hit if a past turn's text ever echoes the same words.
 */
export function parseContextPct(pane: string): number | null {
  const tail = pane.trimEnd().split("\n").slice(-12).join("\n");
  const m = tail.match(/Context:\s*(\d+)%\s*used/);
  return m ? Number(m[1]) : null;
}

/** true if Atlas appears to be mid-generation (spinner visible near the bottom). */
export function isBusy(pane: string): boolean {
  // The Claude TUI's working line sits ~6 lines ABOVE the input box (spinner +
  // separators + prompt + model line below it), so a last-4-lines window misses
  // it - scan a wider tail. Working-only markers: a live token counter
  // "↓/↑ N tokens", "esc to interrupt", or the spinner gerund "✻ Word…" (glyph
  // rotates ✻✶✳…). Do NOT match a bare "✻": idle shows "✻ Cooked/Brewed for Ns"
  // (past tense, no ellipsis/timer), which the old bare-✻ match false-positived
  // and the 4-line window accidentally hid.
  const tail = pane.trimEnd().split("\n").slice(-12).join("\n");
  return /esc to interrupt|[↑↓]\s*\d+\s*tokens|[✻✶✳✽✢✣✷✸✹]\s+\S+…/u.test(tail);
}

/**
 * Distinguish a GENUINE /clear from the TRANSIENT empty parses parseTranscript
 * also produces mid-generation or during a mode-change respawn (t-290). The
 * t-267 guard in CommandSpine holds the previous thread on ANY empty parse -
 * correct for those transients, but it also swallows a real /clear forever,
 * since a cleared pane parses to zero turns too.
 *
 * A real clear settles into: the TUI idle and fully painted (isReady - prompt
 * + frame, not busy) with the startup banner visible and zero parsed turns.
 * Both transient cases fail isReady: mid-generation is busy (isBusy), and a
 * cold respawn hasn't painted the prompt/frame yet (the ~1.5s window
 * waitForReady exists for) - so neither can be mistaken for a clear here. A
 * mode-change respawn that HAS settled resumes the prior conversation via
 * --continue (see restartAtlasSession), so it also carries messages.length >
 * 0 and is excluded by the caller's zero-turns check.
 */
export function isClearedPane(pane: string): boolean {
  return isReady(pane) && /Claude Code v/.test(pane);
}

/**
 * Guarded close of an agent tmux session - the single-sourced TOCTOU kill for the
 * Phase 2 reaper (docs/closed-loop-lifecycle-design.md §5). This is the ONLY place
 * an agent session is killed, so the busy/prompt re-check exists exactly once and can
 * never drift from a second copy (the silent-failure class this project kills).
 *
 * TOCTOU: the pane is re-captured and re-checked in THIS call, immediately before
 * `kill-session` - the same idempotency discipline as answerPrompt. The scan that
 * proposed a close happened earlier; a human may have started typing since, so the
 * authoritative gate is here, right before the kill.
 *
 * Refuses outright: the atlas session (the human's own), and a session that is
 * already gone (idempotent no-op). Aborts: a busy pane (mid-generation) or one
 * sitting at a native permission prompt with unanswered content. Returns a reason
 * either way; never throws.
 */
export async function closeSession(
  session: string,
): Promise<{ closed: boolean; reason: string }> {
  if (session === SESSION) return { closed: false, reason: "refused: atlas (human) session" };
  if (!(await sessionAlive(session))) return { closed: false, reason: "session not alive (gone)" };
  // TOCTOU re-check: capture the live tail right before the kill.
  const pane = await capturePane(40, session).catch(() => "");
  if (isBusy(pane)) return { closed: false, reason: "aborted: pane busy (mid-generation)" };
  if (detectPrompt(pane)) return { closed: false, reason: "aborted: pending permission prompt" };
  try {
    await run(TMUX, ["kill-session", "-t", session]);
  } catch (err) {
    // A concurrent close (or the session vanishing between the alive check and the
    // kill) lands here - treat a now-absent session as success, surface anything else.
    if (!(await sessionAlive(session))) {
      try { reapSession(session); } catch {}
      return { closed: true, reason: "killed (already gone)" };
    }
    return { closed: false, reason: `kill failed: ${(err as Error).message}` };
  }
  try { reapSession(session); } catch {}
  return { closed: true, reason: "killed" };
}

/** A native Claude Code TUI permission prompt detected in an agent's pane. */
export interface PendingPrompt {
  raw: string; // the prompt question line
  options: string[]; // e.g. ["1. Yes", "2. No, ..."]
  detectedAt: number;
}

/**
 * Detect the native Claude Code permission prompt in captured pane text.
 * The TUI renders a boxed selection list anchored on "Do you want to ..." with
 * numbered options, the first being an affirmative (1. Yes). Returns null when no
 * live prompt is present. Match on the live tail only (the prompt is interactive at
 * the bottom) so a scrolled-up, already-answered prompt never matches.
 */
export function detectPrompt(pane: string): PendingPrompt | null {
  const lines = pane.split("\n");
  // t-265: some prompts render "This command requires approval" as the anchor line
  // (with or without a "Do you want to proceed?" beneath it) - recognize both.
  const qIdx = lines.findIndex((l) => /Do you want to|requires approval/i.test(l));
  if (qIdx === -1) return null;
  const opts = lines
    .slice(qIdx)
    .map((l) => l.trim())
    .filter((l) => /^[❯>]?\s*\d+\.\s+\S/.test(l))
    .map((l) => l.replace(/^[❯>]\s*/, ""));
  if (opts.length < 2) return null; // need at least Yes/No
  if (!/^1\.\s*Yes/i.test(opts[0])) return null;
  return { raw: lines[qIdx].trim(), options: opts, detectedAt: Date.now() };
}

/**
 * Answer a pending native permission prompt by sending the option digit.
 * Race-safe per the spike-bridge.sh gotcha: the digit and the Enter are SEPARATE
 * send-keys calls with a pause between - bundling them races the TUI and drops the
 * keystroke. Idempotent: if no prompt is detected at entry, send nothing and return
 * true (kills the double-answer race). Success = the "Do you want to" prompt is gone.
 * Do NOT gate on isBusy here - a live prompt IS the not-busy state.
 */
export async function answerPrompt(session: string, choice: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await capturePane(40, session).catch(() => "");
    if (!detectPrompt(before)) return true; // already answered/gone - idempotent
    await run(TMUX, ["send-keys", "-t", session, "-l", "--", choice]);
    await sleep(400);
    await run(TMUX, ["send-keys", "-t", session, "Enter"]);
    await sleep(900);
    const after = await capturePane(40, session).catch(() => "");
    if (!detectPrompt(after)) return true; // prompt cleared = answered
  }
  return false;
}

/**
 * Deterministic /clear (t-291b final): kill the session and cold-respawn it FRESH.
 *
 * The previous approach sent `/clear` as keystrokes into the live TUI and was
 * racy three ways, all observed live on v2.1.202: (1) sent mid-generation the
 * TUI QUEUES the command ("Press up to edit queued messages") and queued slash
 * commands never auto-execute; (2) the Escape-then-send interrupt dance races
 * the turn ending on its own - sometimes /clear lands on a freed prompt,
 * sometimes it queues anyway; (3) even a successful /clear only repaints the
 * screen - the pre-clear conversation survives in tmux SCROLLBACK, which
 * parseTranscript reads (500 lines), so the transcript kept showing old turns.
 *
 * A kill + fresh respawn has none of those: no queue, no interrupt timing, no
 * scrollback. The respawn goes through ensureSession - the SAME spawn flags,
 * settings fence, and routing chokepoint as any cold spawn - and, critically,
 * WITHOUT `continueSession`: unlike restartAtlasSession's mode-change respawn
 * (which passes --continue to preserve the thread), a CLEAR must come up
 * genuinely empty. Agent sessions never pass --continue, so a fresh agent spawn is
 * empty by construction.
 *
 * Waits for the fresh TUI to paint (waitForReady) so the transcript route's
 * isClearedPane (isReady + banner) reads true the moment this resolves, then
 * clear-history as belt-and-braces so zero stale scrollback can leak into
 * capturePane. Works for both agent sessions and the atlas session (an explicit
 * human /clear from the cockpit is consent to respawn, same as
 * restartAtlasSession's rationale).
 */
export async function clearSession(
  agentId?: string | null,
): Promise<{ ok: boolean; error?: string }> {
  const session = sessionNameFor(agentId);
  if (await sessionAlive(session)) {
    try {
      await run(TMUX, ["kill-session", "-t", session]);
    } catch {
      // vanished between the check and the kill is fine; anything else is not
      if (await sessionAlive(session)) return { ok: false, error: "kill-failed" };
    }
  }
  try {
    // Fresh spawn, NEVER --continue (see docblock). ensureSession(atlas) reads
    // the current permission mode from runtime.json, so a cleared atlas keeps
    // its configured mode - only the conversation is dropped.
    await ensureSession(agentId);
  } catch {
    // Routing said this agent can't spawn right now (deferred/parked). The kill
    // already happened, so the conversation IS cleared - the session is simply
    // offline until routing allows a respawn. Report cleared, not failure.
    return { ok: true };
  }
  // Cold spawn paints in ~1.5s (agents) to ~25s (atlas persona) - wait so the
  // caller can rely on the transcript reading cleared:true immediately after.
  const ready = await waitForReady(session, 30_000);
  await run(TMUX, ["clear-history", "-t", session]).catch(() => {});
  if (!ready) return { ok: false, error: "respawn-not-ready" };
  return { ok: true };
}

/**
 * Kill + cold-respawn the interactive `atlas` session so a changed
 * atlas_permission_mode (t-267) takes effect - --permission-mode is a LAUNCH
 * flag, there is no live toggle. This is deliberately NOT closeSession (which
 * refuses the atlas session as "the human's own"): the ONLY caller is the
 * permission-mode API route, i.e. an explicit human action in the cockpit, so
 * the human is consenting to a respawn. The respawn goes through ensureSession
 * (null), which reads the freshly-written mode from runtime.json - write the
 * mode BEFORE calling this.
 *
 * t-283: the respawn passes { continueSession: true } so the SAME most-recent
 * conversation resumes in the new mode instead of a blank session - the human
 * no longer loses their thread on a mode change. This is safe here specifically
 * because restartAtlasSession only ever runs against a session that WAS alive a
 * moment ago (the `if (await sessionAlive(SESSION))` above), so a prior
 * conversation is guaranteed to exist; see buildAtlasSpawnArgs for why
 * continueSession must never be set on a first-ever cold spawn.
 */
export async function restartAtlasSession(): Promise<{ killed: boolean }> {
  let killed = false;
  // Capture the pre-kill alive state: --continue must only be passed when a prior
  // conversation is guaranteed to exist. If the session was ALREADY dead on entry
  // (fresh boot, a prior failed respawn, or an external kill), `claude --continue`
  // finds no history and exits immediately, silently killing the fresh pane. So we
  // gate continueSession on wasAlive rather than assuming it (Athena t-283 re-check).
  const wasAlive = await sessionAlive(SESSION);
  if (wasAlive) {
    try {
      await run(TMUX, ["kill-session", "-t", SESSION]);
      killed = true;
    } catch {
      // vanished between the check and the kill - treat as already dead
      killed = !(await sessionAlive(SESSION));
    }
  }
  // cold respawn with the new --permission-mode; resume the prior conversation only
  // if there WAS one (wasAlive), else spawn fresh so the pane never dies on --continue.
  await ensureSession(null, { continueSession: wasAlive });
  return { killed };
}
