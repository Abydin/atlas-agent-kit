export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATE_URL = "http://127.0.0.1:8882/state";

export async function GET() {
  try {
    const r = await fetch(STATE_URL, { signal: AbortSignal.timeout(1000) });
    if (!r.ok) return Response.json({ phase: "idle", heard: "", reply: "" });
    return Response.json(await r.json());
  } catch {
    return Response.json({ phase: "idle", heard: "", reply: "" });
  }
}
