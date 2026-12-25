import { readFileSync } from "node:fs";
import path from "node:path";
import { paths } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The real per-dispatch deliverable - what the agent actually answered/produced -
// lives in logs/agent_results/<dispatchId>.json. The ledger (dispatch_ledger.jsonl)
// only carries a truncated summary line for the board; this route surfaces the
// full result so Reports can close the loop per the agents-close-and-report contract.
export async function GET(_req: Request, { params }: { params: Promise<{ dispatchId: string }> }) {
  const { dispatchId } = await params;

  // Guard against path traversal - dispatch IDs are generated as d-<ts>-<rand>.
  if (!dispatchId || !/^[\w.-]+$/.test(dispatchId)) {
    return Response.json({ error: "invalid dispatchId" }, { status: 400 });
  }

  const file = path.join(paths.agentResults, `${dispatchId}.json`);
  try {
    const raw = readFileSync(file, "utf-8");
    const data = JSON.parse(raw);
    return Response.json({ found: true, result: data });
  } catch {
    return Response.json({ found: false, result: null }, { status: 200 });
  }
}
