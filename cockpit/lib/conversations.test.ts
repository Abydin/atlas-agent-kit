import { describe, it, expect } from "vitest";
import { groupBySession, foldedToThreads, type ConversationTurn, type FoldedConversationLike } from "./conversations";

function turn(over: Partial<ConversationTurn>): ConversationTurn {
  return { ts: "", session: "", role: "you", text: "", ...over };
}

describe("groupBySession", () => {
  it("returns an empty array for no turns", () => {
    expect(groupBySession([])).toEqual([]);
  });

  it("groups turns by session id, preserving chronological order within a thread", () => {
    const turns = [
      turn({ ts: "2026-07-01T10:00:00Z", session: "s1", role: "you", text: "hi" }),
      turn({ ts: "2026-07-01T10:00:05Z", session: "s1", role: "atlas", text: "hello" }),
      turn({ ts: "2026-07-01T09:00:00Z", session: "s2", role: "you", text: "earlier session" }),
    ];
    const threads = groupBySession(turns);
    expect(threads).toHaveLength(2);
    const s1 = threads.find((t) => t.session === "s1")!;
    expect(s1.turns.map((t) => t.text)).toEqual(["hi", "hello"]);
  });

  it("orders threads newest-activity-first by lastTs", () => {
    const turns = [
      turn({ ts: "2026-07-01T08:00:00Z", session: "old", role: "you", text: "old thread" }),
      turn({ ts: "2026-07-02T08:00:00Z", session: "new", role: "you", text: "new thread" }),
    ];
    const threads = groupBySession(turns);
    expect(threads.map((t) => t.session)).toEqual(["new", "old"]);
  });

  it("sets firstTs/lastTs from the first and last turn in the thread", () => {
    const turns = [
      turn({ ts: "2026-07-01T10:00:00Z", session: "s1", text: "a" }),
      turn({ ts: "2026-07-01T10:05:00Z", session: "s1", text: "b" }),
      turn({ ts: "2026-07-01T10:10:00Z", session: "s1", text: "c" }),
    ];
    const [thread] = groupBySession(turns);
    expect(thread.firstTs).toBe("2026-07-01T10:00:00Z");
    expect(thread.lastTs).toBe("2026-07-01T10:10:00Z");
  });

  it("groups turns with a missing session id together instead of dropping them", () => {
    const turns = [
      turn({ ts: "2026-07-01T10:00:00Z", session: "", text: "no session a" }),
      turn({ ts: "2026-07-01T10:01:00Z", session: "", text: "no session b" }),
    ];
    const threads = groupBySession(turns);
    expect(threads).toHaveLength(1);
    expect(threads[0].turns).toHaveLength(2);
  });
});

function foldedCouncil(over: Partial<FoldedConversationLike>): FoldedConversationLike {
  return {
    conversationId: "c-1",
    meta: { type: "council", title: "A council", participants: ["athena"], status: "live" },
    turns: [],
    ...over,
  };
}

describe("foldedToThreads", () => {
  it("returns an empty array for no folded conversations", () => {
    expect(foldedToThreads([])).toEqual([]);
  });

  it("maps a folded council conversation into a ConversationThread carrying type/title/status", () => {
    const folded = [
      foldedCouncil({
        conversationId: "c-1",
        turns: [
          { turnId: "t-1", role: "convener", speaker: "convener", text: "hi", ts: "2026-07-11T10:00:00Z" },
          { turnId: "t-2", role: "agent", speaker: "athena", text: "reply", ts: "2026-07-11T10:00:05Z", round: 1 },
        ],
      }),
    ];
    const [thread] = foldedToThreads(folded);
    expect(thread.session).toBe("c-1");
    expect(thread.type).toBe("council");
    expect(thread.title).toBe("A council");
    expect(thread.status).toBe("live");
    expect(thread.participants).toEqual(["athena"]);
    expect(thread.turns.map((t) => t.text)).toEqual(["hi", "reply"]);
    expect(thread.turns[1].speaker).toBe("athena");
  });

  it("sorts turns within a thread chronologically regardless of input order", () => {
    const folded = [
      foldedCouncil({
        turns: [
          { turnId: "t-2", role: "agent", speaker: "athena", text: "second", ts: "2026-07-11T10:01:00Z" },
          { turnId: "t-1", role: "convener", speaker: "convener", text: "first", ts: "2026-07-11T10:00:00Z" },
        ],
      }),
    ];
    const [thread] = foldedToThreads(folded);
    expect(thread.turns.map((t) => t.text)).toEqual(["first", "second"]);
  });

  it("orders multiple threads newest-activity-first", () => {
    const folded = [
      foldedCouncil({ conversationId: "old", turns: [{ turnId: "t-1", role: "convener", speaker: "convener", text: "a", ts: "2026-07-01T00:00:00Z" }] }),
      foldedCouncil({ conversationId: "new", turns: [{ turnId: "t-1", role: "convener", speaker: "convener", text: "b", ts: "2026-07-10T00:00:00Z" }] }),
    ];
    const threads = foldedToThreads(folded);
    expect(threads.map((t) => t.session)).toEqual(["new", "old"]);
  });
});
