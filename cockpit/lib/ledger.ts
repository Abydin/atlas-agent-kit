import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ATLAS_HOME } from "@/lib/paths";

// The dispatch ledger - the single append-only source of "this work happened".
// Phase 1 of the closed-loop lifecycle (docs/closed-loop-lifecycle-design.md §3).
//
// Two record kinds share one schema, distinguished by `status`:
//   OPEN  ({status:"open"})  - written server-side here when a tmux dispatch
//                              carries a taskId (path b chokepoint, §4).
//   CLOSE ({status:done|failed|blocked}) - written by an agent as its final action
//                              (scripts/ledger_append.py) or by Atlas on a path-a
//                              subagent return.
//
// One reconciler (scripts/reconcile_loops.py) is the ONLY reader that mutates the
// board, and it writes THROUGH the cockpit PATCH endpoint - agents/this route only
// ever EMIT a claim. That is the single-writer invariant. Appends are line-atomic
// (appendFileSync, one line) so the route and an agent writing concurrently never
// corrupt a record.

export const LEDGER_PATH = path.join(ATLAS_HOME, "logs", "dispatch_ledger.jsonl");

export type LedgerStatus = "open" | "done" | "failed" | "blocked";

export interface LedgerRecord {
  dispatchId: string;
  taskId: string;
  agent: string;
  path: "tmux" | "agent";
  session: string;
  status: LedgerStatus;
  ts: string;
  summary: string;
  expectBy?: string;
}

/** A stable-ish dispatch id: time-ordered + a short random suffix. */
export function newDispatchId(): string {
  return `d-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Append one ledger record. Best-effort and NON-throwing: a failure to record a
 * dispatch must never break the dispatch itself (the stale-detector still
 * backstops a missing record). Returns true on success.
 */
export function appendLedger(rec: LedgerRecord): boolean {
  try {
    mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
    appendFileSync(LEDGER_PATH, JSON.stringify(rec) + "\n", "utf-8");
    return true;
  } catch {
    return false;
  }
}
