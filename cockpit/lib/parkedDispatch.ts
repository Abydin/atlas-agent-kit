import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";
import { paths } from "@/lib/paths";

/**
 * parkedDispatch - the durable, on-disk store for dispatches PARKED on a SHORT
 * Claude reset (t-1783075223971, design §3). A parked entry survives a cockpit /
 * process restart because it lives on disk (logs/parked_dispatches.json), NOT in an
 * in-memory setTimeout (which dies on restart - deliberately rejected). The resume
 * poller (scripts/resume_parked.py) re-dispatches each entry EXACTLY ONCE when its
 * reset passes, guarded by an atomic status CAS (claim) + archive-on-success.
 *
 * NO ledger OPEN is written at park time (design §3): the OPEN ledger record is
 * written on the REPLAYED dispatch after resume, so the ledger only ever holds real
 * Claude dispatches and a park never dangles an OPEN forever.
 *
 * Two writers share this file: this TS module (park, from the send route) and the
 * python poller (claim/complete/revert/reclaim). Both do whole-file atomic writes
 * (tmp + rename / os.replace). The poller is a single serial launchd job, so
 * poller-vs-poller races are impossible; the only cross-writer race is park() adding
 * an entry while the poller mutates a different one - each mutation re-reads the full
 * current list immediately before writing, so a concurrently-added entry is never
 * clobbered (last-write-wins on the whole file, but each op's read-window is sub-ms).
 */

/** A held 'resuming' claim older than this (ms) is treated as stale (crashed poller) and reverted. Mirrors cappedBuild LOCK_STALE_MS. */
export const STALE_CLAIM_MS = 30 * 60 * 1000;
/** Bounded resume retries before giving up and falling through to the capped fallback (design failure-mode #2). */
export const MAX_RETRIES = 3;

export type ParkTarget = "agent" | "session";
export type ParkStatus = "parked" | "resuming" | "done";

export interface ParkEntry {
  parkId: string;
  target: ParkTarget;
  agent: string;
  /** For target "session": the tmux session to inject the resumePrompt into (e.g. "atlas"). */
  sessionName?: string;
  taskId: string | null;
  /** The instruction to replay: dispatch message (agent) or resumePrompt (session). */
  question: string;
  /** == claude_capped_until at park time (UTC 'Z'). Resume gate is simply now >= resumeAfter. */
  resumeAfter: string;
  parkedAt: string;
  status: ParkStatus;
  /** When the current 'resuming' claim was taken - used for stale-claim reclaim. */
  claimedAt?: string;
  retries: number;
  /** Hard ceiling: past this the park force-resolves to fallback even if never resumed (design failure-mode #3). */
  maxAgeUntil: string;
}

interface Store {
  parked: ParkEntry[];
}

function storePath(): string {
  return process.env.PARKED_DISPATCHES_PATH || paths.parkedDispatches;
}

function read(): Store {
  const s = readJsonStore<Store>(storePath(), { parked: [] });
  if (!Array.isArray(s.parked)) s.parked = [];
  return s;
}

function write(s: Store): void {
  writeJsonAtomic(storePath(), s);
}

function newParkId(): string {
  return `pk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Append one pause/resume observability event to logs/pause_resume.log (design §6).
 * Best-effort, non-throwing - an observability write must never break a park. The
 * python resume poller appends its own resume events to the SAME file.
 */
export function logPauseResume(event: string, detail: Record<string, unknown> = {}): void {
  try {
    const logPath = process.env.PAUSE_RESUME_LOG || paths.pauseResumeLog;
    mkdirSync(path.dirname(logPath), { recursive: true });
    appendFileSync(logPath, JSON.stringify({ ts: new Date().toISOString(), event, ...detail }) + "\n", "utf-8");
  } catch {
    /* best-effort */
  }
}

/** Idempotency key: (taskId,agent) for an agent dispatch, (session:name) for a session park. */
function idKey(e: Pick<ParkEntry, "target" | "agent" | "taskId" | "sessionName">): string {
  return e.target === "session"
    ? `session:${e.sessionName ?? ""}`
    : `agent:${e.agent}:${e.taskId ?? ""}`;
}

export interface ParkInput {
  target: ParkTarget;
  agent: string;
  sessionName?: string;
  taskId?: string | null;
  question: string;
  resumeAfter: string;
  /** Optional override for the hard max-age ceiling; defaults to resumeAfter + a buffer. */
  maxAgeUntil?: string;
}

/**
 * Park a dispatch. Idempotent: a re-park of the same (taskId,agent)/(session) that is
 * still active (parked|resuming) returns the EXISTING entry unchanged rather than
 * duplicating (design §3, failure-mode #5 idempotency guard).
 */
export function park(input: ParkInput): ParkEntry {
  const s = read();
  const key = idKey({ target: input.target, agent: input.agent, taskId: input.taskId ?? null, sessionName: input.sessionName });
  const existing = s.parked.find(
    (e) => e.status !== "done" && idKey(e) === key,
  );
  if (existing) return existing;

  // maxAge ceiling: resumeAfter + (threshold buffer, capped at 60min) so a park that
  // never resumes force-resolves rather than freezing a task for a week.
  const resumeMs = new Date(input.resumeAfter).getTime();
  const defaultMaxAge = Number.isNaN(resumeMs)
    ? new Date(Date.now() + 60 * 60 * 1000).toISOString()
    : new Date(resumeMs + 45 * 60 * 1000).toISOString();

  const entry: ParkEntry = {
    parkId: newParkId(),
    target: input.target,
    agent: input.agent,
    sessionName: input.sessionName,
    taskId: input.taskId ?? null,
    question: input.question,
    resumeAfter: input.resumeAfter,
    parkedAt: new Date().toISOString(),
    status: "parked",
    retries: 0,
    maxAgeUntil: input.maxAgeUntil ?? defaultMaxAge,
  };
  s.parked.push(entry);
  write(s);
  logPauseResume("park", {
    parkId: entry.parkId,
    target: entry.target,
    agent: entry.agent,
    taskId: entry.taskId,
    resumeAfter: entry.resumeAfter,
  });
  return entry;
}

/** Active (non-done) entries. */
export function listActive(): ParkEntry[] {
  return read().parked.filter((e) => e.status !== "done");
}

/** Parked entries whose reset has passed (now >= resumeAfter) - the resume poller's work list. */
export function listDue(nowMs: number = Date.now()): ParkEntry[] {
  return read().parked.filter(
    (e) => e.status === "parked" && new Date(e.resumeAfter).getTime() <= nowMs,
  );
}

/**
 * Atomically claim a park for resume: CAS status parked -> resuming (records claimedAt).
 * Returns true only for the FIRST caller - a second concurrent claim of the same parkId
 * returns false. This is the exactly-once gate against double-dispatch (failure-mode #5).
 */
export function claim(parkId: string): boolean {
  const s = read();
  const e = s.parked.find((x) => x.parkId === parkId);
  if (!e || e.status !== "parked") return false;
  e.status = "resuming";
  e.claimedAt = new Date().toISOString();
  write(s);
  return true;
}

/** Mark a park done (resume succeeded) - archived out of the active set. */
export function complete(parkId: string): void {
  const s = read();
  const e = s.parked.find((x) => x.parkId === parkId);
  if (!e) return;
  e.status = "done";
  write(s);
}

/**
 * Resume attempt failed: revert resuming -> parked, bump retries. Gives up (marks done,
 * returns "fallback") once retries reach MAX_RETRIES OR the hard max-age ceiling has
 * passed - the caller then routes through the normal capped fallback (design failure-
 * mode #2/#3). Otherwise returns "parked" so the next poller tick retries.
 */
export function revert(parkId: string, nowMs: number = Date.now()): "parked" | "fallback" {
  const s = read();
  const e = s.parked.find((x) => x.parkId === parkId);
  if (!e) return "fallback";
  e.retries += 1;
  const pastMaxAge = new Date(e.maxAgeUntil).getTime() <= nowMs;
  if (e.retries >= MAX_RETRIES || pastMaxAge) {
    e.status = "done";
    write(s);
    return "fallback";
  }
  e.status = "parked";
  e.claimedAt = undefined;
  write(s);
  return "parked";
}

/**
 * Revert any 'resuming' claim older than STALE_CLAIM_MS back to 'parked' (a crashed
 * poller left it stuck). Returns how many were reclaimed. Backstop for failure-mode #3.
 */
export function reclaimStale(nowMs: number = Date.now()): number {
  const s = read();
  let n = 0;
  for (const e of s.parked) {
    if (e.status !== "resuming") continue;
    const claimedMs = e.claimedAt ? new Date(e.claimedAt).getTime() : 0;
    if (nowMs - claimedMs > STALE_CLAIM_MS) {
      e.status = "parked";
      e.claimedAt = undefined;
      n += 1;
    }
  }
  if (n > 0) write(s);
  return n;
}

export interface ParkedSummary {
  count: number;
  soonestResumeAt: string | null;
  entries: Array<Pick<ParkEntry, "parkId" | "agent" | "taskId" | "target" | "resumeAfter" | "status" | "retries">>;
}

/**
 * Non-throwing cockpit read model (design §6): "N tasks paused · auto-resuming HH:MM".
 * Mirrors describeAgentRoute's read-only shape - never throws, safe to call from a panel.
 */
export function summarizeParked(): ParkedSummary {
  let active: ParkEntry[];
  try {
    active = listActive();
  } catch {
    return { count: 0, soonestResumeAt: null, entries: [] };
  }
  const entries = active.map((e) => ({
    parkId: e.parkId,
    agent: e.agent,
    taskId: e.taskId,
    target: e.target,
    resumeAfter: e.resumeAfter,
    status: e.status,
    retries: e.retries,
  }));
  const soonest = entries
    .map((e) => e.resumeAfter)
    .filter(Boolean)
    .sort()[0];
  return { count: entries.length, soonestResumeAt: soonest ?? null, entries };
}
