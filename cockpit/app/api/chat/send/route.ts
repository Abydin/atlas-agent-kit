import {
  sendToSession, sendToSessionVerified, sessionAlive, sessionNameFor, ensureSession, waitForReady,
  spawnHeadlessDispatch, clearSession,
} from "@/lib/bridge";
import { DeferredAgentError, ParkedAgentError, resolveAgentRoute } from "@/lib/modelRouting";
import { appendLedger, newDispatchId } from "@/lib/ledger";
import { park } from "@/lib/parkedDispatch";
import { AGENT_NAMES } from "@/lib/agents";
import { flipTaskInProgress } from "@/lib/taskStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  let message = "";
  let agent: string | null = null;
  let taskId: string | null = null;
  let origin: unknown = null;
  try {
    ({ message, agent, taskId = null, origin = null } = await req.json());
  } catch {
    return Response.json({ ok: false, error: "bad-request" }, { status: 400 });
  }
  // t-254 (S3): origin is a PROVENANCE marker only - bin/agent-dispatch stamps
  // origin:"fallback" so fallback-initiated dispatches are traceable in the
  // ledger. Only the literal "fallback" is recognized (anything else from an
  // arbitrary caller is dropped, never echoed); it grants NOTHING - routing
  // and the receiving agent's fenced settings are resolved exactly as without it.
  const originTag = origin === "fallback" ? " origin=fallback" : "";
  if (typeof message !== "string" || !message.trim()) {
    return Response.json({ ok: false, error: "empty" }, { status: 400 });
  }

  const agentId = (agent || "atlas").toLowerCase();
  // B1 defense-in-depth: reject unknown agent names before they reach ensureSession or
  // spawnHeadlessDispatch. resolveAgentSettingsPath (bridge.ts) is the primary chokepoint;
  // this gives the tmux path parity with the task-dispatch path's agent-name gate.
  if (!(AGENT_NAMES as ReadonlyArray<string>).includes(agentId)) {
    return Response.json({ ok: false, error: "unknown-agent" }, { status: 400 });
  }

  // ── /clear: deterministic session restart, NEVER keystrokes (t-291b) ─────────
  // Sending "/clear" into the live TUI is racy (busy pane queues it, interrupt
  // timing is non-deterministic, scrollback survives - see clearSession docblock).
  // Route it to a kill + fresh respawn instead: by the time this returns 200 the
  // session is a genuinely-empty ready TUI and the transcript reads cleared:true.
  if (message.trim() === "/clear") {
    const result = await clearSession(agentId);
    if (!result.ok) {
      return Response.json({ ok: false, error: result.error ?? "clear-failed" }, { status: 503 });
    }
    return Response.json({ ok: true, cleared: true });
  }

  // ── task-dispatch path: resolveAgentRoute is the SOLE routing authority ────────
  // (Atlas ruling, t-1782999949297). Check BEFORE tmux setup so we never spin up
  // a claude TUI we won't use. Only for task dispatches (taskId present) -
  // interactive chat always stays tmux and gets routed inside ensureSession.
  //   - provider "claude"            -> fall through to the tmux path, unchanged.
  //   - provider "local"/"openrouter" -> dispatch headlessly per the table (below).
  //   - provider "defer" (throws)     -> 409, nothing spawned.
  // The OPEN ledger record is written here; runHeadlessDispatch writes the CLOSE.
  if (typeof taskId === "string" && /^t-/.test(taskId.trim())) {
    const tid = taskId.trim();
    let route;
    try {
      route = resolveAgentRoute(agentId);
    } catch (err) {
      // Short-reset PARK (t-1783075223971): capped + short reset + enabled. Park the
      // work and return immediately - the resume poller replays it on full-trust Claude
      // at reset. NO OPEN ledger record here (design §3): the OPEN is written on the
      // REPLAYED dispatch, so a park never dangles an OPEN forever.
      if (err instanceof ParkedAgentError) {
        park({ target: "agent", agent: agentId, taskId: tid, question: message, resumeAfter: err.until });
        return Response.json({
          ok: true,
          path: "parked",
          until: err.until,
          message: `paused until ${err.until}, auto-resuming on Claude`,
        });
      }
      if (err instanceof DeferredAgentError) {
        return Response.json({ ok: false, error: "deferred", message: err.message }, { status: 409 });
      }
      throw err;
    }
    // Athena S3 must-fix: a fallback-originated dispatch that resolves to
    // "claude" means the cap has lifted (or agent-dispatch's own capped check
    // is stale/divergent - TOCTOU between the two independent cap reads).
    // Refuse atomically HERE, at the sole routing authority, instead of
    // falling through to the full-trust tmux path with an attacker-authored
    // fallback message. This closes the gap regardless of what agent-dispatch
    // itself believes about cap state.
    if (originTag && route.provider === "claude") {
      return Response.json({
        ok: false,
        error: "fallback-dispatch-not-capped",
        message: "origin:\"fallback\" resolved to the full-trust route (not capped) - refusing",
      }, { status: 409 });
    }
    if (route.provider === "local" || route.provider === "openrouter") {
      const dispatchId = newDispatchId();
      appendLedger({
        dispatchId,
        taskId: tid,
        agent: agentId,
        path: "agent",
        session: "headless",
        status: "open",
        ts: new Date().toISOString(),
        summary: `capped dispatch via ${route.provider} (${route.model ?? "default"})${originTag}`,
      });
      // t-153 / g-082: board-accuracy - flip todo/backlog -> in-progress right
      // where the OPEN ledger record lands. Best-effort, never blocks dispatch.
      flipTaskInProgress(tid);
      spawnHeadlessDispatch({ agent: agentId, taskId: tid, dispatchId, question: message, route });
      return Response.json({ ok: true, taskId: tid, dispatchId, path: "agent" });
    }
    // route.provider === "claude" - falls through to the tmux path below, unchanged.
  }

  // ── tmux path (route resolves to "claude", or no taskId - interactive chat) ──
  // an agent talks for itself - spin its session up on first message, no Atlas relay.
  const session = sessionNameFor(agent);
  const wasAlive = await sessionAlive(session);
  try {
    await ensureSession(agent);
  } catch (err) {
    // Interactive agent chat (no taskId): resolveAgentRoute inside ensureSession can also
    // hit the short-reset PARK. Park it (target "agent", taskId null) so the poller
    // replays this exact message once Claude returns, and tell the client it's paused.
    if (err instanceof ParkedAgentError) {
      park({ target: "agent", agent: agentId, taskId: null, question: message, resumeAfter: err.until });
      return Response.json({
        ok: true,
        path: "parked",
        until: err.until,
        message: `paused until ${err.until}, auto-resuming on Claude`,
      });
    }
    if (err instanceof DeferredAgentError) {
      return Response.json({ ok: false, error: "deferred", message: err.message }, { status: 409 });
    }
    throw err;
  }
  if (!(await sessionAlive(session))) {
    return Response.json({ ok: false, error: "session-offline" }, { status: 409 });
  }
  // A freshly cold-spawned TUI is still painting its welcome screen for ~1.5s and
  // cannot accept keystrokes yet. Sending on a fixed timer dropped the message
  // silently and the UI span forever (t-128). Gate the cold path on a real ready
  // poll and surface a timeout instead of an eternal spinner. A warm, idle session
  // passes waitForReady on the first poll, so the happy path is unaffected.
  if (!wasAlive) {
    // t-257: 30s, not the 15s default - a cold Atlas spawn (full CLAUDE.md persona)
    // takes ~15-25s to paint its prompt, and the first-ever ask-bar message was
    // bouncing off this gate with a 503. Warm sessions still pass on the first poll.
    const ready = await waitForReady(session, 30_000);
    if (!ready) {
      return Response.json({ ok: false, error: "agent-not-ready" }, { status: 503 });
    }
  }
  // Closed-loop linkage (path b chokepoint, design §4). When the dispatch carries
  // a taskId we (i) stamp it into the message so the agent knows which task it must
  // close as its final action, and (ii) write an OPEN ledger record server-side so
  // an un-returned dispatch is observable even if the agent never replies. taskId is
  // optional - a plain human chat (no task) sends nothing extra and records nothing.
  let outbound = message;
  let dispatchId: string | null = null;
  if (typeof taskId === "string" && /^t-/.test(taskId.trim())) {
    const tid = taskId.trim();
    dispatchId = newDispatchId();
    outbound = `[task ${tid}] ${message}`;
    appendLedger({
      dispatchId,
      taskId: tid,
      agent: agentId,
      path: "tmux",
      session,
      status: "open",
      ts: new Date().toISOString(),
      summary: `dispatched via cockpit send${originTag}`,
    });
    // t-153 / g-082: same board-accuracy flip as the agent/headless chokepoint.
    flipTaskInProgress(tid);
  }

  // t-257: a cold-spawned TUI paints its prompt BEFORE it accepts input (~1s vs
  // ~4-5s), so waitForReady alone let the send-keys be eaten and the route still
  // returned 200 - message lost, no reply, nothing visible anywhere. On the cold
  // path use the verified send (echo-in-pane or busy, else resend) and surface a
  // real error instead of a false 200. Warm sessions keep the plain send.
  if (!wasAlive) {
    const delivered = await sendToSessionVerified(outbound, session);
    if (!delivered) {
      return Response.json({ ok: false, error: "delivery-failed" }, { status: 503 });
    }
  } else {
    await sendToSession(outbound, session);
  }
  return Response.json({ ok: true, taskId: taskId ?? null, dispatchId });
}
