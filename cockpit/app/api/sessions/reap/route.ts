import { readFileSync } from "node:fs";
import { paths } from "@/lib/paths";
import {
  listSessions,
  capturePane,
  isBusy,
  detectPrompt,
  closeSession,
} from "@/lib/bridge";
import {
  computeReapPlan,
  PROTECTED_SESSIONS,
  type LedgerRec,
  type TaskLite,
} from "@/lib/reaper";
import { reapIdle, listReconciled } from "@/lib/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Phase 2 session reaper, close-on-done, guarded, positive-signal only.
// Design: docs/closed-loop-lifecycle-design.md §5.
//
//   GET                     -> shadow (read-only; proposes, kills nothing)
//   POST { "mode":"shadow"} -> shadow
//   POST { "mode":"apply" } -> apply (guarded close via bridge.closeSession)
//
// "Alarm-only first, then enable": shadow is the default and the only verb wired
// anywhere automatic. apply is never auto-scheduled in this task, a human runs it.
// Idle-reaping by registry (lib/sessions.ts reapIdle) IS handled here in apply
// mode, but gated behind IDLE_REAP_ENABLED: fail-closed, default off. With the
// env unset (or apply run with it off), idle candidates are only ever reported
// via idleWouldReap, never killed.

function readLedger(): LedgerRec[] {
  let raw: string;
  try {
    raw = readFileSync(paths.dispatchLedger, "utf-8");
  } catch {
    return []; // no ledger yet == nothing closeable (defined outcome, never throws)
  }
  const recs: LedgerRec[] = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      recs.push(JSON.parse(t) as LedgerRec);
    } catch {
      // skip a torn/partial line; never abort the scan
    }
  }
  return recs;
}

function readTasks(): Record<string, TaskLite> {
  try {
    const store = JSON.parse(readFileSync(paths.tasks, "utf-8"));
    const tasks: Array<{ id?: string; col?: string }> = Array.isArray(store)
      ? store
      : store?.tasks ?? [];
    const map: Record<string, TaskLite> = {};
    for (const t of tasks) {
      if (t && typeof t.id === "string") map[t.id] = { id: t.id, col: String(t.col ?? "") };
    }
    return map;
  } catch {
    return {};
  }
}

/** Protected set = the hardcoded floor plus any REAP_PROTECTED env additions. */
function protectedSet(): Set<string> {
  const extra = (process.env.REAP_PROTECTED || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set<string>([...PROTECTED_SESSIONS, ...extra]);
}

async function runReap(mode: "shadow" | "apply") {
  const ledger = readLedger();
  const tasks = readTasks();
  const live = (await listSessions()).map((s) => s.name);
  const protect = protectedSet();

  const plan = computeReapPlan(ledger, tasks, live, protect);

  const results: Array<Record<string, unknown>> = [];
  let closed = 0;
  let idleReaped: string[] | undefined;
  let idleWouldReap: string[] | undefined;

  // Idle reaper by registry (Task 7): runs in the same process, through the same
  // lib/sessions.ts write path as everything else, so single-writer holds. No new
  // always-on process, this piggybacks on the existing reaper_apply.sh -> HTTP
  // POST trigger that already drives close-on-done above.
  //
  // Fail-closed: idle-reaping only actually kills when IDLE_REAP_ENABLED=true.
  // The launchd reaper already auto-POSTs {mode:apply} every 30 min, so without
  // this gate idle-reaping would go live the moment this code ships. Default off:
  // shadow mode, and apply mode with the flag unset, both only ever REPORT
  // idle candidates via idleWouldReap and kill nothing.
  const idleEnabled = process.env.IDLE_REAP_ENABLED === "true";
  if (mode === "apply" && idleEnabled) {
    idleReaped = await reapIdle(Date.now(), async (n) => (await closeSession(n)).closed, protect);
  } else {
    const idleMs = (Number(process.env.IDLE_REAP_MINUTES) || 90) * 60_000;
    const now = Date.now();
    idleWouldReap = (await listReconciled())
      .filter((rec) =>
        rec.kind !== "atlas" && rec.kind !== "dispatch" && rec.status !== "reaped" &&
        rec.mode !== "interactive" && rec.tmuxName && !protect.has(rec.tmuxName) &&
        now - rec.lastActivity > idleMs,
      )
      .map((rec) => rec.id);
  }

  for (const c of plan.candidates) {
    // Pre-check (advisory, for the report). The AUTHORITATIVE TOCTOU re-check is
    // inside closeSession, immediately before the kill.
    const pane = await capturePane(40, c.session).catch(() => "");
    const busy = isBusy(pane);
    const prompt = detectPrompt(pane) !== null;
    const base = {
      session: c.session,
      taskId: c.taskId,
      agent: c.agent,
      status: c.status,
      fromCol: c.fromCol,
      summary: c.summary,
      precheck: busy ? "busy" : prompt ? "pending-prompt" : "idle",
    };

    if (mode === "shadow") {
      results.push({
        ...base,
        wouldClose: !busy && !prompt,
        note:
          busy || prompt
            ? "WOULD SKIP at apply (TOCTOU guard would abort)"
            : "WOULD CLOSE",
      });
      continue;
    }

    const r = await closeSession(c.session);
    if (r.closed) closed += 1;
    results.push({ ...base, closed: r.closed, reason: r.reason });
  }

  return {
    mode,
    protectedSessions: [...protect],
    liveSessions: live,
    proposed: plan.candidates.length,
    closed: mode === "apply" ? closed : undefined,
    results,
    skipped: plan.skipped,
    idleReaped,
    idleWouldReap,
  };
}

export async function GET() {
  return Response.json(await runReap("shadow"));
}

export async function POST(req: Request) {
  let mode: "shadow" | "apply" = "shadow";
  try {
    const body = await req.json();
    if (body?.mode === "apply") mode = "apply";
  } catch {
    // no/invalid body -> default to the safe shadow mode
  }
  return Response.json(await runReap(mode));
}
