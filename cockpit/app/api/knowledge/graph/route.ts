import { execFileClean } from "@/lib/childEnv";
import { paths } from "@/lib/paths";
import type { GraphData, GraphNode, GraphEdge, NodeType, EdgeKind } from "@/lib/knowledgeGraph";

export { type GraphData, type GraphNode, type GraphEdge, type NodeType, type EdgeKind };

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execFileAsync = execFileClean;

// Slice 2: this route is a thin reader of knowledge.db. It used to
// readdirSync + readFileSync every memory dir on every GET (see git history
// for lib/knowledgeGraph.ts's retired builder) -- that full-directory scan
// is gone, along with the sliding-window MEMORY.md pseudo-edges it invented
// and the EAGAIN retry loop it needed to survive cloud-synced FileProvider races.
// knowledge.db is kept current by the com.atlas.knowledge-index launchd
// agent (WatchPaths + 900s backstop, see scripts/atlas_know.py), so a point
// query here is always reading data that is at most ~15 minutes stale, and
// touches no cloud-synced path at request time -- there is nothing left to race.
async function loadGraph(): Promise<GraphData> {
  const { stdout } = await execFileAsync(paths.atlasKnowPython, [paths.atlasKnow, "export-graph", "--json"], {
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(stdout) as GraphData;
}

export async function GET(): Promise<Response> {
  try {
    const graph = await loadGraph();
    return Response.json(graph);
  } catch (err) {
    console.error("knowledge/graph: export-graph failed:", err);
    return Response.json({ nodes: [], edges: [] } satisfies GraphData);
  }
}
