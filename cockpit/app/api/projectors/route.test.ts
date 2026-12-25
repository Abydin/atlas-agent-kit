import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  existsSync: vi.fn(() => true),
  mkdirSync: vi.fn(),
  renameSync: vi.fn(),
}));

vi.mock("@/lib/paths", () => ({
  paths: { projectors: "/fake/projectors.json" },
}));

import { readFileSync, writeFileSync } from "node:fs";

function mockStore(store: unknown) {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
    if (p === "/fake/projectors.json") return JSON.stringify(store);
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

function mockMissing() {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation(() => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

interface WrittenAnnotation { anchor?: { line?: number } }
interface WrittenSlide { id: string; ref: string; annotations?: WrittenAnnotation[] }
interface WrittenRoom { current: WrittenSlide | null; history: WrittenSlide[] }
interface WrittenStore { rooms: Record<string, WrittenRoom> }

/** Pull the JSON that was atomically written to the store (last write wins). */
function lastWrite(): WrittenStore {
  const calls = (writeFileSync as ReturnType<typeof vi.fn>).mock.calls;
  const storeWrite = calls.filter((c) => String(c[0]).includes("projectors.json"));
  const last = storeWrite[storeWrite.length - 1];
  return JSON.parse(last[1] as string) as WrittenStore;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/projectors", () => {
  it("returns empty default for an unknown room, no crash", async () => {
    mockMissing();
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/projectors?room=roundtable"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.current).toBeNull();
    expect(body.history).toEqual([]);
  });

  it("requires a room param", async () => {
    mockMissing();
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/projectors"));
    expect(res.status).toBe(400);
  });
});

describe("POST /api/projectors", () => {
  it("projects a slide and GET returns it as current", async () => {
    mockStore({ rooms: {} });
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/projectors", {
        method: "POST",
        body: JSON.stringify({
          room: "roundtable",
          type: "task",
          ref: "t-123",
          title: "Build the thing",
          snapshot: { id: "t-123" },
          projectedBy: "owner",
        }),
      })
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.current.ref).toBe("t-123");
    expect(body.current.type).toBe("task");

    const written = lastWrite();
    expect(written.rooms.roundtable.current?.ref).toBe("t-123");
    expect(written.rooms.roundtable.history).toHaveLength(1);
  });

  it("projecting twice keeps both in history, current is latest", async () => {
    mockStore({ rooms: {} });
    const { POST } = await import("./route");
    const post = (ref: string) =>
      POST(
        new Request("http://localhost/api/projectors", {
          method: "POST",
          body: JSON.stringify({
            room: "roundtable",
            type: "markdown",
            ref,
            title: ref,
            snapshot: ref,
            projectedBy: "owner",
          }),
        })
      );
    await post("first");
    // second POST must read the store state written by the first, so re-mock
    // readFileSync to return whatever was last written (simulates real disk)
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p === "/fake/projectors.json") return JSON.stringify(lastWrite());
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const res2 = await post("second");
    const body2 = await res2.json();
    expect(body2.current.ref).toBe("second");
    expect(body2.history).toHaveLength(2);
    expect(body2.history[0].ref).toBe("second");
  });

  it("dedups by ref: re-projecting the same task keeps ONE history entry, promoted", async () => {
    mockStore({ rooms: {} });
    const { POST } = await import("./route");
    const post = () =>
      POST(
        new Request("http://localhost/api/projectors", {
          method: "POST",
          body: JSON.stringify({ room: "roundtable", type: "task", ref: "t-316", title: "t-316", snapshot: { id: "t-316" }, projectedBy: "owner" }),
        })
      );
    await post();
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p === "/fake/projectors.json") return JSON.stringify(lastWrite());
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const res2 = await post();
    const body2 = await res2.json();
    expect(body2.history.filter((s: { ref: string }) => s.ref === "t-316")).toHaveLength(1);
  });

  it("does NOT dedup generic 'inline' code refs (two snippets stay separate)", async () => {
    mockStore({ rooms: {} });
    const { POST } = await import("./route");
    const post = (content: string) =>
      POST(
        new Request("http://localhost/api/projectors", {
          method: "POST",
          body: JSON.stringify({ room: "roundtable", type: "code", ref: "inline", title: "snippet", snapshot: { lang: "ts", content }, projectedBy: "hephaestus" }),
        })
      );
    await post("a");
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p === "/fake/projectors.json") return JSON.stringify(lastWrite());
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const res2 = await post("b");
    const body2 = await res2.json();
    expect(body2.history.filter((s: { ref: string }) => s.ref === "inline")).toHaveLength(2);
  });

  it("caps history at 12 entries per room", async () => {
    mockStore({ rooms: {} });
    const { POST } = await import("./route");
    for (let i = 0; i < 14; i++) {
      (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
        if (p === "/fake/projectors.json") {
          try {
            return JSON.stringify(lastWrite());
          } catch {
            return JSON.stringify({ rooms: {} });
          }
        }
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      });
      await POST(
        new Request("http://localhost/api/projectors", {
          method: "POST",
          body: JSON.stringify({
            room: "roundtable",
            type: "markdown",
            ref: `note-${i}`,
            title: `note-${i}`,
            snapshot: `note-${i}`,
            projectedBy: "owner",
          }),
        })
      );
    }
    const written = lastWrite();
    expect(written.rooms.roundtable.history).toHaveLength(12);
    expect(written.rooms.roundtable.history[0].ref).toBe("note-13");
  });

  it("malformed body returns 400 not 500", async () => {
    mockStore({ rooms: {} });
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/projectors", { method: "POST", body: "not json" })
    );
    expect(res.status).toBe(400);
  });

  it("missing required fields returns 400", async () => {
    mockStore({ rooms: {} });
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/projectors", {
        method: "POST",
        body: JSON.stringify({ room: "roundtable" }),
      })
    );
    expect(res.status).toBe(400);
  });
});

describe("PATCH /api/projectors", () => {
  it("clear sets current to null, history intact", async () => {
    mockStore({
      rooms: {
        roundtable: {
          current: { id: "s1", type: "markdown", ref: "a", title: "a", snapshot: "a", projectedBy: "owner", ts: 1 },
          history: [{ id: "s1", type: "markdown", ref: "a", title: "a", snapshot: "a", projectedBy: "owner", ts: 1 }],
        },
      },
    });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/projectors", {
        method: "PATCH",
        body: JSON.stringify({ room: "roundtable", action: "clear" }),
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.current).toBeNull();
    expect(body.history).toHaveLength(1);
  });

  it("select re-shows an old history entry without duplicating history", async () => {
    mockStore({
      rooms: {
        roundtable: {
          current: { id: "s2", type: "markdown", ref: "b", title: "b", snapshot: "b", projectedBy: "owner", ts: 2 },
          history: [
            { id: "s2", type: "markdown", ref: "b", title: "b", snapshot: "b", projectedBy: "owner", ts: 2 },
            { id: "s1", type: "markdown", ref: "a", title: "a", snapshot: "a", projectedBy: "owner", ts: 1 },
          ],
        },
      },
    });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/projectors", {
        method: "PATCH",
        body: JSON.stringify({ room: "roundtable", action: "select", slideId: "s1" }),
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.current.id).toBe("s1");
    expect(body.history).toHaveLength(2);
  });

  it("select with unknown slideId returns 404", async () => {
    mockStore({ rooms: { roundtable: { current: null, history: [] } } });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/projectors", {
        method: "PATCH",
        body: JSON.stringify({ room: "roundtable", action: "select", slideId: "nope" }),
      })
    );
    expect(res.status).toBe(404);
  });

  it("unknown room on clear is a no-op default, no crash", async () => {
    mockMissing();
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/projectors", {
        method: "PATCH",
        body: JSON.stringify({ room: "ghost-room", action: "clear" }),
      })
    );
    expect(res.status).toBe(200);
  });

  it("malformed body returns 400 not 500", async () => {
    mockStore({ rooms: {} });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/projectors", { method: "PATCH", body: "not json" })
    );
    expect(res.status).toBe(400);
  });

  it("appends an annotation to the current slide", async () => {
    mockStore({
      rooms: {
        rt: {
          current: { id: "s1", type: "code", ref: "x", title: "x", snapshot: null, annotations: [], projectedBy: "athena", ts: 1 },
          history: [{ id: "s1", type: "code", ref: "x", title: "x", snapshot: null, annotations: [], projectedBy: "athena", ts: 1 }],
        },
      },
    });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/projectors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room: "rt",
          action: "annotate",
          slideId: "s1",
          annotation: {
            id: "a1",
            tool: "ellipse",
            author: "athena",
            color: "#818cf8",
            anchor: { kind: "line", line: 42 },
            ts: 2,
          },
        }),
      })
    );
    expect(res.status).toBe(200);
    const written = lastWrite();
    expect(written.rooms.rt.current?.annotations).toHaveLength(1);
    expect(written.rooms.rt.current?.annotations?.[0].anchor?.line).toBe(42);
    expect(written.rooms.rt.history[0].annotations).toHaveLength(1);
  });

  it("clearAnnotations empties the matching slide's annotations", async () => {
    mockStore({
      rooms: {
        rt: {
          current: {
            id: "s1",
            type: "code",
            ref: "x",
            title: "x",
            snapshot: null,
            annotations: [{ id: "a1", tool: "pen", author: "athena", color: "#fff", ts: 1 }],
            projectedBy: "athena",
            ts: 1,
          },
          history: [
            {
              id: "s1",
              type: "code",
              ref: "x",
              title: "x",
              snapshot: null,
              annotations: [{ id: "a1", tool: "pen", author: "athena", color: "#fff", ts: 1 }],
              projectedBy: "athena",
              ts: 1,
            },
          ],
        },
      },
    });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/projectors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: "rt", action: "clearAnnotations", slideId: "s1" }),
      })
    );
    expect(res.status).toBe(200);
    const written = lastWrite();
    expect(written.rooms.rt.current?.annotations).toEqual([]);
    expect(written.rooms.rt.history[0].annotations).toEqual([]);
  });

  it("rejects an ephemeral annotation with 400", async () => {
    mockStore({
      rooms: {
        rt: {
          current: { id: "s1", type: "code", ref: "x", title: "x", snapshot: null, annotations: [], projectedBy: "athena", ts: 1 },
          history: [{ id: "s1", type: "code", ref: "x", title: "x", snapshot: null, annotations: [], projectedBy: "athena", ts: 1 }],
        },
      },
    });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/projectors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room: "rt",
          action: "annotate",
          slideId: "s1",
          annotation: { id: "a1", tool: "pen", author: "athena", color: "#fff", ts: 1, ephemeral: true },
        }),
      })
    );
    expect(res.status).toBe(400);
  });

  it("reset wipes current AND history", async () => {
    mockStore({
      rooms: {
        rt: {
          current: { id: "s1", type: "task", ref: "t-1", title: "t-1", snapshot: null, annotations: [], projectedBy: "owner", ts: 1 },
          history: [
            { id: "s1", type: "task", ref: "t-1", title: "t-1", snapshot: null, annotations: [], projectedBy: "owner", ts: 1 },
            { id: "s2", type: "task", ref: "t-2", title: "t-2", snapshot: null, annotations: [], projectedBy: "owner", ts: 2 },
          ],
        },
      },
    });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/projectors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: "rt", action: "reset" }),
      })
    );
    expect(res.status).toBe(200);
    const written = lastWrite();
    expect(written.rooms.rt.current).toBeNull();
    expect(written.rooms.rt.history).toEqual([]);
  });
});
