import { registerSession } from "@/lib/sessions";
import { runRound, type RoundEvent } from "@/lib/roundtableStream";
import type { TopicSource } from "@/lib/roundtableContext";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Heartbeat cadence (design section "heartbeat"): proves stream liveness during a long
 * perform wait (up to ~175s) so the client never mistakes a quiet-but-alive round for a
 * dead connection. */
const HEARTBEAT_MS = 15_000;

/**
 * Drives runRound end-to-end and pipes every emitted RoundEvent to the NDJSON writer as
 * one JSON object per \n-terminated line, plus a periodic heartbeat. Never throws - all
 * failure paths (a write rejection, an aborted client, a thrown round) resolve into a
 * clean, exactly-once writer.close().
 */
async function runAndPipe(
  params: Parameters<typeof runRound>[0],
  writer: WritableStreamDefaultWriter<Uint8Array>,
  reqSignal: AbortSignal,
): Promise<void> {
  const enc = new TextEncoder();
  let closed = false;
  let aborted = false;

  // A rejected writer.write() (client gone) and a client-initiated abort both fold into
  // the SAME signal, so runRound only ever has to check one thing (signal.aborted)
  // before opening a new metered Claude call.
  const controller = new AbortController();
  const onReqAbort = () => controller.abort();
  reqSignal.addEventListener("abort", onReqAbort);

  const emit = async (evt: RoundEvent) => {
    // Guard: a late heartbeat (or any straggling emit) can never write after close.
    if (closed || aborted) return;
    try {
      await writer.write(enc.encode(`${JSON.stringify(evt)}\n`));
    } catch {
      aborted = true;
      controller.abort();
    }
  };

  const heartbeat = setInterval(() => {
    void emit({ type: "heartbeat", ts: Date.now() });
  }, HEARTBEAT_MS);

  try {
    await runRound({ ...params, signal: controller.signal }, emit);
  } finally {
    clearInterval(heartbeat);
    reqSignal.removeEventListener("abort", onReqAbort);
    if (!closed) {
      closed = true;
      try {
        await writer.close();
      } catch {
        // client already gone - nothing left to close for
      }
    }
  }
}

export async function POST(req: Request) {
  let body: {
    topic?: string;
    participants?: string[];
    lastSpeakers?: string[];
    firstRound?: boolean;
    topicSource?: TopicSource;
    projectContext?: string;
  };

  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "bad-request" }, { status: 400 });
  }

  const topic = body.topic?.trim();
  if (!topic) {
    return Response.json({ ok: false, error: "topic is required" }, { status: 400 });
  }
  const participants = (body.participants ?? []).map((p) => p.toLowerCase().trim()).filter(Boolean);
  if (participants.length === 0) {
    return Response.json({ ok: false, error: "participants is required" }, { status: 400 });
  }

  try {
    registerSession({
      id: "roundtable",
      kind: "roundtable",
      label: "Round Table",
      tmuxName: null,
      mode: "watch",
      createdAt: Date.now(),
      lastActivity: Date.now(),
    });
  } catch {}

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  // Intentionally NOT awaited: the round runs in the background while the streamed
  // Response returns immediately so the client can start reading turns as they land.
  void runAndPipe(
    {
      topic,
      participants,
      lastSpeakers: body.lastSpeakers ?? [],
      firstRound: body.firstRound ?? false,
      topicSource: body.topicSource,
      projectContext: body.projectContext,
    },
    writer,
    req.signal,
  );

  return new Response(readable, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
