export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Kokoro (com.atlas.tts) - OpenAI-compatible. Proxied so the browser plays it
// same-origin (the cockpit is https via tailscale; Kokoro is http://127.0.0.1).
const TTS_URL = process.env.TTS_URL || "http://127.0.0.1:8880/v1/audio/speech";

export async function POST(req: Request) {
  let text = "";
  let voice = ""; // empty → the TTS server's default (Atlas = bm_daniel + signature FX)
  let agent = ""; // a pantheon agent name → that agent's voice + tempo + FX signature
  try {
    const b = await req.json();
    text = b.text ?? "";
    if (typeof b.voice === "string" && b.voice) voice = b.voice;
    if (typeof b.agent === "string" && b.agent) agent = b.agent;
  } catch {
    return new Response("bad-request", { status: 400 });
  }
  if (!text.trim()) return new Response("empty", { status: 400 });

  try {
    const payload: Record<string, unknown> = { model: "kokoro", input: text, response_format: "mp3" };
    if (voice) payload.voice = voice; // only override when a specific voice is requested
    if (agent) payload.agent = agent; // speak as a specific agent (voices.json signature)
    const r = await fetch(TTS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!r.ok || !r.body) return new Response("tts-failed", { status: 502 });
    return new Response(r.body, {
      headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" },
    });
  } catch {
    return new Response("tts-offline", { status: 502 });
  }
}
