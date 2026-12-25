import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  mkdirSync: vi.fn(),
}));

vi.mock("@/lib/paths", () => ({
  paths: { conversations: "/fake/conversations.jsonl" },
}));

import { readFileSync, appendFileSync, mkdirSync } from "node:fs";

function mockStore(content: string) {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
    if (p === "/fake/conversations.jsonl") return content;
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

describe("conversationStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("newConversationId", () => {
    it("mints a c-<epochms>-<rand6> style id", async () => {
      const { newConversationId } = await import("./conversationStore");
      const id = newConversationId();
      expect(id).toMatch(/^c-\d+-[a-z0-9]+$/);
    });
  });

  describe("appendConversation", () => {
    it("is a no-op success for an empty record list", async () => {
      const { appendConversation } = await import("./conversationStore");
      expect(appendConversation([])).toBe(true);
      expect(appendFileSync).not.toHaveBeenCalled();
    });

    it("writes one JSON line per record and ensures the dir exists", async () => {
      const { appendConversation } = await import("./conversationStore");
      const ok = appendConversation([
        {
          kind: "meta",
          conversationId: "c-1",
          type: "council",
          title: "t",
          participants: ["athena"],
          status: "live",
          ts: "2026-07-11T00:00:00Z",
          updatedAt: "2026-07-11T00:00:00Z",
          createdBy: "owner",
        },
      ]);
      expect(ok).toBe(true);
      expect(mkdirSync).toHaveBeenCalled();
      expect(appendFileSync).toHaveBeenCalledTimes(1);
      const [, written] = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(written.trim().split("\n")).toHaveLength(1);
    });

    it("is non-throwing and returns false when the write fails", async () => {
      (appendFileSync as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error("disk full");
      });
      const { appendConversation } = await import("./conversationStore");
      const ok = appendConversation([
        {
          kind: "turn",
          conversationId: "c-1",
          turnId: "t-1",
          role: "convener",
          speaker: "convener",
          text: "hi",
          ts: "2026-07-11T00:00:00Z",
        },
      ]);
      expect(ok).toBe(false);
    });
  });

  describe("foldConversations", () => {
    it("returns an empty array when the store file doesn't exist", async () => {
      (readFileSync as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      });
      const { foldConversations } = await import("./conversationStore");
      expect(foldConversations()).toEqual([]);
    });

    it("folds meta+turns by conversationId, last meta wins", async () => {
      const lines = [
        JSON.stringify({
          kind: "meta", conversationId: "c-1", type: "council", title: "First title",
          participants: ["athena"], status: "live", ts: "t0", updatedAt: "t0", createdBy: "owner",
        }),
        JSON.stringify({
          kind: "turn", conversationId: "c-1", turnId: "t-1", role: "convener",
          speaker: "convener", text: "hello", ts: "t1", round: 1,
        }),
        JSON.stringify({
          kind: "turn", conversationId: "c-1", turnId: "t-2", role: "agent",
          speaker: "athena", text: "reply", ts: "t2", round: 1,
        }),
        JSON.stringify({
          kind: "meta", conversationId: "c-1", type: "council", title: "Saved title",
          participants: ["athena"], status: "saved", ts: "t0", updatedAt: "t3", createdBy: "owner",
        }),
      ];
      mockStore(lines.join("\n") + "\n");
      const { foldConversations } = await import("./conversationStore");
      const folded = foldConversations();
      expect(folded).toHaveLength(1);
      expect(folded[0].meta.title).toBe("Saved title");
      expect(folded[0].meta.status).toBe("saved");
      expect(folded[0].turns.map((t) => t.text)).toEqual(["hello", "reply"]);
    });

    it("tolerates a corrupted line without dropping the rest of the file", async () => {
      const lines = [
        JSON.stringify({
          kind: "meta", conversationId: "c-1", type: "council", title: "x",
          participants: [], status: "live", ts: "t0", updatedAt: "t0", createdBy: "owner",
        }),
        "{ this is not valid json",
        JSON.stringify({
          kind: "turn", conversationId: "c-1", turnId: "t-1", role: "convener",
          speaker: "convener", text: "still here", ts: "t1",
        }),
      ];
      mockStore(lines.join("\n") + "\n");
      const { foldConversations } = await import("./conversationStore");
      const folded = foldConversations();
      expect(folded).toHaveLength(1);
      expect(folded[0].turns).toHaveLength(1);
      expect(folded[0].turns[0].text).toBe("still here");
    });

    it("keeps separate conversations separate", async () => {
      const lines = [
        JSON.stringify({
          kind: "meta", conversationId: "c-1", type: "council", title: "one",
          participants: [], status: "live", ts: "t0", updatedAt: "t0", createdBy: "owner",
        }),
        JSON.stringify({
          kind: "meta", conversationId: "c-2", type: "ask", title: "two",
          participants: [], status: "live", ts: "t0", updatedAt: "t0", createdBy: "owner",
        }),
      ];
      mockStore(lines.join("\n") + "\n");
      const { foldConversations } = await import("./conversationStore");
      const folded = foldConversations();
      expect(folded.map((f) => f.conversationId).sort()).toEqual(["c-1", "c-2"]);
    });

    it("still surfaces turns whose meta record was lost (torn first write)", async () => {
      const lines = [
        JSON.stringify({
          kind: "turn", conversationId: "c-orphan", turnId: "t-1", role: "convener",
          speaker: "convener", text: "orphaned turn", ts: "t1",
        }),
      ];
      mockStore(lines.join("\n") + "\n");
      const { foldConversations } = await import("./conversationStore");
      const folded = foldConversations();
      expect(folded).toHaveLength(1);
      expect(folded[0].meta.conversationId).toBe("c-orphan");
      expect(folded[0].turns).toHaveLength(1);
    });
  });
});
