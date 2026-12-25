import { paths } from "@/lib/paths";
import { readJsonStore } from "@/lib/jsonStore";
import { getServiceRows, labelFor } from "@/lib/services";
import { readAlerts, type AlertRecord } from "@/lib/alerts";
import { runStuckTaskCheck } from "@/lib/failureWatch";
import { summarizeParked, type ParkedSummary } from "@/lib/parkedDispatch";
import { readBlocked } from "@/lib/blockedPrompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STALE_IN_PROGRESS_MS = 4 * 60 * 60 * 1000; // 4 hours

type ColId = "todo" | "in-progress" | "done" | "blocked" | "cancelled";

interface Task {
  id: string;
  agent: string;
  desc: string;
  col: ColId;
  updatedAt: string;
}

interface TaskStore {
  tasks: Task[];
}

export interface BlockedTaskItem {
  id: string;
  agent: string;
  desc: string;
}

export interface StoppedServiceItem {
  label: string;
  name: string;
}

export interface StaleTaskItem {
  id: string;
  agent: string;
  desc: string;
  updatedAt: string;
}

export interface AlertItem {
  id: string;
  ts: string;
  criterion: AlertRecord["criterion"];
  severity: AlertRecord["severity"];
  detail: string;
  taskId?: string;
  agent?: string;
  delivered: boolean;
}

/**
 * t-297 (docs/agent-escalation-and-always-on-t297.md §5) - the ESCALATED subset
 * of the t-296 blocked-prompt store: an agent wedged at a native permission
 * prompt that the agent->Atlas->the user chain has decided is destructive/
 * ambiguous and needs the human. A block Atlas is still deciding on, or
 * already auto-answered, never appears here - only entries with
 * `escalatedAt` set. NAMING HAZARD (do not merge): this is unrelated to the
 * `blocked` field above (that is a FAILED TERMINAL DISPATCH on the kanban;
 * this is a LIVE wedged native prompt).
 */
export interface BlockedOnHumanItem {
  session: string;
  agent: string;
  taskId: string | null;
  question: string;
  options: string[];
  promptSignature: string;
  firstDetectedAt: string;
  escalatedAt: string;
  escalationReason?: string;
}

export interface NeedsYouData {
  blocked: BlockedTaskItem[];
  stoppedServices: StoppedServiceItem[];
  staleInProgress: StaleTaskItem[];
  alerts: AlertItem[];
  /** Dispatches PARKED on a short Claude reset, auto-resuming at reset (t-1783075223971). */
  parked: ParkedSummary;
  /** t-297: escalated-only blocked-on-human prompts, rendered at the top of the card. */
  blockedOnHuman: BlockedOnHumanItem[];
}

const ALERT_SURFACE_WINDOW_MS = 24 * 60 * 60 * 1000; // last 24h, most-recent-first
const ALERT_SURFACE_LIMIT = 5;

export async function GET(): Promise<Response> {
  let blocked: BlockedTaskItem[] = [];
  let staleInProgress: StaleTaskItem[] = [];
  try {
    const store = readJsonStore<TaskStore>(paths.tasks, { tasks: [] });
    const now = Date.now();
    blocked = store.tasks
      .filter((t) => t.col === "blocked")
      .map((t) => ({ id: t.id, agent: t.agent, desc: t.desc }));
    staleInProgress = store.tasks
      .filter((t) => {
        if (t.col !== "in-progress") return false;
        const updated = Date.parse(t.updatedAt);
        if (Number.isNaN(updated)) return false;
        return now - updated > STALE_IN_PROGRESS_MS;
      })
      .map((t) => ({ id: t.id, agent: t.agent, desc: t.desc, updatedAt: t.updatedAt }));
  } catch (err) {
    console.error("[api/overview/needs-you] task store read failed:", err);
    return Response.json({ error: "task store is corrupted" }, { status: 500 });
  }

  let stoppedServices: StoppedServiceItem[] = [];
  try {
    const services = await getServiceRows();
    stoppedServices = services
      .filter((s) => !s.running)
      .map((s) => ({ label: s.label, name: labelFor(s.label) }));
  } catch (err) {
    console.error("[api/overview/needs-you] service lookup failed:", err);
    // launchctl unavailable shouldn't take down the whole card - leave empty.
  }

  // The trip interrupt/check-in channel (autonomy-matrix #3): fold recent
  // alertOwner() records into the same "needs you" surface, so a fence
  // breach / stuck task / spend refusal shows up here too, not only via push.
  let alerts: AlertItem[] = [];
  try {
    runStuckTaskCheck(); // piggyback the ledger check on this poll too
    const cutoff = Date.now() - ALERT_SURFACE_WINDOW_MS;
    alerts = readAlerts()
      .filter((a) => {
        const t = Date.parse(a.ts);
        return !Number.isNaN(t) && t >= cutoff;
      })
      .slice(0, ALERT_SURFACE_LIMIT)
      .map((a) => ({
        id: a.id,
        ts: a.ts,
        criterion: a.criterion,
        severity: a.severity,
        detail: a.detail,
        taskId: a.taskId,
        agent: a.agent,
        delivered: a.delivered,
      }));
  } catch (err) {
    console.error("[api/overview/needs-you] alerts read failed:", err);
    // an alert-surfacing failure shouldn't take down the whole card - leave empty.
  }

  // Parked (short-reset) dispatches auto-resuming on Claude - non-throwing read model
  // so the user sees "N tasks paused · auto-resuming HH:MM" live while the user is away (§6).
  let parked: ParkedSummary = { count: 0, soonestResumeAt: null, entries: [] };
  try {
    parked = summarizeParked();
  } catch (err) {
    console.error("[api/overview/needs-you] parked summary failed:", err);
  }

  // t-297: escalated-only blocked-on-human prompts. Non-throwing - a corrupt
  // blocked_prompts.json shouldn't take down the whole card, same discipline
  // as every other source on this route.
  let blockedOnHuman: BlockedOnHumanItem[] = [];
  try {
    blockedOnHuman = readBlocked()
      .filter((e) => Boolean(e.escalatedAt))
      .map((e) => ({
        session: e.session,
        agent: e.agent,
        taskId: e.taskId,
        question: e.question,
        options: e.options,
        promptSignature: e.promptSignature,
        firstDetectedAt: e.firstDetectedAt,
        escalatedAt: e.escalatedAt as string,
        escalationReason: e.escalationReason,
      }));
  } catch (err) {
    console.error("[api/overview/needs-you] blocked-on-human read failed:", err);
  }

  const data: NeedsYouData = { blocked, stoppedServices, staleInProgress, alerts, parked, blockedOnHuman };
  return Response.json(data);
}
