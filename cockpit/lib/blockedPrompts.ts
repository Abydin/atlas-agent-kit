import { createHash } from "node:crypto";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";
import { paths } from "@/lib/paths";
import { agentNameFromSession, sessionNameFor, type PendingPrompt } from "@/lib/bridge";

/**
 * blockedPrompts - the standing store + pure sweep-builder for t-132 Phase A
 * (docs/blocked-on-human-prompt-queue-design-t132.md). An agent wedged at a native
 * "Do you want to proceed?" prompt is invisible today unless a human happens to
 * have that agent's chat open (hermes + mnemosyne each sat wedged 3 days). This
 * module is the SELF-HEALING PROJECTION of live pane state: `data/blocked_prompts.json`
 * is REBUILT WHOLESALE on every scan by the single authoritative writer (the scan
 * route) - never hand-mutated. A record disappears the instant the underlying pane
 * is no longer blocked (answered, session died, resolved in Terminal) because the
 * next rebuild simply does not re-add it.
 *
 * NAMING HAZARD (Athena, do not trip): `blockedOnHuman` means a LIVE wedged native
 * prompt. It is unrelated to the kanban `blocked` column / `needs-you.blocked`
 * field, which mean a FAILED TERMINAL DISPATCH. Never merge the two.
 *
 * Detection logic itself (`detectPrompt`, `isBusy`) stays single-sourced in
 * `lib/bridge.ts` - this module never reimplements pane-text parsing, it only
 * decides what to persist and when a persisted block has earned an alarm.
 *
 * Two writers share this file's mutation surface: the scan route (full rebuild,
 * see `buildScan`) and `clearBlocked` (single-key delete, called best-effort from
 * the respond route in Phase B). Both use `writeJsonAtomic`; a lost write is
 * self-corrected on the next sweep (design §6) - same discipline as
 * `parkedDispatch.ts`.
 */

export interface LedgerRecLite {
  taskId?: string;
  agent?: string;
  session?: string;
  status?: string;
  ts?: string;
}

export interface BlockedPromptEntry {
  session: string;
  agent: string;
  taskId: string | null;
  question: string;
  options: string[];
  promptSignature: string;
  firstDetectedAt: string;
  lastSeenAt: string;
  alerted: boolean;
  /** t-297: set by the fast watcher (scripts/atlas_unblock.py) the instant Atlas
   * has acted on this block (answered, or the deterministic Tier-0 gate denied
   * it) - stamped BEFORE the answer is even known to have landed, so a
   * concurrent tick never re-spawns a second Atlas for the same block. */
  atlasHandledAt?: string;
  /** The raw verdict Atlas (or the Tier-0 gate) returned, for the audit trail /
   * per-agent track record (ruling #2) - never re-parsed for control flow. */
  atlasVerdict?: { decision: string; choice?: string; reason?: string; why?: string };
  /** Set the moment this block is escalated to the user (Tier-0 deny, an
   * explicit Atlas "escalate" verdict, or the backstop reroute in the scan
   * route). Presence of this field is what needs-you's `blockedOnHuman`
   * filters on - see docs/agent-escalation-and-always-on-t297.md §5. */
  escalatedAt?: string;
  /** Human-readable reason shown on the Needs-You card next to the question. */
  escalationReason?: string;
}

interface Store {
  blocked: BlockedPromptEntry[];
}

function storePath(): string {
  return process.env.BLOCKED_PROMPTS_PATH || paths.blockedPrompts;
}

/** Non-throwing read of the current store. Missing/corrupt file -> empty set. */
export function readBlocked(): BlockedPromptEntry[] {
  try {
    const s = readJsonStore<Store>(storePath(), { blocked: [] });
    return Array.isArray(s.blocked) ? s.blocked : [];
  } catch {
    return [];
  }
}

export function writeBlocked(entries: BlockedPromptEntry[]): void {
  writeJsonAtomic(storePath(), { blocked: entries } satisfies Store);
}

/** Single-key delete - the Phase B optimistic-clear helper (best-effort, non-throwing). */
export function clearBlocked(session: string): void {
  try {
    const entries = readBlocked().filter((e) => e.session !== session);
    writeBlocked(entries);
  } catch {
    /* best-effort - the next sweep self-corrects regardless */
  }
}

/**
 * t-297: single-key PATCH used by the scan route's backstop reroute (§5) to
 * stamp `escalatedAt`/`escalationReason` on an aged, unhandled block right
 * before it pages the user directly - so the page fires exactly once and the
 * block immediately shows up under needs-you's `blockedOnHuman`. Best-effort
 * and non-throwing, same discipline as `clearBlocked`: a lost write just means
 * the next full rebuild carries the PRE-patch entry forward (still correct,
 * just re-evaluated next tick) - never a crash, never a corrupted store.
 *
 * NOTE: `scripts/atlas_unblock.py` (the fast watcher) patches this SAME file
 * directly with its own atomic read-modify-write (it cannot import TS) using
 * the identical `${session}:${promptSignature}` key and field names - this
 * helper is the Node-side sibling of that same contract, not its only writer.
 */
export function markHandled(
  session: string,
  promptSignature: string,
  patch: Partial<
    Pick<BlockedPromptEntry, "atlasHandledAt" | "atlasVerdict" | "escalatedAt" | "escalationReason">
  >,
): void {
  try {
    const entries = readBlocked();
    const idx = entries.findIndex((e) => e.session === session && e.promptSignature === promptSignature);
    if (idx === -1) return; // already cleared (answered/died) - nothing to patch
    entries[idx] = { ...entries[idx], ...patch };
    writeBlocked(entries);
  } catch {
    /* best-effort - the next sweep self-corrects regardless */
  }
}

/** `promptSignature` - stable content hash so a repaint of the same text is not a new block. */
export function promptSignature(prompt: Pick<PendingPrompt, "raw" | "options">): string {
  return createHash("sha1")
    .update(prompt.raw + "\n" + prompt.options.join("\n"))
    .digest("hex")
    .slice(0, 12);
}

const TERMINAL_STATUSES = new Set(["done", "failed", "blocked"]);

/**
 * Best-effort: the agent's most recent OPEN (non-terminal, no later terminal record)
 * ledger dispatch for this session. `null` is fine and never blocks surfacing - this
 * is advisory context only (design §3).
 */
export function deriveTaskId(session: string, ledger: LedgerRecLite[]): string | null {
  const openTs = new Map<string, string>();
  const terminal = new Set<string>();
  for (const rec of ledger) {
    if (!rec.taskId) continue;
    const recSession = (rec.session || "").trim() || sessionNameFor(rec.agent || "");
    if (recSession !== session) continue;
    const status = String(rec.status || "").toLowerCase();
    if (TERMINAL_STATUSES.has(status)) {
      terminal.add(rec.taskId);
      continue;
    }
    const prevTs = openTs.get(rec.taskId);
    if (!prevTs || (rec.ts || "") >= prevTs) openTs.set(rec.taskId, rec.ts || "");
  }
  let best: string | null = null;
  let bestTs = "";
  for (const [taskId, ts] of openTs) {
    if (terminal.has(taskId)) continue;
    if (ts >= bestTs) {
      best = taskId;
      bestTs = ts;
    }
  }
  return best;
}

/** One live session's captured pane, input to the pure sweep builder. */
export interface SessionPane {
  session: string;
  pane: string;
}

export interface ScanResult {
  /** The full rebuilt set - replaces the store wholesale. */
  blocked: BlockedPromptEntry[];
  /** Entries that just crossed the 2-sweep confirmation gate this pass and need alertOwner. */
  toAlert: BlockedPromptEntry[];
}

/**
 * Pure builder (design §8: "pass panes in, get the plan out", mirrors reaper.ts).
 * No tmux, no alerts, no disk I/O - the caller supplies the live panes (already
 * captured), the prior store (for firstDetectedAt/alerted carry-forward), and the
 * ledger (for best-effort taskId). Detection itself defers entirely to the
 * caller-supplied `detect`/`busy` predicates so this stays testable without a real
 * tmux session AND without a second copy of detectPrompt's parsing rules.
 */
export function buildScan(
  panes: SessionPane[],
  prior: BlockedPromptEntry[],
  ledger: LedgerRecLite[],
  detect: (pane: string) => PendingPrompt | null,
  busy: (pane: string) => boolean,
  now: () => string = () => new Date().toISOString(),
): ScanResult {
  const priorByKey = new Map<string, BlockedPromptEntry>();
  for (const e of prior) priorByKey.set(`${e.session}:${e.promptSignature}`, e);

  const nowTs = now();
  const blocked: BlockedPromptEntry[] = [];
  const toAlert: BlockedPromptEntry[] = [];

  for (const { session, pane } of panes) {
    if (session === "atlas") continue; // the human's own session - never detected
    if (busy(pane)) continue; // mid-generation, not a live prompt (design §4.2)
    const prompt = detect(pane);
    if (!prompt) continue;

    const sig = promptSignature(prompt);
    const key = `${session}:${sig}`;
    const existing = priorByKey.get(key);

    const entry: BlockedPromptEntry = existing
      ? { ...existing, lastSeenAt: nowTs }
      : {
          session,
          agent: agentNameFromSession(session),
          taskId: deriveTaskId(session, ledger),
          question: prompt.raw,
          options: prompt.options,
          promptSignature: sig,
          firstDetectedAt: nowTs,
          lastSeenAt: nowTs,
          alerted: false,
        };

    // Confirmation gate (design §4/§5): only alarm once the block has persisted
    // across at least one full scan cycle - i.e. this (session, signature) was
    // ALREADY in the prior rebuild (scan N) and is STILL detected now (scan
    // N+1). Gate on `existing`, not on comparing firstDetectedAt/lastSeenAt
    // strings - two scans can legitimately land in the same millisecond (real
    // fast re-runs, or tests), and the gate is about scan CYCLES, not wall-clock
    // deltas. Only once per (session, signature) - the store flag is the
    // primary guard (a block can outlive alertOwner's own 30-min dedupe window).
    if (existing && !entry.alerted) {
      entry.alerted = true;
      toAlert.push(entry);
    }

    blocked.push(entry);
  }

  return { blocked, toAlert };
}
