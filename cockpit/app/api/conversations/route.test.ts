import { describe, it, expect, vi, beforeEach } from "vitest";

// t-315 Phase 1: this route gained POST (per-round append) + PATCH (seal/
// rename) alongside the pre-existing GET (flight-recorder you<->Atlas turns).
// GET now also merges in logs/conversations.jsonl (councils) via
// foldConversations/foldedToThreads, keeping the legacy `turns` key
// unchanged (atlas-only) so nothing that reads it today breaks.

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(() => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  }),
}));

const appendConversation = vi.fn(() => true);
const foldConversations = vi.fn(() => [] as unknown[]);
let turnIdCounter = 0;

vi.mock("@/lib/conversationStore", () => ({
  appendConversation: (...args: unknown[]) => appendConversation(...args),
  foldConversations: () => foldConversations(),
  newTurnId: () => `t-fixed-${turnIdCounter++}`,
}));

vi.mock("@/lib/paths", () => ({
  paths: { flightRecorder: "/fake/flight_recorder.jsonl", conversations: "/fake/conversations.jsonl" },
}));

import { GET, POST, PATCH } from "./route";

function post(body: unknown) {
  return POST(new Request("http://localhost/api/conversations", { method: "POST", body: JSON.stringify(body) }));
}
function patch(body: unknown) {
  return PATCH(new Request("http://localhost/api/conversations", { method: "PATCH", body: JSON.stringify(body) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  appendConversation.mockReturnValue(true);
  foldConversations.mockReturnValue([]);
  turnIdCounter = 0;
});

describe("GET /api/conversations", () => {
  it("returns empty threads/turns when neither source has data", async () => {
    const res = await GET(new Request("http://localhost/api/conversations"));
    const body = await res.json();
    expect(body.threads).toEqual([]);
    expect(body.turns).toEqual([]);
  });

  it("merges council threads from the store alongside the (empty) atlas turns", async () => {
    foldConversations.mockReturnValue([
      {
        conversationId: "c-1",
        meta: { type: "council", title: "A council", participants: ["athena"], status: "live" },
        turns: [
          { turnId: "t-1", role: "convener", speaker: "convener", text: "hi", ts: "2026-07-11T10:00:00Z" },
        ],
      },
    ]);
    const res = await GET(new Request("http://localhost/api/conversations"));
    const body = await res.json();
    expect(body.threads).toHaveLength(1);
    expect(body.threads[0].type).toBe("council");
    expect(body.threads[0].title).toBe("A council");
    expect(body.turns).toEqual([]); // legacy key stays atlas-only
  });

  it("GET ?id= returns a 404 for an unknown conversation", async () => {
    foldConversations.mockReturnValue([]);
    const res = await GET(new Request("http://localhost/api/conversations?id=nope"));
    expect(res.status).toBe(404);
  });

  it("GET ?id= returns the single folded thread by conversationId", async () => {
    foldConversations.mockReturnValue([
      {
        conversationId: "c-1",
        meta: { type: "council", title: "A council", participants: ["athena"], status: "live" },
        turns: [{ turnId: "t-1", role: "convener", speaker: "convener", text: "hi", ts: "2026-07-11T10:00:00Z" }],
      },
      {
        conversationId: "c-2",
        meta: { type: "council", title: "Other", participants: [], status: "live" },
        turns: [],
      },
    ]);
    const res = await GET(new Request("http://localhost/api/conversations?id=c-1"));
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.thread.session).toBe("c-1");
    expect(body.thread.title).toBe("A council");
  });
});

describe("POST /api/conversations", () => {
  it("400s when required fields are missing", async () => {
    const res = await post({ conversationId: "c-1" });
    expect(res.status).toBe(400);
    expect(appendConversation).not.toHaveBeenCalled();
  });

  it("appends a meta record on the first call for a conversation", async () => {
    const res = await post({
      conversationId: "c-1",
      type: "council",
      meta: { title: "My council", participants: ["athena", "hephaestus"] },
      turns: [{ role: "convener", speaker: "convener", text: "hi", round: 1 }],
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(appendConversation).toHaveBeenCalledTimes(1);
    const records = appendConversation.mock.calls[0][0] as unknown as { kind: string }[];
    expect(records[0].kind).toBe("meta");
    expect(records[1].kind).toBe("turn");
  });

  it("omits meta on subsequent calls (no meta in body)", async () => {
    const res = await post({
      conversationId: "c-1",
      type: "council",
      turns: [{ role: "agent", speaker: "athena", text: "reply", round: 2 }],
    });
    expect(res.status).toBe(200);
    const records = appendConversation.mock.calls[0][0] as unknown as { kind: string }[];
    expect(records.every((r) => r.kind === "turn")).toBe(true);
  });

  it("is best-effort: a store write failure still returns 200 with saved:false, never throws", async () => {
    appendConversation.mockReturnValue(false);
    const res = await post({
      conversationId: "c-1",
      type: "council",
      turns: [{ role: "convener", speaker: "convener", text: "hi", round: 1 }],
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.saved).toBe(false);
  });
});

describe("PATCH /api/conversations", () => {
  it("404s when the conversation doesn't exist yet", async () => {
    foldConversations.mockReturnValue([]);
    const res = await patch({ conversationId: "c-1", action: "save", title: "Renamed" });
    expect(res.status).toBe(404);
    expect(appendConversation).not.toHaveBeenCalled();
  });

  it("seals with a new meta record carrying the requested title/status", async () => {
    foldConversations.mockReturnValue([
      {
        conversationId: "c-1",
        meta: {
          kind: "meta", conversationId: "c-1", type: "council", title: "Old title",
          participants: ["athena"], status: "live", ts: "t0", updatedAt: "t0", createdBy: "owner",
        },
        turns: [],
      },
    ]);
    const res = await patch({ conversationId: "c-1", action: "save", title: "New title" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.meta.title).toBe("New title");
    expect(body.meta.status).toBe("saved");
    expect(body.meta.participants).toEqual(["athena"]); // carried over, not clobbered
  });

  it("supports resume: action save + explicit status override flips ended/saved back to live", async () => {
    foldConversations.mockReturnValue([
      {
        conversationId: "c-1",
        meta: {
          kind: "meta", conversationId: "c-1", type: "council", title: "Old title",
          participants: [], status: "saved", ts: "t0", updatedAt: "t0", createdBy: "owner",
        },
        turns: [],
      },
    ]);
    const res = await patch({ conversationId: "c-1", action: "save", status: "live" });
    const body = await res.json();
    expect(body.meta.status).toBe("live");
    expect(body.meta.title).toBe("Old title"); // no title override -> unchanged
  });
});
