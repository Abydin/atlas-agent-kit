import { alertOwner, type AlertCriterion, type AlertSeverity } from "@/lib/alerts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/alerts/test-send - fires a REAL alert through the real channel
 * (ntfy, same topic the morning brief already pushes to) so the user can verify
 * the channel works BEFORE the user goes unattended, without waiting for a genuine
 * fence breach or a stuck task. Not one of the 5 criteria itself - a manual
 * verification hook, always deduped-bypassed (fresh dedupeKey per call) so
 * repeated test-sends always actually push.
 */
export async function POST(req: Request) {
  let body: { detail?: string; criterion?: string; severity?: string } = {};
  try {
    body = await req.json();
  } catch {
    // empty body is fine - defaults below
  }

  const criterion = (body.criterion as AlertCriterion) ?? "security";
  const severity = (body.severity as AlertSeverity) ?? "info";
  const detail = body.detail ?? "test-send: channel verification ahead of an unattended stretch";

  const rec = alertOwner(criterion, severity, detail, {
    agent: "atlas",
    dedupeKey: `test-send:${Date.now()}`, // always fresh - a test-send must never be swallowed by dedupe
  });

  return Response.json({ ok: true, alert: rec });
}
