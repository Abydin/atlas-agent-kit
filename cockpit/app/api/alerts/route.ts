import { readAlerts } from "@/lib/alerts";
import { runStuckTaskCheck } from "@/lib/failureWatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/alerts - the cockpit surface for the interrupt/check-in channel
 * (autonomy-matrix #3). Reads logs/alerts.jsonl (written by alertOwner, the
 * single primitive every fence/ledger-watcher fires through) so alerts are
 * visible in the cockpit even if a push never reached the phone.
 *
 * Piggybacks the >=3-fail dispatch-ledger check (criterion #4) on every poll -
 * cheap (one ledger read) and self-healing: no separate cron needed for the
 * cockpit to stay current, on top of whatever launchd/script also calls
 * runStuckTaskCheck() directly while the user is away.
 */
export async function GET() {
  try {
    runStuckTaskCheck();
  } catch {
    // never let the watcher block the read side
  }
  try {
    const alerts = readAlerts();
    return Response.json({ alerts });
  } catch (err) {
    return Response.json({ alerts: [], error: (err as Error).message }, { status: 500 });
  }
}
