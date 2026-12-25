import { execFileSync } from "node:child_process";
import { childEnv } from "@/lib/childEnv";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ATLAS_HOME } from "@/lib/paths";

/**
 * alertOwner - the interrupt/check-in channel (autonomy-matrix #3,
 * t-alertchannel). When the user is away from the cockpit and cannot watch it
 * continuously, the SYSTEM must reach them - but only for the 5
 * narrow criteria that are worth interrupting the user for:
 *
 *   1. security finding / secret-access attempt
 *   2. unexpected spend or payment miss
 *   3. legal/brand/public-account risk
 *   4. a task fails >=3x or a stuck loop
 *   5. a fence breach / degraded integrity
 *
 * Everything else waits for the return digest. This module is the ONE place
 * that turns "criterion tripped" into (a) a durable record and (b) a real push
 * to the user's phone, so callers (gates, ledger watchers, agents) never have to
 * know the delivery mechanism.
 *
 * REUSES the existing channel rather than inventing one: scripts/morning_brief.sh
 * already pushes the daily brief to ntfy.sh via `curl -d "$BRIEF" https://ntfy.sh/$TOPIC`,
 * with the topic read from $ATLAS_NTFY_TOPIC only, no hardcoded fallback, matching
 * morning_brief.sh's fail-loud stance. This module mirrors that exact mechanism,
 * same topic, same curl-based POST, same env var, so an alert lands on the same
 * phone, in the same ntfy app, the user is already checking. It is plain curl
 * (sync, non-throwing) rather than fetch() so gates can call this from a
 * synchronous assert*() without an unhandled dangling promise. start-cockpit.sh
 * sources config/keys.env before exec'ing pnpm start, so the topic reaches this
 * process's env; if it is missing, deliverNtfy() skips the send and warns loudly.
 *
 * Persistence: every call - delivered or not - is appended to logs/alerts.jsonl
 * (JSONL, single-writer-per-line via appendFileSync, mirrors lib/ledger.ts) so an
 * alert is never lost to a flaky network: it is visible in the cockpit
 * (app/api/alerts) even if the ntfy push itself failed.
 */

export const ALERTS_PATH = path.join(ATLAS_HOME, "logs", "alerts.jsonl");

/** The 5 narrow interrupt criteria. Nothing else should call alertOwner. */
export const ALERT_CRITERIA = [
  "security",
  "spend",
  "legal",
  "stuck-loop",
  "fence-breach",
] as const;
export type AlertCriterion = (typeof ALERT_CRITERIA)[number];

export type AlertSeverity = "info" | "warn" | "critical";

export interface AlertRecord {
  id: string;
  ts: string;
  criterion: AlertCriterion;
  severity: AlertSeverity;
  detail: string;
  taskId?: string;
  agent?: string;
  dedupeKey: string;
  deduped: boolean;
  delivered: boolean;
  channel: "ntfy";
}

export interface AlertOptions {
  taskId?: string;
  agent?: string;
  /** Override the default dedupe key (criterion:detail). */
  dedupeKey?: string;
  /** Suppress a repeat push for this many ms if the same dedupeKey already fired. Default 30 min. */
  dedupeWindowMs?: number;
}

const DEFAULT_DEDUPE_WINDOW_MS = 30 * 60 * 1000;

const NTFY_TOPIC = process.env.ATLAS_NTFY_TOPIC || "";
const NTFY_URL = process.env.ATLAS_NTFY_URL || "https://ntfy.sh";
const CURL_BIN = process.env.CURL_BIN || "curl";

const SEVERITY_TAGS: Record<AlertSeverity, string> = {
  info: "information_source",
  warn: "warning",
  critical: "rotating_light,warning",
};
const SEVERITY_PRIORITY: Record<AlertSeverity, string> = {
  info: "default",
  warn: "high",
  critical: "urgent",
};

/** Tolerant read of alerts.jsonl - missing file = no history, never throws. */
function readRecentAlerts(): AlertRecord[] {
  let raw: string;
  try {
    raw = readFileSync(ALERTS_PATH, "utf-8");
  } catch {
    return [];
  }
  const out: AlertRecord[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as AlertRecord);
    } catch {
      /* skip a torn/malformed line - never abort the scan */
    }
  }
  return out;
}

/** True iff `key` fired (and was actually delivered or deduped-but-recorded) within `windowMs`. */
function firedRecently(key: string, windowMs: number): boolean {
  const cutoff = Date.now() - windowMs;
  return readRecentAlerts().some((a) => {
    if (a.dedupeKey !== key) return false;
    const t = Date.parse(a.ts);
    return !Number.isNaN(t) && t >= cutoff;
  });
}

function appendAlert(rec: AlertRecord): void {
  try {
    mkdirSync(path.dirname(ALERTS_PATH), { recursive: true });
    appendFileSync(ALERTS_PATH, JSON.stringify(rec) + "\n", "utf-8");
  } catch {
    /* best-effort - an alert we cannot log is still an alert we tried to deliver */
  }
}

function tightMessage(rec: AlertRecord): string {
  const lines = [`[${rec.severity.toUpperCase()}] ${rec.criterion} - ${rec.detail}`];
  if (rec.agent) lines.push(`agent: ${rec.agent}`);
  if (rec.taskId) lines.push(`task: ${rec.taskId}`);
  lines.push("parked awaiting you - check cockpit /alerts when you can.");
  return lines.join("\n");
}

/**
 * Deliver one push via the existing ntfy channel, sync (curl), non-throwing.
 * Exported so it can be exercised directly by a test-send path without the
 * dedupe/log wrapper.
 */
export function deliverNtfy(title: string, message: string, severity: AlertSeverity): boolean {
  if (!NTFY_TOPIC) {
    console.warn("[alerts] ntfy skipped, no ATLAS_NTFY_TOPIC configured (see config/keys.env)");
    return false;
  }
  try {
    execFileSync(
      CURL_BIN,
      [
        "-s",
        "-o",
        "/dev/null",
        "-w",
        "%{http_code}",
        "-H",
        `Title: ${title}`,
        "-H",
        `Tags: ${SEVERITY_TAGS[severity]}`,
        "-H",
        `Priority: ${SEVERITY_PRIORITY[severity]}`,
        "-d",
        message,
        `${NTFY_URL}/${NTFY_TOPIC}`,
      ],
      { encoding: "utf-8", timeout: 15_000, env: childEnv() },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * THE alert primitive. Any code detecting one of the 5 interrupt criteria calls
 * this and nothing else - it owns dedupe, persistence, and delivery.
 *
 * Sync and non-throwing: safe to call from inside a synchronous gate assert*()
 * without turning a refusal into an unhandled rejection.
 */
export function alertOwner(
  criterion: AlertCriterion,
  severity: AlertSeverity,
  detail: string,
  opts: AlertOptions = {},
): AlertRecord {
  const dedupeKey = opts.dedupeKey ?? `${criterion}:${detail}`;
  const windowMs = opts.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS;
  const deduped = firedRecently(dedupeKey, windowMs);

  const rec: AlertRecord = {
    id: `al-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ts: new Date().toISOString(),
    criterion,
    severity,
    detail,
    taskId: opts.taskId,
    agent: opts.agent,
    dedupeKey,
    deduped,
    delivered: false,
    channel: "ntfy",
  };

  if (!deduped) {
    rec.delivered = deliverNtfy(`ATLAS ALERT · ${criterion}`, tightMessage(rec), severity);
  }

  appendAlert(rec);
  return rec;
}

/** Read all alerts (newest first), for the cockpit surface. Tolerant, never throws. */
export function readAlerts(limit = 200): AlertRecord[] {
  // newest-first; ties (same-millisecond ts, common in tests/bursts) break by
  // file order, since appendAlert is append-only - later in the file = later.
  const all = readRecentAlerts().map((rec, idx) => ({ rec, idx }));
  all.sort((a, b) => {
    if (a.rec.ts !== b.rec.ts) return a.rec.ts < b.rec.ts ? 1 : -1;
    return b.idx - a.idx;
  });
  return all.slice(0, limit).map((x) => x.rec);
}
