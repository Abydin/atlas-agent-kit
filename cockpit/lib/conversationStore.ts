import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { paths } from "@/lib/paths";

// The conversation store - Phase 1 of t-315 (docs/roundtable-conversation-capture-design.md).
// Mirrors the ledger/flight-recorder pattern: single append-only JSONL, folded
// by conversationId, "last meta wins". Captures cockpit-mediated conversational
// content (Round Table councils today; ask/direct chat in Phase 2). Dispatched-
// agent reasoning (tmux/agent path) never transits a cockpit request, so it is
// NOT and cannot be captured here - see the design doc's "biggest risk".
//
// Two record kinds share one file, distinguished by `kind`:
//   meta - conversation identity + status. Appended on first write, and again
//          (sealed) whenever the client renames/saves/ends - "last meta wins"
//          on fold, so re-appending a meta is how you edit it without a
//          read-modify-write race.
//   turn - one chat bubble. Appended per round, never mutated.

export const CONVERSATIONS_PATH = paths.conversations;

export type ConversationKind = "council" | "ask" | "direct";
export type ConversationStatus = "live" | "saved" | "ended";
export type ConversationRole = "convener" | "agent" | "synthesis" | "atlas" | "you";

export interface ConversationMetaRecord {
  kind: "meta";
  conversationId: string;
  type: ConversationKind;
  title: string;
  participants: string[];
  status: ConversationStatus;
  ts: string;
  updatedAt: string;
  createdBy: string;
}

export interface ConversationTurnRecord {
  kind: "turn";
  conversationId: string;
  turnId: string;
  role: ConversationRole;
  speaker: string;
  text: string;
  ts: string;
  round?: number;
}

export type ConversationRecord = ConversationMetaRecord | ConversationTurnRecord;

export interface FoldedConversation {
  conversationId: string;
  meta: ConversationMetaRecord;
  turns: ConversationTurnRecord[];
}

/** A stable-ish conversation id: time-ordered + a short random suffix, style of newDispatchId. */
export function newConversationId(): string {
  return `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A stable-ish turn id, unique even for turns appended in the same POST. */
export function newTurnId(salt: number): string {
  return `t-${Date.now()}-${salt}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Append one or more conversation records. Best-effort and NON-throwing (like
 * appendLedger): a failure to persist a round must never break the chat
 * itself. Returns true only if every record was written.
 */
export function appendConversation(records: ConversationRecord[]): boolean {
  if (records.length === 0) return true;
  try {
    mkdirSync(path.dirname(CONVERSATIONS_PATH), { recursive: true });
    const lines = records.map((r) => JSON.stringify(r)).join("\n") + "\n";
    appendFileSync(CONVERSATIONS_PATH, lines, "utf-8");
    return true;
  } catch {
    return false;
  }
}

function isMetaRecord(rec: unknown): rec is ConversationMetaRecord {
  return (
    typeof rec === "object" &&
    rec !== null &&
    (rec as { kind?: unknown }).kind === "meta" &&
    typeof (rec as { conversationId?: unknown }).conversationId === "string"
  );
}

function isTurnRecord(rec: unknown): rec is ConversationTurnRecord {
  return (
    typeof rec === "object" &&
    rec !== null &&
    (rec as { kind?: unknown }).kind === "turn" &&
    typeof (rec as { conversationId?: unknown }).conversationId === "string"
  );
}

/**
 * Read logs/conversations.jsonl and fold it by conversationId. Tolerant
 * reader: a malformed/torn line is skipped, never aborts the fold (same
 * contract as readDispatchHistory / the flight-recorder readers). Turns
 * within a conversation stay in file order (append order = chronological);
 * "last meta wins" so a later save/end record supersedes the original.
 */
export function foldConversations(): FoldedConversation[] {
  let raw: string;
  try {
    raw = readFileSync(CONVERSATIONS_PATH, "utf-8");
  } catch {
    return [];
  }

  const metas = new Map<string, ConversationMetaRecord>();
  const turnsById = new Map<string, ConversationTurnRecord[]>();

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (isMetaRecord(rec)) {
      metas.set(rec.conversationId, rec); // last meta wins - later write overwrites
    } else if (isTurnRecord(rec)) {
      const list = turnsById.get(rec.conversationId);
      if (list) list.push(rec);
      else turnsById.set(rec.conversationId, [rec]);
    }
  }

  const out: FoldedConversation[] = [];
  for (const [conversationId, meta] of metas) {
    out.push({ conversationId, meta, turns: turnsById.get(conversationId) ?? [] });
  }
  // Threads with turns but no meta (shouldn't happen - meta is always written
  // first - but a torn first write must not silently drop the turns) still
  // surface, with a minimal synthesized meta.
  for (const [conversationId, turns] of turnsById) {
    if (metas.has(conversationId)) continue;
    out.push({
      conversationId,
      meta: {
        kind: "meta",
        conversationId,
        type: "council",
        title: conversationId,
        participants: [],
        status: "live",
        ts: turns[0]?.ts ?? "",
        updatedAt: turns[turns.length - 1]?.ts ?? "",
        createdBy: "",
      },
      turns,
    });
  }

  return out;
}
