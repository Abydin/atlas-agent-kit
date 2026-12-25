import { paths } from "@/lib/paths";
import { capState, isClaudeCapped, pauseResumeEnabled, readRuntime, type Runtime } from "@/lib/model";
import { readJsonStore } from "@/lib/jsonStore";
import { readKeysEnv } from "@/lib/keysEnv";

/**
 * Model routing (t-1782996266492): one source of truth for which provider+model
 * each agent runs on, consumed at the agent spawn point (bridge.ts ensureSession).
 * The table itself lives in config/model-routing.json (tracked, no secrets) -
 * this module only resolves it against cap state and turns the result into the
 * env/args a spawn call needs.
 */

export type Provider = "claude" | "local" | "openrouter" | "defer";

export interface RouteEntry {
  provider: Provider;
  model?: string;
}

export interface ModelRoutingTable {
  _readme?: string;
  default: RouteEntry;
  agents: Record<string, { normal: RouteEntry; capped: RouteEntry }>;
}

/** Env/args a spawned CLI process needs for its provider. Empty for "claude" (no change). */
export interface ResolvedRoute {
  provider: Exclude<Provider, "defer">;
  model?: string;
  env: Record<string, string>;
  args: string[];
}

/** Thrown when the resolved route for an agent is "defer" - caller must not spawn. */
export class DeferredAgentError extends Error {
  agent: string;
  until: string | null;
  constructor(agent: string, until: string | null) {
    super(
      until
        ? `${agent} deferred until cap lifts (${until})`
        : `${agent} deferred until cap lifts`,
    );
    this.name = "DeferredAgentError";
    this.agent = agent;
    this.until = until;
  }
}

/**
 * Thrown when a dispatch is PARKED (t-1783075223971): Claude is capped but the reset
 * is SHORT (gap <= short_reset_threshold_min) and the pause/auto-resume path is enabled.
 * The caller must NOT spawn and must NOT fall to the capped route - it parks the work
 * (parkedDispatch.park) and the resume poller replays it on full-trust Claude at reset.
 * A strict PRE-STEP: it short-circuits BEFORE the capped branch (openrouter/local/defer),
 * so a parked dispatch never touches the capped fences. Parallel in shape to
 * DeferredAgentError so callers add one catch arm alongside the established pattern.
 */
export class ParkedAgentError extends Error {
  agent: string;
  until: string;
  constructor(agent: string, until: string) {
    super(`${agent} parked until Claude reset (${until}) - auto-resuming`);
    this.name = "ParkedAgentError";
    this.agent = agent;
    this.until = until;
  }
}

export function readModelRoutingTable(): ModelRoutingTable {
  return readJsonStore<ModelRoutingTable>(paths.modelRouting, {
    default: { provider: "local", model: "qwen3:8b" },
    agents: {},
  });
}

/**
 * Read OPENROUTER_API_KEY out of config/keys.env via the shared keysEnv parser
 * (lib/keysEnv.ts - extracted from here for t-223 so the publish pipeline and
 * the router share one source of truth). Returns "" if the file or key is
 * missing - callers decide whether that's fatal.
 */
export function readOpenRouterKey(): string {
  return readKeysEnv(["OPENROUTER_API_KEY"]).OPENROUTER_API_KEY ?? "";
}

export interface ResolveOpts {
  table?: ModelRoutingTable;
  runtime?: Runtime;
}

/**
 * Resolve the provider+model route for an agent, honoring the cap switch
 * (config/runtime.json claude_capped, expiring at claude_capped_until - see
 * isClaudeCapped in cockpit/lib/model.ts). Throws DeferredAgentError when the
 * resolved route is "defer" (capped + a build/review agent) - the caller must
 * not spawn and should surface this as a 409.
 */
export function resolveAgentRoute(agentId: string, opts: ResolveOpts = {}): ResolvedRoute {
  const table = opts.table ?? readModelRoutingTable();
  const runtime = opts.runtime ?? readRuntime();
  const id = agentId.toLowerCase();
  const capped = isClaudeCapped(runtime);

  // Short-reset PARK is a strict PRE-STEP (design §5): when capped AND the reset is
  // short AND the kill-switch is on, short-circuit BEFORE any capped route is selected
  // (openrouter/local/defer). A parked dispatch never enters the capped branch, so it
  // never touches the capped fences; the resume poller replays it as a NORMAL claude
  // dispatch at reset. This lives at the SOLE routing authority so both the tmux path
  // (ensureSession) and the headless dispatch honor it for free, exactly once.
  if (capped && pauseResumeEnabled(runtime)) {
    const cs = capState(runtime);
    if (cs.shortReset && cs.until) {
      throw new ParkedAgentError(id, cs.until);
    }
  }

  const entry = table.agents[id];
  const route: RouteEntry = capped
    ? (entry?.capped ?? table.default)
    : (entry?.normal ?? table.default);

  if (route.provider === "defer") {
    throw new DeferredAgentError(id, runtime.claude_capped_until ?? null);
  }

  if (route.provider === "local") {
    return {
      provider: "local",
      model: route.model,
      // ANTHROPIC_API_KEY explicitly cleared (mirrors the openrouter branch below) so a
      // stray real key in the parent process env can never let a "local"-routed agent slip
      // through to the real Anthropic API - the routing table is the sole authority.
      env: {
        ANTHROPIC_BASE_URL: "http://localhost:11434",
        ANTHROPIC_AUTH_TOKEN: "ollama",
        ANTHROPIC_API_KEY: "",
      },
      args: route.model ? ["--model", route.model] : [],
    };
  }

  if (route.provider === "openrouter") {
    return {
      provider: "openrouter",
      model: route.model,
      env: {
        ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
        ANTHROPIC_AUTH_TOKEN: readOpenRouterKey(),
        ANTHROPIC_API_KEY: "",
      },
      args: route.model ? ["--model", route.model] : [],
    };
  }

  // "claude" - current behavior, unchanged: no new env, no --model flag
  // (the model comes from the agent's ~/.claude/agents/<agent>.md front-matter).
  return { provider: "claude", model: route.model, env: {}, args: [] };
}

/** Display-only view of an agent's routing (t-1783001114895 AgentDetail panel / fleet cards). */
export interface AgentRouteInfo {
  agent: string;
  /** Is the cap switch active right now (config/runtime.json, honoring claude_capped_until). */
  capped: boolean;
  cappedUntil: string | null;
  /** The "normal" (uncapped) route entry from the table - provider is never "defer" here. */
  normal: RouteEntry;
  /** The route entry used while capped - may be provider "defer". */
  cappedFallback: RouteEntry;
  /** The route actually in effect right now given current cap state - may be "defer". */
  effective: RouteEntry;
}

/**
 * Non-throwing counterpart to resolveAgentRoute for read-only display (panels, cards).
 * resolveAgentRoute throws DeferredAgentError on a capped "defer" agent because callers there
 * must not spawn a session; here we just want to show the state, including "defers when
 * capped", so we return the raw table entries instead of raising.
 */
export function describeAgentRoute(agentId: string, opts: ResolveOpts = {}): AgentRouteInfo {
  const table = opts.table ?? readModelRoutingTable();
  const runtime = opts.runtime ?? readRuntime();
  const id = agentId.toLowerCase();
  const capped = isClaudeCapped(runtime);
  const entry = table.agents[id];
  const normal = entry?.normal ?? table.default;
  const cappedFallback = entry?.capped ?? table.default;
  return {
    agent: id,
    capped,
    cappedUntil: runtime.claude_capped_until ?? null,
    normal,
    cappedFallback,
    effective: capped ? cappedFallback : normal,
  };
}
