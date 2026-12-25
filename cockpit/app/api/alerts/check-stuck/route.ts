import { runStuckTaskCheck } from "@/lib/failureWatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/alerts/check-stuck - explicit trigger for the >=3-fail dispatch-ledger
 * check (autonomy-matrix #4). GET /api/alerts already piggybacks this on every
 * cockpit poll; this route exists so a cron/launchd tick (or the user manually)
 * can run the same check even when nobody has the cockpit open - the scenario
 * that matters most while the user is away.
 */
export async function POST() {
  const stuck = runStuckTaskCheck();
  return Response.json({ ok: true, stuck });
}
