import { buildFleetTree } from "@/lib/fleetTree";
import { listShells, getMonitorRows } from "@/lib/fleetExtras";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const tree = buildFleetTree(Date.now());
  const [shells, monitors] = await Promise.all([listShells(), getMonitorRows()]);
  return Response.json({ ...tree, shells, monitors });
}
