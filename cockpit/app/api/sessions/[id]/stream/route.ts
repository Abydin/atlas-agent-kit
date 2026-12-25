import { capturePane } from "@/lib/bridge";
import { listReconciled } from "@/lib/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const rec = (await listReconciled()).find((s) => s.id === id);
  if (!rec) return Response.json({ error: "session not found" }, { status: 404 });
  if (rec.status === "reaped" || !rec.tmuxName) {
    return Response.json({ id, alive: false, lines: "" });
  }
  try {
    const lines = await capturePane(500, rec.tmuxName);
    return Response.json({ id, alive: true, lines });
  } catch (e) {
    console.error("[api/sessions/stream] failed:", e);
    return Response.json({ id, alive: false, lines: "" });
  }
}
