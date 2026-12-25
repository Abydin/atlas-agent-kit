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

describe("GET /api/reports/dispatches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns newest-first entries for a well-formed ledger", async () => {
    mockLedger(
      [
        JSON.stringify({ dispatchId: "d-1", taskId: "t-1", agent: "hephaestus", status: "open", ts: "2026-07-01T10:00:00.000Z", summary: "started" }),
        JSON.stringify({ dispatchId: "d-2", taskId: "t-2", agent: "athena", status: "done", ts: "2026-07-01T11:00:00.000Z", summary: "reviewed" }),
      ].join("\n")
    );
    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entries).toHaveLength(2);
    expect(body.entries[0].dispatchId).toBe("d-2");
    expect(body.malformedCount).toBe(0);
    expect(body.truncated).toBe(false);
  });

  it("does not 500 on a malformed line - skips it and reports the count", async () => {
    mockLedger(
      [
        JSON.stringify({ dispatchId: "d-1", agent: "hermes", status: "open", ts: "2026-07-01T10:00:00.000Z", summary: "ok" }),
        "{this is not json",
      ].join("\n")
    );
    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entries).toHaveLength(1);
    expect(body.malformedCount).toBe(1);
  });

  it("returns an empty entries array when the ledger file doesn't exist", async () => {
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entries).toEqual([]);
    expect(body.totalLines).toBe(0);
  });
});
