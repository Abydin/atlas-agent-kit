import {
  assertCrossRepoApproved,
  markCrossRepoIntentExecuted,
  CrossRepoGateError,
} from "@/lib/crossRepoGate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * EXECUTE a cross-repo write intent (crossrepo.write). This is the SOLE sanctioned
 * path for an agent to write employer/client code (autonomy-matrix #5): it refuses
 * unless a matching owner-APPROVED, un-expired, un-executed intent whose approved
 * root COVERS `writePath` backs the call. The raw Edit/Write to employer path globs
 * and ssh/rsync writes to remote-host are separately denied to every agent in
 * agent-permissions.json default.deny - so an agent cannot bypass this route.
 *
 * PREVENTIVE: no agent write path is wired to this yet. This route proves the gate - it
 * runs assertCrossRepoApproved(writePath) (refusing without a covering approval),
 * then, where a sanctioned write WOULD run, stamps executedAt for replay protection.
 * When a sanctioned cross-repo helper connects, the actual write slots in between the
 * gate and the executed-stamp; the gate contract does not change.
 */
export async function POST(req: Request) {
  let body: { writePath?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }

  const writePath = body.writePath;
  if (!writePath) return Response.json({ ok: false, error: "writePath required" }, { status: 400 });

  let intent;
  try {
    intent = assertCrossRepoApproved(writePath);
  } catch (err) {
    if (err instanceof CrossRepoGateError) {
      // fail-closed: any gate refusal is a 403 (no write happened)
      return Response.json({ ok: false, error: err.message, code: err.code }, { status: 403 });
    }
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }

  // ── where a sanctioned cross-repo write WOULD run (none wired - preventive) ────
  // the raw Edit/Write path stays denied; the sanctioned helper, when built, is the
  // only code allowed past this gate. Stamp executedAt so it cannot be replayed.
  markCrossRepoIntentExecuted(intent.id);

  return Response.json({
    ok: true,
    executed: intent.id,
    kind: intent.kind,
    note: "gate passed - no cross-repo writer wired yet (preventive). write authorised, executedAt stamped.",
    spec: intent.spec,
  });
}
