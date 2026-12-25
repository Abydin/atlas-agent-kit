import { NextRequest } from "next/server";
import { loadAgentCharter } from "@/lib/pantheon";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Real "can't do" + "tools" for an agent's detail view (g-036), parsed from the
// agent's own AGENT.md charter (## Boundaries / ## Skills - your toolkit) -
// reuses lib/pantheon.ts's parser so this can't drift from the roster page's
// own charter-reading logic (g-023 precedent). An agent with no AGENT.md (e.g.
// Atlas, whose persona lives in ATLAS.md) honestly returns empty arrays.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ agentId: string }> }
) {
  const { agentId } = await params;
  if (!/^[a-z]+$/.test(agentId)) {
    return Response.json({ boundaries: [], tools: [] }, { status: 400 });
  }
  const charter = loadAgentCharter(agentId);
  return Response.json(charter ?? { boundaries: [], tools: [] });
}
