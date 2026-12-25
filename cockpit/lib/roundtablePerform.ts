import { runHeadlessDispatch } from "@/lib/bridge";
import { resolveAgentRoute, ParkedAgentError, DeferredAgentError } from "@/lib/modelRouting";
import { readRuntime, type Runtime } from "@/lib/model";
import { appendReport, newReportId, REPORT_BODY_CAP_BYTES } from "@/lib/reports";
import { newDispatchId } from "@/lib/ledger";

/**
 * Round Table Phase 2 - the awaitable off-table PERFORM path (design section 3.3 / 5 #3).
 * A summoned agent runs its REAL tools headlessly and returns a distilled conclusion that
 * re-enters the meeting; the raw output stays in a Report. Reuses runHeadlessDispatch,
 * which already handles the uncapped "claude" provider (real Claude) and the capped
 * local/openrouter fallback. A failure/timeout/park always yields an honest notice - a
 * perform turn NEVER fabricates a result.
 */

// Below the CLI's internal 180_000ms timeout, so the race between
// runHeadlessDispatch and this timer settles deterministically here.
const DEFAULT_PERFORM_TIMEOUT_MS = 175_000;
const CONCLUSION_CAP = 600;

export interface PerformResult {
  agent: string;
  ok: boolean;
  conclusion: string;
  modelPath: string;
  reportId: string | null;
}

export function buildPerformPrompt(topic: string, reason: string): string {
  const ask = reason.trim() ? `\n\nWhat you were summoned to do: ${reason.trim()}` : "";
  return (
    "You have been summoned to a Round Table to PERFORM a real task, not to give an " +
    "opinion. Use your real tools to actually do the work (read the code, query the data, " +
    "research the source) and report what you FOUND, not what you'd guess. Keep it tight. " +
    "If an artifact is worth showing on the shared whiteboard, include a fenced code block " +
    "or a ::present{type= ref=} marker. End with exactly one line starting with " +
    `"CONCLUSION:" that states your single-sentence finding.\n\nTopic: "${topic}"${ask}`
  );
}

/**
 * Extracts the CONCLUSION: sentinel line, trimmed and capped. Returns null
 * when the sentinel is absent - a perform answer with no CONCLUSION: line
 * must never be badged as a real result (anti-fabrication core).
 */
function distillConclusion(answer: string): string | null {
  const m = answer.match(/^CONCLUSION:\s*(.+)$/im);
  if (!m) return null;
  const text = m[1].trim();
  return text.length > CONCLUSION_CAP ? `${text.slice(0, CONCLUSION_CAP)}...` : text;
}

/**
 * Truncates raw text to safely stay under the Report inline body byte cap,
 * appending a trailing marker so the truncation is observable in the Report
 * itself rather than silently dropping the whole thing.
 */
function capReportBody(raw: string): string {
  if (Buffer.byteLength(raw, "utf-8") < REPORT_BODY_CAP_BYTES) return raw;
  const marker = "\n\n[truncated - raw exceeded report inline cap]";
  const budget = REPORT_BODY_CAP_BYTES - Buffer.byteLength(marker, "utf-8") - 64;
  let truncated = raw.slice(0, budget);
  while (Buffer.byteLength(truncated, "utf-8") > budget && truncated.length > 0) {
    truncated = truncated.slice(0, -1);
  }
  return truncated + marker;
}

export async function runPerformDispatch(opts: {
  agent: string;
  reason: string;
  topic: string;
  runtime?: Runtime;
  timeoutMs?: number;
}): Promise<PerformResult> {
  const { agent, reason, topic } = opts;
  const runtime = opts.runtime ?? readRuntime();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_PERFORM_TIMEOUT_MS;

  let route;
  try {
    route = resolveAgentRoute(agent, { runtime });
  } catch (err) {
    if (err instanceof ParkedAgentError || err instanceof DeferredAgentError) {
      return {
        agent,
        ok: false,
        conclusion: `(${agent} is parked/deferred while Claude is capped - no live capability this turn)`,
        modelPath: "parked/deferred",
        reportId: null,
      };
    }
    throw err;
  }

  const dispatchId = `rtp-${newDispatchId()}`;
  const taskId = `roundtable-perform-${dispatchId}`;
  const question = buildPerformPrompt(topic, reason);

  // This path is intentionally CLOSE-ledger-only: runHeadlessDispatch writes
  // its own CLOSE record, so we do not write an OPEN record here.
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let result;
  try {
    result = await Promise.race([
      runHeadlessDispatch({ agent, taskId, dispatchId, question, route }),
      new Promise<never>((_, rej) => {
        timeoutHandle = setTimeout(() => rej(new Error("perform-timeout")), timeoutMs);
      }),
    ]);
  } catch (err) {
    const timedOut = err instanceof Error && err.message === "perform-timeout";
    return {
      agent,
      ok: false,
      conclusion: timedOut
        ? `(${agent} did not return a result in time)`
        : `(${agent} could not complete the task: ${err instanceof Error ? err.message : String(err)})`,
      modelPath: `${route.provider}-headless (perform)`,
      reportId: null,
    };
  } finally {
    clearTimeout(timeoutHandle);
  }

  if (result.error || !result.answer || !result.answer.trim()) {
    return {
      agent,
      ok: false,
      conclusion: `(${agent} could not complete the task: ${result.error ?? "no answer"})`,
      modelPath: `${route.provider}-headless (perform)`,
      reportId: null,
    };
  }

  const conclusion = distillConclusion(result.answer);
  if (conclusion === null) {
    return {
      agent,
      ok: false,
      conclusion: `(${agent} returned no distilled conclusion - not accepted as a real result)`,
      modelPath: `${route.provider}-headless (perform)`,
      reportId: null,
    };
  }

  const reportId = newReportId();
  const wrote = appendReport({
    id: reportId,
    taskId: null,
    dispatchId,
    agent,
    title: `Round Table perform: ${agent}`,
    category: "finding",
    kind: "markdown",
    status: "done",
    date: new Date().toISOString(),
    excerpt: conclusion,
    goal: reason || `perform for round table: ${topic}`,
    body: capReportBody(result.answer),
  });
  if (!wrote) {
    console.error(`[roundtablePerform] appendReport failed for dispatch ${dispatchId} (${agent})`);
  }

  return {
    agent,
    ok: true,
    conclusion,
    modelPath: `${route.provider}-headless (perform)`,
    reportId: wrote ? reportId : null,
  };
}
