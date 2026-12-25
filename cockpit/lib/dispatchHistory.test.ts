import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
}));

vi.mock("@/lib/paths", () => ({
  paths: { dispatchLedger: "/fake/dispatch_ledger.jsonl" },
}));

import { readFileSync } from "node:fs";

function mockLedger(content: string) {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
    if (p === "/fake/dispatch_ledger.jsonl") return content;
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

describe("readDispatchHistory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns an empty result when the ledger file doesn't exist", async () => {
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const { readDispatchHistory } = await import("./dispatchHistory");
    const result = readDispatchHistory();
    expect(result).toEqual({ entries: [], totalLines: 0, malformedCount: 0, truncated: false });
  });

  it("parses well-formed lines newest-first", async () => {
    const lines = [
      JSON.stringify({ dispatchId: "d-1", taskId: "t-1", agent: "hephaestus", status: "open", ts: "2026-07-01T10:00:00.000Z", summary: "started" }),
      JSON.stringify({ dispatchId: "d-1", taskId: "t-1", agent: "hephaestus", status: "done", ts: "2026-07-01T12:00:00.000Z", summary: "finished" }),
      JSON.stringify({ dispatchId: "d-2", taskId: "t-2", agent: "athena", status: "open", ts: "2026-07-01T09:00:00.000Z", summary: "reviewing" }),
    ];
    mockLedger(lines.join("\n") + "\n");
    const { readDispatchHistory } = await import("./dispatchHistory");
    const result = readDispatchHistory();
    expect(result.malformedCount).toBe(0);
    expect(result.totalLines).toBe(3);
    expect(result.truncated).toBe(false);
    expect(result.entries).toHaveLength(3);
    // newest ts first
    expect(result.entries[0].dispatchId).toBe("d-1");
    expect(result.entries[0].status).toBe("done");
    expect(result.entries[2].dispatchId).toBe("d-2");
  });

  it("skips malformed lines (bad JSON or missing required fields) and counts them, without throwing", async () => {
    const lines = [
      JSON.stringify({ dispatchId: "d-1", agent: "hephaestus", status: "open", ts: "2026-07-01T10:00:00.000Z", summary: "ok" }),
      "{not valid json",
      JSON.stringify({ taskId: "t-2", status: "open" }), // missing dispatchId/agent
      "",
      JSON.stringify({ dispatchId: "d-2", agent: "athena", status: "done", ts: "2026-07-01T11:00:00.000Z", summary: "ok2" }),
    ];
    mockLedger(lines.join("\n"));
    const { readDispatchHistory } = await import("./dispatchHistory");
    const result = readDispatchHistory();
    expect(result.malformedCount).toBe(2);
    expect(result.entries).toHaveLength(2);
    expect(result.totalLines).toBe(4); // blank line filtered before parse attempt
  });

  it("caps the result at the given limit and reports truncated", async () => {
    const lines = Array.from({ length: 5 }, (_, i) =>
      JSON.stringify({
        dispatchId: `d-${i}`,
        taskId: `t-${i}`,
        agent: "hermes",
        status: "open",
        ts: `2026-07-01T0${i}:00:00.000Z`,
        summary: `entry ${i}`,
      })
    );
    mockLedger(lines.join("\n"));
    const { readDispatchHistory } = await import("./dispatchHistory");
    const result = readDispatchHistory(3);
    expect(result.entries).toHaveLength(3);
    expect(result.truncated).toBe(true);
    expect(result.totalLines).toBe(5);
    // still newest-first after truncation
    expect(result.entries[0].dispatchId).toBe("d-4");
  });

  it("handles an empty file", async () => {
    mockLedger("");
    const { readDispatchHistory } = await import("./dispatchHistory");
    const result = readDispatchHistory();
    expect(result).toEqual({ entries: [], totalLines: 0, malformedCount: 0, truncated: false });
  });
});
