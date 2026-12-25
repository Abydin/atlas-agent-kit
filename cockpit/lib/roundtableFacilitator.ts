import path from "node:path";
import { resolveAgentRoute, DeferredAgentError, ParkedAgentError } from "@/lib/modelRouting";
import { isClaudeCapped, readRuntime, runWithStdin, PYTHON, type Runtime } from "@/lib/model";
import { selectAgents } from "@/lib/roundtable";
import { ATLAS_HOME } from "@/lib/paths";
import { loadAgentCharter, type Agent } from "@/lib/pantheon";
import { AGENT_NAMES } from "@/lib/agents";
import type { InviteMarker } from "@/lib/projector/extractArtifact";
import {
  ensureRoundtableSession,
  ensureSession,
  sendAndAwaitReply,
  waitForReady,
} from "@/lib/bridge";

/**
 * Round Table Facilitator engine (Slice 2 Sub-A, Phase 1).
 *
 * Replaces the old `capped = true` hardcode in app/api/roundtable/route.ts with the
 * single routing authority (resolveAgentRoute). The Facilitator's closing synthesis
 * runs on real Claude when uncapped and on the free floor (roundtable_engine.py)
 * when capped; speaker selection is a free, deterministic moderation step.
 */

export interface TurnTier {
  /** Run this turn on real headless/warm Claude (true) or the free floor engine (false). */
  useClaude: boolean;
  /** Mirrors isClaudeCapped(runtime) for the response contract. */
  capped: boolean;
  /** Human-readable path for the response modelPath field / per-turn logging. */
  modelPath: string;
}

/**
 * Resolve ONE speaker's tier via resolveAgentRoute(agentId) - the single routing authority.
 * The uncapped "claude" provider means the turn speaks from real Claude (the agent's own
 * warm session, or the warm `roundtable` session for atlas's synthesis); any non-claude
 * outcome (openrouter/local, or a capped short-reset PARK / DEFER, which throw) means the
 * free floor. Generalizes the old resolveFacilitatorTier (which hardcoded "atlas") so
 * every speaker routes through the exact same authority, per-agent, per-turn.
 *
 * atlas keeps the "roundtable" session label in modelPath so the synthesis leg of the
 * response contract is byte-identical to Phase 1b; an agent gets a "agent-<id>" label.
 */
export function resolveTurnTier(agentId: string, opts: { runtime?: Runtime } = {}): TurnTier {
  const runtime = opts.runtime ?? readRuntime();
  const capped = isClaudeCapped(runtime);
  const id = agentId.toLowerCase();
  const label = id === "atlas" ? "roundtable" : `agent-${id}`;
  try {
    const route = resolveAgentRoute(id, { runtime });
    if (route.provider === "claude") {
      return { useClaude: true, capped, modelPath: `claude-warm (${label})` };
    }
    return { useClaude: false, capped, modelPath: "openrouter-free (roundtable_engine)" };
  } catch (err) {
    // A capped agent can PARK (short reset) or DEFER; both mean: use the free floor now.
    if (err instanceof ParkedAgentError || err instanceof DeferredAgentError) {
      return { useClaude: false, capped, modelPath: "openrouter-free (roundtable_engine)" };
    }
    throw err;
  }
}

const ROUNDTABLE_SCRIPT = path.join(ATLAS_HOME, "scripts", "roundtable_engine.py");

/**
 * The Facilitator's synthesis-only system prompt. Atlas gives ZERO domain opinions
 * here (design section 3.1): its single job is to summarize what the specialists
 * decided, accurately, with no fabricated task ids, ownership, or facts. This is the
 * moderation summary that fixes the "skimmed the board, mis-stated ownership" bug at
 * the source, on real Claude when uncapped.
 */
export const FACILITATOR_SYSTEM =
  "You are Atlas, the Facilitator moderating a Round Table of specialist AI agents " +
  "(the pantheon) for the user, a senior software engineer who runs Atlas. " +
  "You do NOT give your own domain opinions. Your only job is to synthesize what the " +
  "specialists decided into a tight, accurate summary. Report ONLY what a specialist " +
  "actually said or what the provided context states. Never invent task ids, task " +
  "ownership, project names, or facts. If the round does not resolve the question, " +
  "say so plainly. Keep the synthesis to 2 to 4 sentences.";

export interface RoundReply {
  agent: string;
  text: string;
}

/**
 * Split a round's raw invites into perform dispatches and next-round speak seats.
 * First mention of an agent wins (an agent invited twice, or to both modes, resolves once);
 * an agent already seated this round, or atlas, is dropped. Pure and deterministic.
 */
export function partitionInvites(
  invites: InviteMarker[],
  seated: string[],
): { performInvites: InviteMarker[]; speakInvites: string[] } {
  const seatedSet = new Set(seated.map((g) => g.toLowerCase()));
  const seen = new Set<string>();
  const performInvites: InviteMarker[] = [];
  const speakInvites: string[] = [];
  for (const inv of invites) {
    const agent = inv.agent.toLowerCase();
    if (agent === "atlas" || seatedSet.has(agent) || seen.has(agent)) continue;
    seen.add(agent);
    if (inv.mode === "perform") performInvites.push(inv);
    else speakInvites.push(agent);
  }
  return { performInvites, speakInvites };
}

/**
 * A specialist the Facilitator plans to bring in this round, on top of the seated
 * speakers. Structurally identical to InviteMarker (Phase 2 summons) so it folds
 * into the same partitionInvites pipeline as reactive ::invite markers.
 */
export interface PlannedSummon {
  agent: string;
  mode: "speak" | "perform";
  reason: string;
}

export interface FacilitatorPlan {
  agenda: string;
  speakers: string[];
  summons: PlannedSummon[];
}

/**
 * Deterministic, free moderation step: pick who speaks this round. First round (or a
 * table of 2 or fewer) means everyone speaks; a busier follow-up narrows to the two
 * best-matched, least-recently-heard participants via selectAgents. Agenda is the topic
 * verbatim. This is the LLM planner's fallback (Phase 2.5b): planRound calls this on
 * any capped/error/unparseable/invalid outcome, so its behavior stays byte-identical
 * to the pre-planner Phase 2 contract.
 */
export function planRoundHeuristic(opts: {
  topic: string;
  participants: string[];
  agents: Agent[];
  lastSpeakers: string[];
  firstRound: boolean;
}): FacilitatorPlan {
  const { topic, participants, agents, lastSpeakers, firstRound } = opts;
  const speakers =
    firstRound || participants.length <= 2
      ? [...participants]
      : selectAgents(topic, participants, agents, lastSpeakers, 2);
  return { agenda: topic, speakers, summons: [] };
}

/**
 * The Facilitator's PLANNING-only system prompt (Phase 2.5b). Atlas gives ZERO domain
 * opinions here either: its only job is to decide which seated participants speak this
 * round and which specialists to summon for a real, specific capability need the table
 * cannot cover itself. mode=perform pulls in an off-table result NOW (re-enters this
 * round); mode=speak seats a specialist for the NEXT round. Never summons a seated
 * participant or atlas. The single-fenced-JSON-block contract keeps parsing (below)
 * simple and bounded - no free prose to strip.
 */
export const PLANNER_SYSTEM =
  "You are Atlas, the Facilitator planning a Round Table of specialist AI agents " +
  "(the pantheon) for the user, a senior software engineer who runs Atlas. You " +
  "have ZERO domain opinions here - your only job is to plan the round: which seated " +
  "participants should SPEAK this round (judge this from the topic and the roster " +
  "capability summary below), and which specialists to SUMMON for a real capability " +
  "need the seated participants cannot cover. mode=perform summons a specialist for an " +
  "off-table result needed right now; mode=speak seats a specialist for the NEXT round " +
  "instead. Never summon a seated participant or atlas. Reply with EXACTLY ONE fenced " +
  "```json code block containing ONE JSON object of this shape (compact or pretty-" +
  "printed, your choice - keep string values short and plain so they render on one " +
  'line): {"agenda":"...","speakers":["agentId",...],"summons":[{"agent":"agentId","mode":"perform","reason":"..."}]}. ' +
  "speakers MUST be a subset of the seated participants listed below. Keep summons to " +
  "at most 4 and biased toward zero - speaking is the default outcome, summoning a new " +
  "specialist is the exception, only for a real, specific capability gap.";

/** Default planner timeout (mirrors the synthesis default): the warm `roundtable`
 * session normally replies in seconds; this bounds a stuck/cold reply. */
const DEFAULT_PLANNER_TIMEOUT_MS = 60_000;

/** Hard cap on planned summons per round (mirrors the reactive PERFORM_CAP_PER_ROUND
 * intent from roundtableStream.ts, applied here at validation time so a runaway LLM
 * plan can never fan out further than the prompt already asks it not to). */
const PLAN_SUMMONS_CAP = 4;

function truncateBullet(s: string, max = 70): string {
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * Token-bounded capability roster for the planner prompt. Only the SEATED participants
 * (never the whole pantheon) so the prompt stays small as the roster grows. Per
 * participant: role from the live PANTHEON.md roster (`agents`, already loaded by the
 * caller) plus up to 5 tool bullets and 2 boundary bullets from its own charter
 * (agents/<id>/AGENT.md), each clipped to 70 chars. An agent with no charter on disk gets
 * an honest "n/a" rather than a fabricated capability.
 */
export function summarizeRosterForPlanner(participants: string[], agents: Agent[]): string {
  return participants
    .map((id) => {
      const role = agents.find((g) => g.name.toLowerCase() === id.toLowerCase())?.role ?? "specialist";
      const charter = loadAgentCharter(id);
      const tools = (charter?.tools ?? []).slice(0, 5).map((t) => truncateBullet(t));
      const boundaries = (charter?.boundaries ?? []).slice(0, 2).map((t) => truncateBullet(t));
      const can = tools.length ? tools.join("; ") : "n/a";
      const cannot = boundaries.length ? boundaries.join("; ") : "n/a";
      return `- ${id} (${role}): can: ${can} | cannot: ${cannot}`;
    })
    .join("\n");
}

/** Frames the planning ask: topic, seated participants, their capability summary, who
 * spoke last, first-round framing, and (v1: always empty) a transcript tail. */
export function buildPlannerPrompt(
  topic: string,
  rosterSummary: string,
  participants: string[],
  lastSpeakers: string[],
  firstRound: boolean,
  transcript: RoundReply[],
): string {
  const tail = transcript.length
    ? `\n\nTranscript so far:\n${transcript.map((r) => `${r.agent}: ${r.text}`).join("\n")}`
    : "";
  return (
    `Topic: "${topic}"\n\n` +
    `Seated participants:\n${participants.map((p) => `- ${p}`).join("\n")}\n\n` +
    `Roster capability summary:\n${rosterSummary || "(no roster detail available)"}\n\n` +
    `Last round's speakers: ${lastSpeakers.length ? lastSpeakers.join(", ") : "(none yet)"}\n` +
    `This is ${
      firstRound
        ? "the FIRST round - every seated participant speaks regardless of your speakers list; use summons for opening capability needs"
        : "a follow-up round"
    }.` +
    tail
  );
}

/**
 * Un-corrupt raw newlines the warm-session TUI scrape (lib/bridge.ts parseTranscript)
 * bakes into a reply. Claude Code's TUI hard-wraps long rendered text at a fixed
 * content width - a real line break written into the pane, not terminal soft-wrap (tmux
 * capture-pane -J only rejoins the latter). parseTranscript reconstitutes each wrapped
 * pane line as a literal "\n"-joined continuation of one logical assistant turn, so any
 * JSON field that exceeds the wrap width (routine for "agenda"/"reason" prose) comes
 * back with raw, unescaped newlines landing INSIDE string literals - occasionally even
 * splitting a key apart mid-token (observed live: `{"\ngod":"asclepius"`). JSON.parse
 * rejects a raw control character inside a string literal, so this was silently
 * throwing on nearly every real plan reply and driving planRound to the heuristic
 * fallback on every round. Fix: walk the text tracking string-literal/escape state and
 * replace only the newlines that fall INSIDE a string with a single space (structural
 * newlines between tokens, outside any string, are already legal JSON whitespace and
 * left untouched). This reconstructs the intended word-spacing for the common case (a
 * wrap that landed between words) and, on the rarer mid-token split, still yields valid
 * JSON with one cosmetically-mangled key/value that validatePlan's existing
 * unknown-field handling drops - far better than losing the whole plan.
 */
function sanitizeStringLiteralNewlines(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        inString = false;
        out += ch;
      } else if (ch === "\n" || ch === "\r") {
        out += " ";
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

/**
 * Extract the plan JSON from the raw reply. Prefers the fenced ```json block the
 * planner prompt asks for; falls back to the first {..last } span for a reply that
 * dropped the fence but still emitted a bare object. Sanitizes TUI-scrape-induced raw
 * newlines inside string literals (see sanitizeStringLiteralNewlines) before parsing.
 * Never throws - any parse failure (missing JSON, malformed JSON) returns null so the
 * caller falls back to the heuristic plan rather than crash the round.
 */
export function parsePlanJson(raw: string): unknown | null {
  try {
    const fenced = raw.match(/```json\s*([\s\S]*?)```/i);
    let jsonText: string;
    if (fenced) {
      jsonText = fenced[1].trim();
    } else {
      const start = raw.indexOf("{");
      const end = raw.lastIndexOf("}");
      if (start === -1 || end === -1 || end < start) return null;
      jsonText = raw.slice(start, end + 1);
    }
    return JSON.parse(sanitizeStringLiteralNewlines(jsonText));
  } catch {
    return null;
  }
}

/**
 * Validate + sanitize a parsed plan into a trustworthy FacilitatorPlan, or null when
 * the plan can't be trusted (caller falls back to the heuristic). Unknown agents and
 * atlas are dropped from both speakers and summons; speakers are clamped to the
 * order-preserving intersection with the seated participants; an agent already seated is
 * never also summoned; summons are capped at PLAN_SUMMONS_CAP and mode only coerces to
 * "perform" on the literal string (else "speak"); a blank agenda falls back to the
 * topic verbatim. On the first round, speakers are FORCED to every seated participant
 * (preserving the "everyone speaks round 1" contract) while the LLM's round-1 speaker
 * guess is discarded in favor of its summons. On a non-first round, an empty speaker
 * list after validation returns null (nothing trustworthy to run).
 */
export function validatePlan(
  parsed: unknown,
  opts: { participants: string[]; firstRound: boolean; topic: string },
): FacilitatorPlan | null {
  const { participants, firstRound, topic } = opts;
  if (!parsed || typeof parsed !== "object") return null;
  const p = parsed as Record<string, unknown>;

  const knownAgents = new Set(AGENT_NAMES.map((g) => g.toLowerCase()));
  const participantSet = new Set(participants.map((g) => g.toLowerCase()));

  const rawSpeakers = Array.isArray(p.speakers) ? p.speakers : [];
  const speakerSet = new Set(
    rawSpeakers
      .filter((g): g is string => typeof g === "string")
      .map((g) => g.toLowerCase())
      .filter((g) => knownAgents.has(g) && g !== "atlas"),
  );
  let speakers = participants.filter((g) => speakerSet.has(g.toLowerCase()));

  const rawSummons = Array.isArray(p.summons) ? p.summons : [];
  const summons: PlannedSummon[] = [];
  for (const s of rawSummons) {
    if (summons.length >= PLAN_SUMMONS_CAP) break;
    if (!s || typeof s !== "object") continue;
    const sObj = s as Record<string, unknown>;
    const agent = typeof sObj.agent === "string" ? sObj.agent.toLowerCase() : "";
    if (!agent || !knownAgents.has(agent) || agent === "atlas") continue;
    if (participantSet.has(agent)) continue; // never summon an already-seated participant
    const mode: "speak" | "perform" = sObj.mode === "perform" ? "perform" : "speak";
    const reason = typeof sObj.reason === "string" ? sObj.reason : "";
    summons.push({ agent, mode, reason });
  }

  const agenda = typeof p.agenda === "string" && p.agenda.trim() ? p.agenda.trim() : topic;

  if (firstRound) {
    speakers = [...participants];
  } else if (speakers.length === 0) {
    return null;
  }

  return { agenda, speakers, summons };
}

/**
 * The LLM planning call: drives the warm `roundtable` session (same mechanism as
 * runFacilitatorSynthesis, NOT the headless free-floor engine) with PLANNER_SYSTEM +
 * buildPlannerPrompt, then parses + validates the reply. Exported for unit testing;
 * planRound (below) wraps this with the full never-throws fallback chain. Propagates
 * a session/timeout failure to the caller by design - planRound is the one that
 * decides what to do about it.
 */
export async function planRoundLLM(opts: {
  topic: string;
  participants: string[];
  agents: Agent[];
  lastSpeakers: string[];
  firstRound: boolean;
  transcript: RoundReply[];
  timeoutMs?: number;
}): Promise<FacilitatorPlan | null> {
  const { topic, participants, agents, lastSpeakers, firstRound, transcript } = opts;
  const rosterSummary = summarizeRosterForPlanner(participants, agents);
  const prompt = buildPlannerPrompt(topic, rosterSummary, participants, lastSpeakers, firstRound, transcript);
  const session = await ensureRoundtableSession();
  const raw = await sendAndAwaitReply(session, `${PLANNER_SYSTEM}\n\n${prompt}`, {
    timeoutMs: opts.timeoutMs ?? DEFAULT_PLANNER_TIMEOUT_MS,
  });
  const parsed = parsePlanJson(raw);
  if (!parsed) return null;
  return validatePlan(parsed, { participants, firstRound, topic });
}

/**
 * The async planning orchestrator runRound awaits (Phase 2.5b). Tries the LLM plan
 * first, on EVERY round including the first (opening summons matter most then), but
 * NEVER throws and NEVER opens a metered Claude call it doesn't need to: a capped
 * runtime, a parked/deferred atlas route, or an already-aborted signal all fall back
 * to planRoundHeuristic before touching the session. Any planRoundLLM failure (thrown
 * error, unparseable reply, failed validation) falls back the same way. Order matters:
 * the cheap capped check runs before resolveTurnTier so a capped round never pays for
 * the routing lookup either.
 */
export async function planRound(opts: {
  topic: string;
  participants: string[];
  agents: Agent[];
  lastSpeakers: string[];
  firstRound: boolean;
  transcript?: RoundReply[];
  runtime?: Runtime;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<FacilitatorPlan> {
  const { topic, participants, agents, lastSpeakers, firstRound, signal, timeoutMs } = opts;
  const runtime = opts.runtime ?? readRuntime();
  const transcript = opts.transcript ?? [];
  const fallback = () => planRoundHeuristic({ topic, participants, agents, lastSpeakers, firstRound });

  try {
    if (isClaudeCapped(runtime)) return fallback();
    if (!resolveTurnTier("atlas", { runtime }).useClaude) return fallback();
    if (signal?.aborted) return fallback();

    const plan = await planRoundLLM({ topic, participants, agents, lastSpeakers, firstRound, transcript, timeoutMs });
    return plan ?? fallback();
  } catch {
    return fallback();
  }
}

function buildSynthPrompt(topic: string, replies: RoundReply[]): string {
  const transcript = replies
    .map((r) => `${r.agent.charAt(0).toUpperCase()}${r.agent.slice(1)}: ${r.text}`)
    .join("\n");
  return (
    `Topic: "${topic}"\n\n` +
    `Round transcript:\n${transcript}\n\n` +
    "Synthesize the table's conclusion in 2 to 4 sentences. State who owns what ONLY " +
    "if a specialist stated it; do not invent ownership or task ids."
  );
}

/** Default synthesis timeout (G1, Phobos pre-mortem gate): bounds the warm-session
 * reply wait. ensureRoundtableSession already absorbs the cold spawn + paint, so a warm
 * reply returns in seconds and 120000ms is a safe upper bound that covers a cold-but-
 * painted first reply while still failing fast well below a stuck-session hang. */
const DEFAULT_SYNTHESIS_TIMEOUT_MS = 120_000;

/** Default per-agent turn timeout. A cold fenced-agent spawn (--agent + --settings +
 * --mcp-config) paints slower than the plain roundtable session, so this matches the
 * generous synthesis bound rather than a tight warm-only one. Turns run in PARALLEL, so
 * the round wall-clock is the slowest single turn, not the sum - 120s is affordable. */
const DEFAULT_AGENT_TURN_TIMEOUT_MS = 120_000;

/** Honest notice shown when the synthesis text comes back empty/whitespace (G2). A blank
 * conclusion presented as "the table concluded: [nothing]" erodes exactly the trust this
 * feature protects. */
const SYNTHESIS_UNAVAILABLE_TEXT = "(synthesis unavailable)";

/**
 * The closing synthesis. Uncapped -> the warm `roundtable` claude session
 * (ensureRoundtableSession + sendAndAwaitReply). Capped -> the free floor engine
 * (roundtable_engine.py) run as agent=atlas, honoring inject_board.
 */
export async function runFacilitatorSynthesis(opts: {
  topic: string;
  replies: RoundReply[];
  useClaude: boolean;
  projectContext: string;
  injectBoard: boolean;
  timeoutMs?: number;
}): Promise<{ text: string; modelPath: string }> {
  const prompt = buildSynthPrompt(opts.topic, opts.replies);

  if (opts.useClaude) {
    // Warm path (Phase 1b): route the synthesis through the dedicated, already-running
    // `roundtable` claude session instead of a ~70s cold `claude -p`. ensureRoundtableSession
    // spawns/adopts + waits-for-ready; sendAndAwaitReply delivers the prompt and returns the
    // new assistant turn, throwing on timeout/failure. We PREPEND FACILITATOR_SYSTEM to the
    // prompt because a warm TUI has no separate system-prompt channel (callClaudeHeadless
    // used to merge them internally). A throw here propagates so the route renders its honest
    // "(Atlas synthesis failed: ...)" notice - we never fabricate a conclusion.
    const session = await ensureRoundtableSession();
    const text = await sendAndAwaitReply(session, `${FACILITATOR_SYSTEM}\n\n${prompt}`, {
      timeoutMs: opts.timeoutMs ?? DEFAULT_SYNTHESIS_TIMEOUT_MS,
    });
    return {
      text: text.trim() || SYNTHESIS_UNAVAILABLE_TEXT,
      modelPath: "claude-warm (roundtable)",
    };
  }

  const payload = JSON.stringify({
    agent: "atlas",
    messages: [{ role: "user", content: prompt }],
    projectContext: opts.projectContext,
    inject_board: opts.injectBoard,
  });
  const stdout = await runWithStdin(PYTHON, [ROUNDTABLE_SCRIPT], payload, 60_000);
  return {
    text: stdout.trim() || SYNTHESIS_UNAVAILABLE_TEXT,
    modelPath: "openrouter-free (roundtable_engine)",
  };
}

/**
 * The in-character opinion prompt for an uncapped agent's warm session. The session is
 * ALREADY the agent (spawned via `--agent <agent>`), so this only frames the ask and carries
 * the topic + the passed context. A real agent looks up whatever board/task detail it needs
 * via its own tools; board-injection into this prompt is a noted follow-up (the same gap
 * the uncapped synthesis has), not a Phase 1c requirement.
 */
export function buildOpinionPrompt(topic: string, contextText: string): string {
  const ctx = contextText.trim() ? `\n\nContext:\n${contextText.trim()}` : "";
  return (
    "You are at a Round Table with the rest of the pantheon. Give your concise, " +
    "in-character take on the topic below, speaking only to your specialty. Keep it to " +
    "2 to 4 sentences. If you need specifics (board state, tasks, code), look them up " +
    `with your own tools before answering.\n\nTopic: "${topic}"${ctx}` +
    "\n\nIf answering well needs a specific fact you cannot verify right now (exact file " +
    "contents, live board/analytics data, current web facts), do NOT state it as fact - " +
    "instead summon the right specialist to fetch it with ::invite{agent=<name> " +
    "mode=perform reason=<what to find>}."
  );
}

/**
 * Run ONE speaker's turn and return its RAW answer text (the route applies autoPresentTurn
 * for the whiteboard). Uncapped (tier.useClaude): ensureSession warms/spawns the agent's
 * fenced `agent-<id>` session, a cold-safe waitForReady absorbs the first-round paint (the
 * fenced spawn is slower than the plain roundtable session, and ensureSession does not
 * wait-for-ready), then sendAndAwaitReply delivers the opinion prompt and returns the new
 * turn - throwing on timeout/failure so the caller renders an honest failure notice.
 * Capped: the current free floor engine path, run AS the agent with inject_board honored,
 * unchanged in shape. No prior-reply threading on either path: parallel turns are
 * independent by design.
 */
export async function runAgentTurn(opts: {
  agentId: string;
  topic: string;
  contextText: string;
  injectBoard: boolean;
  tier: TurnTier;
  timeoutMs?: number;
}): Promise<{ text: string; modelPath: string }> {
  const { agentId, topic, contextText, injectBoard, tier } = opts;

  if (tier.useClaude) {
    const session = await ensureSession(agentId);
    // Cold-safe readiness: warm sessions pass the first poll cheaply; a cold fenced spawn
    // needs the longer window before sendAndAwaitReply's internal 15s wait would give up.
    // A1: short-circuit on a not-ready session with a specific error instead of falling
    // through into sendAndAwaitReply's own (tighter, less diagnostic) guard.
    if (!(await waitForReady(session, 30_000))) {
      throw new Error(`runAgentTurn: agent session ${session} not ready`);
    }
    const text = await sendAndAwaitReply(session, buildOpinionPrompt(topic, contextText), {
      timeoutMs: opts.timeoutMs ?? DEFAULT_AGENT_TURN_TIMEOUT_MS,
    });
    return { text: text.trim(), modelPath: tier.modelPath };
  }

  const payload = JSON.stringify({
    agent: agentId,
    messages: [{ role: "user", content: topic }],
    projectContext: contextText,
    inject_board: injectBoard,
  });
  const stdout = await runWithStdin(PYTHON, [ROUNDTABLE_SCRIPT], payload, 60_000);
  return { text: stdout.trim(), modelPath: tier.modelPath };
}
