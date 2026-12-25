// Pure grouping logic for the Conversations view (g-055). Kept separate from
// the component so it's independently testable - /api/conversations returns a
// flat, time-ordered list of you/atlas turns; this groups them into threads
// (by session id) the way a chat-app conversation list would.

export type ConversationTurn = {
  ts: string;
  session: string;
  role: string; // "you" | "atlas" | "convener" | "agent" | "synthesis"
  text: string;
  // Extended by t-315 (Phase 1): council turns carry the speaking agent's id
  // (or "convener"/"atlas") so a resumed Round Table can rebuild real bubbles.
  // Flight-recorder turns leave this unset - role alone ("you"/"atlas") is
  // enough for that source.
  speaker?: string;
  round?: number;
};

export type ConversationThread = {
  session: string;
  turns: ConversationTurn[];
  firstTs: string;
  lastTs: string;
  // Extended by t-315 (Phase 1): threads from the flight-recorder default to
  // "atlas" (existing you<->Atlas archive, untouched); threads folded from
  // logs/conversations.jsonl carry their real kind + display metadata.
  type?: "atlas" | "council" | "ask" | "direct";
  title?: string;
  participants?: string[];
  status?: "live" | "saved" | "ended";
};

/**
 * Group a flat, chronological turn list into per-session threads.
 * Turns within a thread stay in their original (chronological) order.
 * Threads are returned newest-activity-first, matching a chat inbox.
 * Turns with no session id are grouped under `session: ""` (still shown,
 * never dropped) so the count of threads always accounts for every turn.
 */
export function groupBySession(turns: ConversationTurn[]): ConversationThread[] {
  const bySession = new Map<string, ConversationTurn[]>();
  for (const turn of turns) {
    const key = turn.session ?? "";
    const list = bySession.get(key);
    if (list) list.push(turn);
    else bySession.set(key, [turn]);
  }

  const threads: ConversationThread[] = [];
  for (const [session, list] of bySession) {
    threads.push({
      session,
      turns: list,
      firstTs: list[0]?.ts ?? "",
      lastTs: list[list.length - 1]?.ts ?? "",
    });
  }

  threads.sort((a, b) => (a.lastTs < b.lastTs ? 1 : a.lastTs > b.lastTs ? -1 : 0));
  return threads;
}

// Minimal shape of a folded conversation (kept local instead of importing
// FoldedConversation from lib/conversationStore.ts, which pulls in node:fs -
// this module has no fs dependency and stays importable client-side).
export type FoldedConversationLike = {
  conversationId: string;
  meta: {
    type: "council" | "ask" | "direct";
    title: string;
    participants: string[];
    status: "live" | "saved" | "ended";
  };
  turns: { turnId: string; role: string; speaker: string; text: string; ts: string; round?: number }[];
};

/**
 * Convert folded logs/conversations.jsonl entries (council/ask/direct) into
 * the same ConversationThread shape groupBySession produces, so the
 * Conversations view can render both sources uniformly. Pure + testable -
 * extends the read side without touching groupBySession's you<->Atlas logic.
 */
export function foldedToThreads(folded: FoldedConversationLike[]): ConversationThread[] {
  const threads: ConversationThread[] = folded.map(({ conversationId, meta, turns }) => {
    const sorted = [...turns].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
    return {
      session: conversationId,
      turns: sorted.map((t) => ({
        ts: t.ts,
        session: conversationId,
        role: t.role,
        text: t.text,
        speaker: t.speaker,
        round: t.round,
      })),
      firstTs: sorted[0]?.ts ?? "",
      lastTs: sorted[sorted.length - 1]?.ts ?? "",
      type: meta.type,
      title: meta.title,
      participants: meta.participants,
      status: meta.status,
    };
  });
  threads.sort((a, b) => (a.lastTs < b.lastTs ? 1 : a.lastTs > b.lastTs ? -1 : 0));
  return threads;
}
