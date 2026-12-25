import { describeAgentRoute, readModelRoutingTable } from "@/lib/modelRouting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Bulk live routing state for every agent (g-025): ModelsView's per-agent
 * "Fallback chain" table previously read data/models-catalog.json
 * pantheon_recommendations, a separately-maintained file that had already
 * drifted from config/model-routing.json (the real source consumed at spawn
 * time - see lib/modelRouting.ts). This route exposes describeAgentRoute() for
 * every agent in the routing table so the UI can show the agent's *actual*
 * normal/capped/effective model, matching the single-agent panel at
 * /api/agents/[agentId]/model-route.
 */
export async function GET() {
  try {
    const table = readModelRoutingTable();
    const routes = Object.fromEntries(
      Object.keys(table.agents).map((agentId) => [agentId, describeAgentRoute(agentId, { table })]),
    );
    return Response.json({ routes });
  } catch (err) {
    console.error("[api/models/routing] failed:", err);
    return Response.json({ error: "routing config unreadable" }, { status: 500 });
  }
}
