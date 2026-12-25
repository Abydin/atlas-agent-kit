import { NextRequest } from "next/server";
import { paths } from "@/lib/paths";
import { readJsonStore } from "@/lib/jsonStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Approval {
  id: string;
  agent: string;
  action: string;
  tag: string;
  status: string;
  createdAt: string;
  resolvedAt?: string;
}

interface Store {
  approvals: Approval[];
}

const LIMIT = 5;

// Recent approvals for an agent's detail view (g-036), read straight from
// data/approvals.json - the same store the Approvals room reads/writes
// (app/api/approvals/route.ts). Read-only here; never mutates the store.
// `agent` in the store is inconsistently cased ("hephaestus" vs "Prometheus"),
// so match case-insensitively rather than assuming a convention.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ agentId: string }> }
) {
  const { agentId } = await params;
  if (!/^[a-z]+$/.test(agentId)) {
    return Response.json({ approvals: [] }, { status: 400 });
  }
  const store = readJsonStore<Store>(paths.approvals, { approvals: [] });
  const mine = store.approvals
    .filter((a) => a.agent?.toLowerCase() === agentId)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    .slice(0, LIMIT);
  return Response.json({ approvals: mine });
}
