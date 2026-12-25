import { answerPrompt, sessionNameFor } from "@/lib/bridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ agentId: string }> }
) {
  const { agentId } = await params;
  const { choice } = await req.json();

  // t-278: options aren't capped at 9 (detectPrompt's own option regex, bridge.ts,
  // already accepts multi-digit indices) - this validator was the one place still
  // rejecting 10+ and returning a 400 the caller couldn't recover from.
  if (!/^[1-9]\d*$/.test(String(choice))) {
    return Response.json(
      { error: "choice must be a positive option number" },
      { status: 400 }
    );
  }

  const session = sessionNameFor(agentId);
  const answered = await answerPrompt(session, String(choice));
  return Response.json({ ok: answered });
}
