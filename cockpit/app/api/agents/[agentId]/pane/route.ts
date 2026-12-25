import { capturePane, detectPrompt, isBusy, sessionAlive, sessionNameFor } from "@/lib/bridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ agentId: string }> }
) {
  const { agentId } = await params;
  const session = sessionNameFor(agentId);
  const alive = await sessionAlive(session);

  if (!alive) {
    return Response.json({ alive: false, busy: false, lines: [], raw: "" });
  }

  const raw = await capturePane(200, session);
  const busy = isBusy(raw);

  // Return the last 60 non-empty lines for display
  const lines = raw
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.trim())
    .slice(-60);

  const prompt = detectPrompt(raw);
  return Response.json({ alive: true, busy, lines, raw: raw.slice(-3000), prompt });
}
