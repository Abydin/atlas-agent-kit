import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  mkdirSync: vi.fn(),
}));

vi.mock("@/lib/paths", () => ({
  paths: { reports: "/fake/reports.jsonl" },
}));

import { readFileSync, appendFileSync, mkdirSync } from "node:fs";

function mockReportsFile(content: string | null) {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
    if (p === "/fake/reports.jsonl") {
      if (content === null) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return content;
    }
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

function baseReport(overrides: Record<string, unknown> = {}) {
  return {
    id: "r-1",
    taskId: "t-1",
    dispatchId: "d-1",
    agent: "hephaestus",
    title: "Built the thing",
    category: "build",
    kind: "markdown",
    status: "done",
    date: "2026-07-06T10:00:00.000Z",
    excerpt: "Shipped the thing.",
    ...overrides,
  };
}

describe("newReportId", () => {
  it("mints an r-<ms>-<rand> id", async () => {
    const { newReportId } = await import("./reports");
    const id = newReportId();
    expect(id).toMatch(/^r-\d+-[a-z0-9]+$/);
  });
});

describe("appendReport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("appends a valid record as one JSON line and returns true", async () => {
    const { appendReport } = await import("./reports");
    const rec = baseReport();
    const ok = appendReport(rec as never);
    expect(ok).toBe(true);
    expect(mkdirSync).toHaveBeenCalledWith("/fake", { recursive: true });
    expect(appendFileSync).toHaveBeenCalledTimes(1);
    const [filePath, written] = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(filePath).toBe("/fake/reports.jsonl");
    expect(JSON.parse((written as string).trim())).toEqual(rec);
  });

  it("rejects a record missing required fields, without writing", async () => {
    const { appendReport } = await import("./reports");
    const rec = baseReport({ title: undefined });
    delete (rec as Record<string, unknown>).title;
    const ok = appendReport(rec as never);
    expect(ok).toBe(false);
    expect(appendFileSync).not.toHaveBeenCalled();
  });

  it("rejects an invalid category/kind/status", async () => {
    const { appendReport } = await import("./reports");
    expect(appendReport(baseReport({ category: "nonsense" }) as never)).toBe(false);
    expect(appendReport(baseReport({ kind: "nonsense" }) as never)).toBe(false);
    expect(appendReport(baseReport({ status: "nonsense" }) as never)).toBe(false);
    expect(appendFileSync).not.toHaveBeenCalled();
  });

  it("rejects a record with both body and bodyPath (mutually exclusive)", async () => {
    const { appendReport } = await import("./reports");
    const rec = baseReport({ body: "short body", bodyPath: "docs/x.md" });
    expect(appendReport(rec as never)).toBe(false);
    expect(appendFileSync).not.toHaveBeenCalled();
  });

  it("accepts an inline body under the 4KB cap", async () => {
    const { appendReport, REPORT_BODY_CAP_BYTES } = await import("./reports");
    const rec = baseReport({ body: "x".repeat(REPORT_BODY_CAP_BYTES - 100) });
    expect(appendReport(rec as never)).toBe(true);
  });

  it("rejects an inline body at or over the 4KB cap - must use bodyPath", async () => {
    const { appendReport, REPORT_BODY_CAP_BYTES } = await import("./reports");
    const rec = baseReport({ body: "x".repeat(REPORT_BODY_CAP_BYTES) });
    expect(appendReport(rec as never)).toBe(false);
    expect(appendFileSync).not.toHaveBeenCalled();
  });

  it("accepts a bodyPath report regardless of the referenced file's size (no inline cap applies)", async () => {
    const { appendReport } = await import("./reports");
    const rec = baseReport({ bodyPath: "docs/agent-lifecycle-report-design.md" });
    expect(appendReport(rec as never)).toBe(true);
  });

  it("accepts and round-trips the optional goal field (t-295 goal-linked reports)", async () => {
    const { appendReport } = await import("./reports");
    const rec = baseReport({ goal: "Ship the X endpoint with tests" });
    expect(appendReport(rec as never)).toBe(true);
    const [, written] = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse((written as string).trim()).goal).toBe("Ship the X endpoint with tests");
  });

  it("returns false (never throws) if the underlying append fails", async () => {
    (appendFileSync as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error("disk full");
    });
    const { appendReport } = await import("./reports");
    expect(appendReport(baseReport() as never)).toBe(false);
  });
});

describe("readReports", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns an empty array when the store doesn't exist", async () => {
    mockReportsFile(null);
    const { readReports } = await import("./reports");
    expect(readReports()).toEqual([]);
  });

  it("parses well-formed lines", async () => {
    const a = baseReport({ id: "r-a" });
    const b = baseReport({ id: "r-b", taskId: "t-2" });
    mockReportsFile([JSON.stringify(a), JSON.stringify(b)].join("\n") + "\n");
    const { readReports } = await import("./reports");
    const result = readReports();
    expect(result).toHaveLength(2);
    expect(result[0].id).toBe("r-a");
    expect(result[1].id).toBe("r-b");
  });

  it("skips malformed JSON and schema-invalid lines without throwing", async () => {
    const good = baseReport({ id: "r-good" });
    const lines = [
      JSON.stringify(good),
      "{not valid json",
      JSON.stringify({ id: "r-bad", agent: "athena" }), // missing required fields
      "",
    ];
    mockReportsFile(lines.join("\n"));
    const { readReports } = await import("./reports");
    const result = readReports();
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("r-good");
  });
});

describe("latestPerTask", () => {
  it("collapses multiple reports for the same task to the latest by date", async () => {
    const { latestPerTask } = await import("./reports");
    const older = baseReport({ id: "r-1", date: "2026-07-01T00:00:00.000Z" });
    const newer = baseReport({ id: "r-2", date: "2026-07-05T00:00:00.000Z" });
    const result = latestPerTask([older, newer] as never);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("r-2");
  });

  it("passes through untasked (system) reports unchanged, one per record", async () => {
    const { latestPerTask } = await import("./reports");
    const sysA = baseReport({ id: "r-sys-a", taskId: null, category: "system" });
    const sysB = baseReport({ id: "r-sys-b", taskId: null, category: "system" });
    const result = latestPerTask([sysA, sysB] as never);
    expect(result).toHaveLength(2);
    expect(result.map((r) => r.id).sort()).toEqual(["r-sys-a", "r-sys-b"]);
  });

  it("keeps distinct tasks separate", async () => {
    const { latestPerTask } = await import("./reports");
    const t1 = baseReport({ id: "r-1", taskId: "t-1" });
    const t2 = baseReport({ id: "r-2", taskId: "t-2" });
    const result = latestPerTask([t1, t2] as never);
    expect(result).toHaveLength(2);
  });
});
