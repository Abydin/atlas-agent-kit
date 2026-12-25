export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// local faster-whisper (com.atlas.stt). Proxied so the browser posts mic audio
// same-origin; we forward the raw audio body to the STT server and return the text.
const STT_URL = process.env.STT_URL || "http://127.0.0.1:8881/v1/audio/transcriptions";

export async function POST(req: Request) {
  const body = await req.arrayBuffer();
  if (!body.byteLength) return Response.json({ text: "", error: "empty" }, { status: 400 });
  try {
    const r = await fetch(STT_URL, {
      method: "POST",
      headers: { "Content-Type": req.headers.get("content-type") || "audio/webm" },
      body,
    });
    if (!r.ok) return Response.json({ text: "", error: "stt-failed" }, { status: 502 });
    const d = await r.json();
    return Response.json({ text: d.text || "" });
  } catch {
    return Response.json({ text: "", error: "stt-offline" }, { status: 502 });
  }
}

// lets the Voice view detect whether local STT is available (to show the toggle)
export async function GET() {
  try {
    const r = await fetch(STT_URL.replace("/v1/audio/transcriptions", "/health"), {
      signal: AbortSignal.timeout(1500),
    });
    return Response.json({ available: r.ok });
  } catch {
    return Response.json({ available: false });
  }
}
