import { NextRequest } from "next/server";
import { describeAgentRoute } from "@/lib/modelRouting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Live model-routing state for a single agent (t-1783001114895), backing AgentDetail's
 * ModelRoutingPanel. Source of truth: config/model-routing.json resolved against
 * current cap state via lib/modelRouting.ts describeAgentRoute - no client-side
 * duplication of the resolution logic.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ agentId: string }> },
) {
  const { agentId } = await params;
  if (!/^[a-z]+$/.test(agentId)) {
    return Response.json({ error: "invalid agentId" }, { status: 400 });
  }
  try {
    const info = describeAgentRoute(agentId);
    return Response.json(info);
  } catch (err) {
    console.error("[api/agents/[agentId]/model-route] failed:", err);
    return Response.json({ error: "routing config unreadable" }, { status: 500 });
  }
}
