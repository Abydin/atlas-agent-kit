import { readFileSync } from "node:fs";
import { paths } from "@/lib/paths";
import type { LedgerRecord } from "@/lib/ledger";

// Read-only view over the dispatch ledger (logs/dispatch_ledger.jsonl) for the
// Reports "Dispatch history" tab. Deliberately separate from lib/ledger.ts
// (the single writer) and lib/reaper.ts (the reaper's own tolerant reader) -
// this one shapes records for display and reports how many lines it had to
// skip, rather than silently dropping malformed lines.

export interface DispatchEntry {
  dispatchId: string;
  taskId: string;
  agent: string;
  status: string;
  summary: string;
  ts: string;
}

export interface DispatchHistoryResult {
  entries: DispatchEntry[];
  totalLines: number;
  malformedCount: number;
  truncated: boolean;
}

const DEFAULT_LIMIT = 200;

/** A parsed JSON line counts only if it has the minimum fields a ledger record needs. */
function isUsableRecord(rec: unknown): rec is Partial<LedgerRecord> {
  return (
    typeof rec === "object" &&
    rec !== null &&
    typeof (rec as Partial<LedgerRecord>).dispatchId === "string" &&
    typeof (rec as Partial<LedgerRecord>).agent === "string"
  );
}

/**
 * Read the dispatch ledger newest-first, capped at `limit`. Tolerates a
 * malformed/torn line by skipping it and counting it - never throws, never
 * aborts the scan on one bad line.
 */
export function readDispatchHistory(limit: number = DEFAULT_LIMIT): DispatchHistoryResult {
  let raw: string;
  try {
    raw = readFileSync(paths.dispatchLedger, "utf-8");
  } catch {
    return { entries: [], totalLines: 0, malformedCount: 0, truncated: false };
  }

  const lines = raw.split("\n").filter((l) => l.trim().length > 0);
  const entries: DispatchEntry[] = [];
  let malformedCount = 0;

  for (const line of lines) {
    try {
      const rec = JSON.parse(line);
      if (!isUsableRecord(rec)) {
        malformedCount++;
        continue;
      }
      entries.push({
        dispatchId: rec.dispatchId!,
        taskId: rec.taskId ?? "",
        agent: rec.agent!,
        status: rec.status ?? "open",
        summary: rec.summary ?? "",
        ts: rec.ts ?? "",
      });
    } catch {
      malformedCount++;
    }
  }

  // newest first - ts is ISO-8601, so string comparison sorts correctly
  entries.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));

  const truncated = entries.length > limit;
  return {
    entries: truncated ? entries.slice(0, limit) : entries,
    totalLines: lines.length,
    malformedCount,
    truncated,
  };
}
