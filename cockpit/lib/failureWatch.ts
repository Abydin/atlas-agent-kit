import { readDispatchHistory, type DispatchEntry } from "@/lib/dispatchHistory";
import { alertOwner } from "@/lib/alerts";

/**
 * failureWatch - autonomy-matrix criterion #4 (a task fails >=3x, or a stuck
 * loop). Detects it straight from the existing dispatch ledger (the single
 * source of "this dispatch happened" - cockpit/lib/dispatchHistory.ts already
 * reads it for the Reports tab) rather than inventing a second tracking store.
 *
 * A task is "stuck" when it has accumulated >= STUCK_THRESHOLD failed/blocked
 * dispatch records. Re-running this after the count has NOT grown must not
 * re-alert (alertOwner's own dedupe window covers the common case, but we
 * also key the dedupe on the exact failure count so a genuinely NEW failure
 * past the threshold - 4th, 5th... - still gets through instead of being
 * silently swallowed by the 30-min window).
 */

export const STUCK_THRESHOLD = 3;
const FAIL_STATUSES = new Set(["failed", "blocked"]);

export interface StuckTask {
  taskId: string;
  agent: string;
  failCount: number;
  lastSummary: string;
  lastTs: string;
}

/** Pure - groups ledger entries by taskId, returns the ones at/over the stuck threshold. */
export function detectStuckTasks(entries: DispatchEntry[]): StuckTask[] {
  const byTask = new Map<string, DispatchEntry[]>();
  for (const e of entries) {
    if (!e.taskId || !FAIL_STATUSES.has(e.status)) continue;
    const list = byTask.get(e.taskId) ?? [];
    list.push(e);
    byTask.set(e.taskId, list);
  }
  const out: StuckTask[] = [];
  for (const [taskId, list] of byTask) {
    if (list.length < STUCK_THRESHOLD) continue;
    // newest first (entries are already newest-first out of readDispatchHistory,
    // but sort defensively so this function is correct for any input order)
    const sorted = [...list].sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
    const latest = sorted[0];
    out.push({
      taskId,
      agent: latest.agent,
      failCount: list.length,
      lastSummary: latest.summary,
      lastTs: latest.ts,
    });
  }
  return out;
}

/**
 * Reads the real ledger, detects stuck tasks, and fires one alertOwner per
 * stuck task (deduped by taskId+failCount so a repeat check with an unchanged
 * count never re-pushes, but a task that fails AGAIN past the threshold does).
 * Non-throwing. Returns the stuck tasks found (whether or not delivery/dedupe
 * suppressed the push) so a caller (API route, cron) can report on it.
 */
export function runStuckTaskCheck(limit = 500): StuckTask[] {
  let entries: DispatchEntry[] = [];
  try {
    entries = readDispatchHistory(limit).entries;
  } catch {
    return [];
  }
  const stuck = detectStuckTasks(entries);
  for (const t of stuck) {
    alertOwner(
      "stuck-loop",
      "warn",
      `task ${t.taskId} has ${t.failCount} failed/blocked dispatches - last: ${t.lastSummary}`,
      { taskId: t.taskId, agent: t.agent, dedupeKey: `stuck-loop:${t.taskId}:${t.failCount}` },
    );
  }
  return stuck;
}
