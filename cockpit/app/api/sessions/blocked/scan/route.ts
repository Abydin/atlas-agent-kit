import { readFileSync } from "node:fs";
import { paths } from "@/lib/paths";
import { listSessions, capturePane, detectPrompt, isBusy, isAgentSessionName } from "@/lib/bridge";
import { alertOwner } from "@/lib/alerts";
import {
  readBlocked,
  writeBlocked,
  buildScan,
  markHandled,
  type LedgerRecLite,
  type BlockedPromptEntry,
} from "@/lib/blockedPrompts";

// t-296 / t-132 Phase A - standing blocked-on-human sweep.
// Design: docs/blocked-on-human-prompt-queue-design-t132.md §2/§4/§5.
// t-297 (Athena, docs/agent-escalation-and-always-on-t297.md §5) - REROUTED the
// direct alarm: it no longer pages the user on first 2-sweep confirmation (that
// would page him for every block the fast Atlas-unblock watcher is about to
// auto-answer, violating "human is the rare responder"). It is now a BACKSTOP
// ONLY: it pages the user exactly once, and only once, for a block that is
// still confirmed-blocked, un-`atlasHandledAt`, and un-`escalatedAt` after
// `BACKSTOP_ESCALATE_MIN` minutes - i.e. the fast watcher chain demonstrably
// failed to act (watcher down, or Atlas crash-looping). The FAST path (t-299
// scripts/atlas_unblock.py) is the primary responder; this scan route's own
// alarm is the safety net underneath it, unchanged in intent from t-132.
//
// POST -> enumerate live agent-* sessions (never `atlas`), capture each pane,
//         rebuild the blocked_prompts.json projection via the pure buildScan,
//         backstop-page any block aged past the threshold and still
//         unhandled+unescalated, persist, return the summary.
// GET  -> read-only: the current persisted set (no pane capture, no I/O beyond disk).
//
// Triggered every 30 min by scripts/reconcile_loops.py's --watch tick (best-effort,
// gated on cockpit HEALTHY) - see run_watch(). Also callable manually/for tests.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How long a confirmed block may sit unhandled+unescalated before this scan's
 * own backstop pages the user directly (Athena's default ~25m, env-overridable
 * for tests). Policy call #4 in the design doc's open list. */
const BACKSTOP_ESCALATE_MIN = Number(process.env.BACKSTOP_ESCALATE_MIN ?? 25);

/** The backstop gate itself: confirmed (2-sweep `alerted`), never touched by
 * the fast watcher (no `atlasHandledAt`), not already escalated by anyone
 * (no `escalatedAt`), and aged past the threshold measured from
 * `firstDetectedAt` (when the block first appeared, not `lastSeenAt` - a
 * block that has been sitting the whole time should page regardless of how
 * many sweeps merely re-saw it). */
function needsBackstopPage(e: BlockedPromptEntry, now: number): boolean {
  if (!e.alerted || e.atlasHandledAt || e.escalatedAt) return false;
  const first = Date.parse(e.firstDetectedAt);
  if (Number.isNaN(first)) return false;
  return now - first > BACKSTOP_ESCALATE_MIN * 60 * 1000;
}

function readLedger(): LedgerRecLite[] {
  let raw: string;
  try {
    raw = readFileSync(paths.dispatchLedger, "utf-8");
  } catch {
    return []; // no ledger yet - taskId derivation is best-effort anyway
  }
  const recs: LedgerRecLite[] = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      recs.push(JSON.parse(t) as LedgerRecLite);
    } catch {
      // skip a torn/partial line; never abort the scan
    }
  }
  return recs;
}

export async function POST() {
  const live = await listSessions();
  const agentSessions = live.map((s) => s.name).filter((name) => isAgentSessionName(name));

  const panes = await Promise.all(
    agentSessions.map(async (session) => ({
      session,
      pane: await capturePane(40, session).catch(() => ""),
    })),
  );

  const ledger = readLedger();
  const prior = readBlocked();
  const result = buildScan(panes, prior, ledger, detectPrompt, isBusy);

  writeBlocked(result.blocked);

  // Backstop-only paging (§5): NOT `result.toAlert` (that is merely "just
  // crossed the 2-sweep gate" - paging on that would fire for every block the
  // fast watcher is about to auto-answer). Walk the full rebuilt set instead
  // and page only the aged, unhandled, unescalated stragglers.
  const now = Date.now();
  const backstopped: BlockedPromptEntry[] = [];
  for (const entry of result.blocked) {
    if (!needsBackstopPage(entry, now)) continue;
    alertOwner(
      "stuck-loop",
      "warn",
      `${entry.agent} blocked on a native prompt for over ${BACKSTOP_ESCALATE_MIN}m with no Atlas response: ${entry.question}`,
      {
        agent: entry.agent,
        taskId: entry.taskId ?? undefined,
        dedupeKey: `blocked-prompt-backstop:${entry.session}:${entry.promptSignature}`,
      },
    );
    markHandled(entry.session, entry.promptSignature, {
      escalatedAt: new Date(now).toISOString(),
      escalationReason: `backstop: unhandled by the Atlas chain for over ${BACKSTOP_ESCALATE_MIN}m`,
    });
    backstopped.push(entry);
  }

  return Response.json({
    ok: true,
    scanned: agentSessions.length,
    blocked: result.blocked,
    alerted: result.toAlert.map((e) => ({ session: e.session, agent: e.agent, promptSignature: e.promptSignature })),
    backstopped: backstopped.map((e) => ({ session: e.session, agent: e.agent, promptSignature: e.promptSignature })),
  });
}

export async function GET() {
  return Response.json({ ok: true, blocked: readBlocked() });
}
