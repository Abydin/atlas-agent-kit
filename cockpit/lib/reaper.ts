// Phase 2 session reaper - close-on-done policy (PURE, no tmux, no I/O).
// Design: docs/closed-loop-lifecycle-design.md §5 ("the footgun - read carefully").
//
// This module decides WHICH agent sessions are eligible to close. It never touches
// tmux. The dangerous half (TOCTOU re-check + kill) is single-sourced in
// bridge.closeSession so there is exactly one implementation of the safety check
// on the most dangerous operation in the system.
//
// Hard safety rules encoded here:
//   1. Close ONLY on a POSITIVE signal - a terminal ledger record AND the board
//      task is actually at the matching terminal column. "Looks idle" is never a
//      reason (idle stays alarm-only in reconcile_loops.py --digest, Phase 0).
//   2. Never close a session that has ANOTHER still-open dispatch.
//   3. Never close a PROTECTED session (atlas, agent-hermes) - a parked/live human
//      conversation sits at a `❯` prompt that is NOT a permission prompt, so
//      detectPrompt/isBusy will not catch it. The explicit set is the only guard.

import { sessionNameFor } from "./bridge";

export interface LedgerRec {
  dispatchId?: string;
  taskId?: string;
  agent?: string;
  path?: string;
  session?: string;
  status?: string;
  ts?: string;
  summary?: string;
}

export interface TaskLite {
  id: string;
  col: string;
}

export interface ReapCandidate {
  session: string;
  taskId: string;
  agent?: string;
  status: string; // ledger terminal status that triggered the close
  fromCol: string; // current board column (== the terminal target)
  summary: string;
  ts?: string;
}

export interface ReapSkip {
  session: string;
  taskId?: string;
  reason: string;
}

export interface ReapPlan {
  candidates: ReapCandidate[];
  skipped: ReapSkip[];
}

// Sessions the reaper must NEVER touch, regardless of any signal.
// agent-hermes currently holds the user's live pending Q&A (hard rule #4); atlas is
// the human's own session (§5). Override via env on the route if ever needed.
export const PROTECTED_SESSIONS = new Set<string>(["atlas", "agent-hermes"]);

const TERMINAL = new Set(["done", "failed", "blocked"]);
// A terminal status' positive-signal column on the board. There is no "failed"
// kanban column (Phase 1 seam, §12b) - failed/blocked land in `blocked`.
const STATUS_TO_COL: Record<string, string> = {
  done: "done",
  failed: "blocked",
  blocked: "blocked",
};

/** Resolve a ledger record's tmux session, falling back to the agent id. */
function recordSession(rec: LedgerRec): string {
  const s = (rec.session || "").trim();
  if (s) return s;
  return sessionNameFor(rec.agent || "");
}

/**
 * Compute which live agent sessions are eligible to close-on-done, and why the rest
 * were skipped. Pure: callers pass the ledger records, the board task map, the set
 * of currently-alive session names, and (optionally) an override protected set.
 *
 * Order of guards per candidate session is deliberate - protected and liveness are
 * checked before any positive-signal logic so a protected/dead session can never
 * leak through.
 */
export function computeReapPlan(
  records: LedgerRec[],
  tasksById: Record<string, TaskLite>,
  liveSessions: string[],
  protectedSessions: Iterable<string> = PROTECTED_SESSIONS,
): ReapPlan {
  const live = new Set(liveSessions);
  const protect = new Set(protectedSessions);

  // Per-session open-dispatch ledger: a taskId is "open" if it has a non-terminal
  // record and no terminal record. Used for rule #2 (no other open dispatch).
  const openBySession = new Map<string, Set<string>>();
  const terminalBySession = new Map<string, Set<string>>();
  for (const rec of records) {
    const session = recordSession(rec);
    const taskId = rec.taskId;
    if (!session || !taskId) continue;
    const status = String(rec.status || "").toLowerCase();
    if (TERMINAL.has(status)) {
      if (!terminalBySession.has(session)) terminalBySession.set(session, new Set());
      terminalBySession.get(session)!.add(taskId);
    } else {
      if (!openBySession.has(session)) openBySession.set(session, new Set());
      openBySession.get(session)!.add(taskId);
    }
  }
  const stillOpen = (session: string): Set<string> => {
    const opened = openBySession.get(session) ?? new Set<string>();
    const closed = terminalBySession.get(session) ?? new Set<string>();
    return new Set([...opened].filter((t) => !closed.has(t)));
  };

  const candidates: ReapCandidate[] = [];
  const skipped: ReapSkip[] = [];
  const decided = new Set<string>(); // one decision per session (dedup)

  for (const rec of records) {
    const status = String(rec.status || "").toLowerCase();
    if (!TERMINAL.has(status)) continue; // only terminal records can trigger a close
    // PATH-B GATE: reaping is inherently a tmux concern. An agent-path dispatch
    // runs as an ephemeral subagent that exits on its own - it owns NO tmux
    // session. Mapping it to agent-<id> would reap that agent's SEPARATE long-lived
    // cockpit chat (rule #4). Only an explicit path=="tmux" record is reapable; a
    // record with any other/missing path is conservatively never a candidate.
    if (String(rec.path || "").toLowerCase() !== "tmux") continue;
    const session = recordSession(rec);
    const taskId = rec.taskId;
    if (!session || !taskId) continue;
    if (decided.has(session)) continue; // already ruled on this session

    if (protect.has(session)) {
      decided.add(session);
      skipped.push({ session, taskId, reason: "protected (live human / atlas) - never reap" });
      continue;
    }
    if (!live.has(session)) {
      skipped.push({ session, taskId, reason: "session not alive - nothing to reap" });
      continue; // not decided: a later record for a now-alive session could still match
    }

    const task = tasksById[taskId];
    if (!task) {
      skipped.push({ session, taskId, reason: "no task on board for ledger record" });
      continue;
    }
    const target = STATUS_TO_COL[status];
    if (task.col !== target) {
      // POSITIVE-SIGNAL GATE: ledger claims terminal but the board is not flipped.
      // Do not reap - the reconciler has not (or will not) close the task.
      skipped.push({
        session,
        taskId,
        reason: `task ${taskId} not at terminal col (board=${task.col}, need=${target}) - no positive signal`,
      });
      continue;
    }
    const others = stillOpen(session);
    if (others.size > 0) {
      decided.add(session);
      skipped.push({
        session,
        taskId,
        reason: `session has other open dispatch (${[...others].join(", ")}) - leave alive`,
      });
      continue;
    }

    decided.add(session);
    candidates.push({
      session,
      taskId,
      agent: rec.agent,
      status,
      fromCol: task.col,
      summary: (rec.summary || "").trim(),
      ts: rec.ts,
    });
  }

  return { candidates, skipped };
}
