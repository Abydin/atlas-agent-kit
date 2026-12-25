import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { paths } from "@/lib/paths";

// The durable Report store - a SEPARATE store from the dispatch ledger
// (t-134 Phase A, docs/agent-lifecycle-report-design.md §1-2).
//
// The ledger (lib/ledger.ts) is a tiny, machine-read CONTROL signal. A Report
// is a human-read CONTENT artifact: attributed, potentially large, occasionally
// superseded. `data/reports.jsonl`, one JSON object per line, appended by a
// agent as its (eventual) final action alongside the ledger close, and read here
// for the Reports page. Same line-atomic-append idiom as lib/ledger.ts, for
// the same reason: concurrent writers must never race a read-modify-write.

export const REPORTS_PATH = paths.reports;

export type ReportCategory =
  | "design"
  | "review"
  | "research"
  | "build"
  | "postmortem"
  | "finding"
  | "system";

export type ReportKind = "markdown" | "log" | "json" | "text";

export type ReportStatus = "done" | "failed" | "blocked" | "system";

/** Inline `body` only under this cap; anything larger MUST use `bodyPath` (design §2). */
export const REPORT_BODY_CAP_BYTES = 4096;

const CATEGORIES = new Set<ReportCategory>([
  "design",
  "review",
  "research",
  "build",
  "postmortem",
  "finding",
  "system",
]);
const KINDS = new Set<ReportKind>(["markdown", "log", "json", "text"]);
const STATUSES = new Set<ReportStatus>(["done", "failed", "blocked", "system"]);

export interface Report {
  id: string;
  taskId: string | null;
  dispatchId: string | null;
  agent: string;
  title: string;
  category: ReportCategory;
  kind: ReportKind;
  project?: string;
  status: ReportStatus;
  date: string;
  excerpt: string;
  /** The goal this agent was dispatched against (t-295 goal-linked reports -
   * Atlas always gives an agent a goal on dispatch; the report is written
   * AGAINST it). Optional only for the pre-existing system seeds, which have
   * no dispatch goal; every agent-written report should carry one - enforced
   * at the write side by `scripts/ledger_append.py` (requires --goal
   * whenever --title is given). Accumulated goal+outcome pairs are also each
   * agent's track record, used to judge performance and decide upgrades. */
  goal?: string;
  points?: string[];
  body?: string;
  bodyPath?: string;
  parentReportId?: string;
}

/** A stable-ish report id: time-ordered + a short random suffix, mirrors newDispatchId(). */
export function newReportId(): string {
  return `r-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Validate a Report against the schema's required fields and the body-size
 * rule. Returns null when valid, or a short reason string when not. Does not
 * throw - callers decide whether a bad record is a silent skip (read path)
 * or a rejected write (append path).
 */
function invalidReason(rec: unknown): string | null {
  if (typeof rec !== "object" || rec === null) return "not an object";
  const r = rec as Partial<Report>;
  if (typeof r.id !== "string" || !r.id) return "missing id";
  if (typeof r.agent !== "string" || !r.agent) return "missing agent";
  if (typeof r.title !== "string" || !r.title) return "missing title";
  if (typeof r.category !== "string" || !CATEGORIES.has(r.category as ReportCategory)) {
    return `invalid category "${String(r.category)}"`;
  }
  if (typeof r.kind !== "string" || !KINDS.has(r.kind as ReportKind)) {
    return `invalid kind "${String(r.kind)}"`;
  }
  if (typeof r.status !== "string" || !STATUSES.has(r.status as ReportStatus)) {
    return `invalid status "${String(r.status)}"`;
  }
  if (typeof r.date !== "string" || !r.date) return "missing date";
  if (typeof r.excerpt !== "string") return "missing excerpt";
  if (r.body !== undefined && r.bodyPath !== undefined) {
    return "body and bodyPath are mutually exclusive";
  }
  if (r.body !== undefined) {
    if (typeof r.body !== "string") return "body must be a string";
    if (Buffer.byteLength(r.body, "utf-8") >= REPORT_BODY_CAP_BYTES) {
      return `inline body exceeds ${REPORT_BODY_CAP_BYTES} byte cap; use bodyPath instead`;
    }
  }
  return null;
}

/**
 * Append one Report record. Best-effort and NON-throwing, like appendLedger:
 * a failure to record a report must never break the dispatch that triggered
 * it. Rejects (returns false) a record that fails schema/size validation
 * rather than writing a line the reader will have to skip. Returns true on
 * success.
 */
export function appendReport(rec: Report): boolean {
  if (invalidReason(rec)) return false;
  try {
    mkdirSync(path.dirname(REPORTS_PATH), { recursive: true });
    appendFileSync(REPORTS_PATH, JSON.stringify(rec) + "\n", "utf-8");
    return true;
  } catch {
    return false;
  }
}

/**
 * Read every valid Report line from the store, oldest-first (file order).
 * Tolerates a missing file (empty result) and skips malformed/invalid lines
 * rather than throwing.
 */
export function readReports(): Report[] {
  let raw: string;
  try {
    raw = readFileSync(REPORTS_PATH, "utf-8");
  } catch {
    return [];
  }
  const reports: Report[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (invalidReason(rec) === null) reports.push(rec as Report);
    } catch {
      // malformed JSON line - skip, never abort the scan
    }
  }
  return reports;
}

/**
 * Collapse a Report list down to the single latest record per `taskId`
 * (a task can accumulate several reports over resumes/re-dispatches - see
 * design §5 `parentReportId` chaining). Records with no `taskId` (system
 * seeds, or reports not tied to a board card) all pass through untouched.
 */
export function latestPerTask(reports: Report[]): Report[] {
  const untasked: Report[] = [];
  const byTask = new Map<string, Report>();
  for (const r of reports) {
    if (!r.taskId) {
      untasked.push(r);
      continue;
    }
    const existing = byTask.get(r.taskId);
    if (!existing || Date.parse(r.date) >= Date.parse(existing.date)) {
      byTask.set(r.taskId, r);
    }
  }
  return [...untasked, ...byTask.values()];
}
