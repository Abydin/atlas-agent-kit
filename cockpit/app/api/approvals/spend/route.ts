import {
  assertSpendApproved,
  markSpendIntentExecuted,
  SpendGateError,
} from "@/lib/spendGate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * EXECUTE a spend intent (spend.authorize). This is the SOLE sanctioned spend path
 * (autonomy-matrix #4): it refuses to spend unless a matching owner-APPROVED,
 * un-expired, un-executed intent backs the call. The raw spend-capable command paths
 * (eas build/submit, npm/pnpm/yarn publish, gh release create, cloud deploys) are
 * separately denied to every agent in agent-permissions.json default.deny - so an agent
 * cannot bypass this route to a raw spender.
 *
 * PREVENTIVE: no real spender is wired yet. This route proves the gate - it runs
 * assertSpendApproved() (refusing without approval), then, where a spender WOULD run,
 * stamps executedAt for replay protection and returns what would have been spent.
 * When a paid pipeline connects, the actual spend call slots in between the gate and
 * the executed-stamp; the gate contract does not change.
 */
export async function POST(req: Request) {
  let body: { intentId?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }

  const intentId = body.intentId;
  if (!intentId) return Response.json({ ok: false, error: "intentId required" }, { status: 400 });

  let intent;
  try {
    intent = assertSpendApproved(intentId);
  } catch (err) {
    if (err instanceof SpendGateError) {
      // fail-closed: any gate refusal is a 403 (no money spent)
      return Response.json({ ok: false, error: err.message, code: err.code }, { status: 403 });
    }
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }

  // ── where a real spender WOULD run (none wired - preventive gate only) ────────
  // e.g. await runPaidAction(intent.spec) - the raw tool path stays denied; the
  // spender, when built, is the only code allowed past this gate.

  // stamp executedAt so this approval cannot be replayed into a second spend
  markSpendIntentExecuted(intentId);

  return Response.json({
    ok: true,
    executed: intentId,
    kind: intent.kind,
    note: "gate passed - no spender wired yet (preventive). spec accepted, executedAt stamped.",
    spec: intent.spec,
  });
}
