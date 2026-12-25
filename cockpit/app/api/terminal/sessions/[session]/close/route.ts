import { closeSession, isAgentSessionName } from "@/lib/bridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Kill a single agent's tmux session from the Terminals UI (t-1783024030332).
 *
 * Reuses the single-sourced TOCTOU-guarded closeSession() in lib/bridge.ts - the
 * same primitive the Phase 2 reaper uses (app/api/sessions/reap/route.ts) - so the
 * busy/pending-prompt/atlas-refusal checks can never drift between the two callers.
 *
 * Session name is validated against the agent-<id> allowlist (isAgentSessionName)
 * BEFORE it ever reaches bridge.ts: this route only ever kills a session shaped
 * like an agent session, never an arbitrary string, and the `atlas` (human) session
 * can never match the pattern in the first place. Origin-guarded globally by
 * middleware.ts (POST is a mutating method).
 */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ session: string }> }
) {
  const { session } = await params;

  if (!isAgentSessionName(session)) {
    return Response.json(
      { closed: false, reason: "refused: not an agent session name" },
      { status: 400 }
    );
  }

  const result = await closeSession(session);
  return Response.json(result, { status: result.closed ? 200 : 409 });
}
