import { readFileSync } from "node:fs";
import { paths } from "@/lib/paths";
import { groupBySession, foldedToThreads, type ConversationTurn } from "@/lib/conversations";
import {
  appendConversation,
  foldConversations,
  newTurnId,
  type ConversationKind,
  type ConversationMetaRecord,
  type ConversationRecord,
  type ConversationRole,
  type ConversationStatus,
  type ConversationTurnRecord,
} from "@/lib/conversationStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The conversation ARCHIVE. Two sources, merged into one thread shape (t-315
// Phase 1, docs/roundtable-conversation-capture-design.md §"Conversations
// merge"):
//   Source 1 (unchanged): flight_recorder.jsonl you<->Atlas turns, grouped by
//     session -> type:"atlas" threads. This is the ONLY source of the legacy
//     flat `turns` array, kept for backward compat.
//   Source 2 (new): logs/conversations.jsonl folded by conversationId ->
//     type:"council"|"ask"|"direct" threads (Round Table councils today).
function readAtlasTurns(): ConversationTurn[] {
  let raw = "";
  try {
    raw = readFileSync(paths.flightRecorder, "utf-8");
  } catch {
    return [];
  }
  const turns: ConversationTurn[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    if (d.kind === "you" || d.kind === "atlas") {
      turns.push({
        ts: typeof d.ts === "string" ? d.ts : "",
        session: typeof d.session === "string" ? d.session : "",
        role: d.kind as string,
        text: typeof d.summary === "string" ? d.summary : "",
      });
    }
  }
  return turns.slice(-400);
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get("id");

  const folded = foldConversations();

  if (id) {
    const one = folded.find((f) => f.conversationId === id);
    if (!one) return Response.json({ ok: false, error: "not found" }, { status: 404 });
    const [thread] = foldedToThreads([one]);
    return Response.json({ ok: true, thread });
  }

  const turns = readAtlasTurns();
  const atlasThreads = groupBySession(turns).map((t) => ({ ...t, type: "atlas" as const }));
  const storeThreads = foldedToThreads(folded);
  const threads = [...atlasThreads, ...storeThreads].sort((a, b) =>
    a.lastTs < b.lastTs ? 1 : a.lastTs > b.lastTs ? -1 : 0,
  );

  // `turns` kept for backward compat (atlas-only, unchanged shape/source).
  return Response.json({ threads, turns });
}

interface PostBody {
  conversationId: string;
  type: ConversationKind;
  meta?: { title: string; participants: string[]; createdBy?: string };
  turns: { role: ConversationRole; speaker: string; text: string; round?: number }[];
}

// POST - append a round's turns (best-effort, non-throwing like appendLedger:
// a save failure must never break the chat itself). First call for a
// conversationId includes `meta` so the thread has an identity from turn one.
export async function POST(req: Request) {
  let body: PostBody;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, saved: false, error: "invalid json" }, { status: 400 });
  }

  if (!body.conversationId || !body.type || !Array.isArray(body.turns)) {
    return Response.json({ ok: false, saved: false, error: "missing conversationId/type/turns" }, { status: 400 });
  }

  const now = new Date().toISOString();
  const records: ConversationRecord[] = [];

  if (body.meta) {
    const metaRec: ConversationMetaRecord = {
      kind: "meta",
      conversationId: body.conversationId,
      type: body.type,
      title: body.meta.title || body.conversationId,
      participants: body.meta.participants ?? [],
      status: "live",
      ts: now,
      updatedAt: now,
      createdBy: body.meta.createdBy ?? "owner",
    };
    records.push(metaRec);
  }

  body.turns.forEach((t, i) => {
    const turnRec: ConversationTurnRecord = {
      kind: "turn",
      conversationId: body.conversationId,
      turnId: newTurnId(i),
      role: t.role,
      speaker: t.speaker,
      text: t.text,
      ts: now,
      ...(typeof t.round === "number" ? { round: t.round } : {}),
    };
    records.push(turnRec);
  });

  const saved = appendConversation(records);
  return Response.json({ ok: saved, saved });
}

interface PatchBody {
  conversationId: string;
  action: "save" | "end";
  title?: string;
  status?: ConversationStatus;
}

// PATCH - seal/rename a conversation. Appends a fresh meta record ("last meta
// wins" on fold) built from the current folded meta + the requested
// overrides, so this never races a concurrent turn append.
export async function PATCH(req: Request) {
  let body: PatchBody;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  if (!body.conversationId || !body.action) {
    return Response.json({ ok: false, error: "missing conversationId/action" }, { status: 400 });
  }

  const existing = foldConversations().find((f) => f.conversationId === body.conversationId);
  if (!existing) {
    return Response.json({ ok: false, error: "conversation not found" }, { status: 404 });
  }

  const status: ConversationStatus =
    body.status ?? (body.action === "end" ? "ended" : "saved");

  const metaRec: ConversationMetaRecord = {
    ...existing.meta,
    title: body.title ?? existing.meta.title,
    status,
    updatedAt: new Date().toISOString(),
  };

  const saved = appendConversation([metaRec]);
  return Response.json({ ok: saved, saved, meta: metaRec });
}
