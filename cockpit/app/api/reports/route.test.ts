import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
}));

vi.mock("@/lib/paths", () => ({
  paths: {
    brief: "/fake/morning_brief.log",
    rulings: "/fake/RULINGS.md",
    watchState: "/fake/watch_state.json",
    reports: "/fake/reports.jsonl",
  },
}));

vi.mock("@/lib/reports", async () => {
  const actual = await vi.importActual<typeof import("@/lib/reports")>("@/lib/reports");
  return { ...actual, readReports: vi.fn() };
});

import { readFileSync } from "node:fs";
import { readReports } from "@/lib/reports";

function mockFiles(map: Record<string, string>) {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
    if (p in map) return map[p];
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

function agentReport(overrides: Record<string, unknown> = {}) {
  return {
    id: "r-agent-1",
    taskId: "t-134",
    dispatchId: "d-1",
    agent: "athena",
    title: "Design landed",
    category: "design",
    kind: "markdown",
    status: "done",
    date: "2026-06-27T19:50:00.000Z",
    excerpt: "Report store design.",
    points: ["a", "b"],
    body: "short inline body",
    ...overrides,
  };
}

describe("GET /api/reports", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFiles({
      "/fake/morning_brief.log": "[Mon Jul 06 09:00:00] brief line one\n",
      "/fake/RULINGS.md": "# Rulings\n\nSome ruling text.",
      "/fake/watch_state.json": '{"foo": 1}',
    });
    (readReports as ReturnType<typeof vi.fn>).mockReturnValue([]);
  });

  it("still returns the 3 system reports with working bodies (no regression)", async () => {
    const { GET } = await import("./route");
    const res = await GET();
    const { reports } = await res.json();
    const byId = Object.fromEntries(reports.map((r: { id: string }) => [r.id, r]));
    expect(byId.brief.body).toContain("brief line one");
    expect(byId.brief.category).toBe("system");
    expect(byId.brief.kind).toBe("log");
    expect(byId.rulings.body).toContain("Some ruling text.");
    expect(byId.rulings.category).toBe("system");
    expect(byId.rulings.kind).toBe("markdown");
    expect(byId.watch.body).toContain('"foo"');
    expect(byId.watch.category).toBe("system");
    expect(byId.watch.kind).toBe("json");
  });

  it("falls back gracefully when a system source file is missing", async () => {
    mockFiles({}); // all three throw ENOENT
    const { GET } = await import("./route");
    const res = await GET();
    const { reports } = await res.json();
    const brief = reports.find((r: { id: string }) => r.id === "brief");
    expect(brief.body).toContain("not available");
  });

  it("merges in agent reports from data/reports.jsonl alongside the system seeds", async () => {
    (readReports as ReturnType<typeof vi.fn>).mockReturnValue([
      agentReport({ goal: "Design the Report store" }),
    ]);
    const { GET } = await import("./route");
    const res = await GET();
    const { reports } = await res.json();
    expect(reports).toHaveLength(4); // 3 system + 1 agent
    const agent = reports.find((r: { id: string }) => r.id === "r-agent-1");
    expect(agent).toBeDefined();
    expect(agent.agent).toBe("athena");
    expect(agent.category).toBe("design");
    expect(agent.taskId).toBe("t-134");
    expect(agent.points).toEqual(["a", "b"]);
    expect(agent.body).toBe("short inline body");
    expect(agent.goal).toBe("Design the Report store"); // t-295 goal-linked passthrough
  });

  it("resolves bodyPath into an inline body for the response", async () => {
    (readReports as ReturnType<typeof vi.fn>).mockReturnValue([
      agentReport({ id: "r-agent-2", body: undefined, bodyPath: "docs/x.md" }),
    ]);
    mockFiles({
      "/fake/morning_brief.log": "brief\n",
      "/fake/RULINGS.md": "rulings",
      "/fake/watch_state.json": "{}",
      [`${process.env.ATLAS_HOME || path.resolve(process.cwd(), "..")}/docs/x.md`]: "full file content",
    });
    const { GET } = await import("./route");
    const res = await GET();
    const { reports } = await res.json();
    const agent = reports.find((r: { id: string }) => r.id === "r-agent-2");
    expect(agent.body).toBe("full file content");
  });

  it("sorts merged reports by date descending", async () => {
    (readReports as ReturnType<typeof vi.fn>).mockReturnValue([
      agentReport({ id: "r-old", date: "2020-01-01T00:00:00.000Z" }),
      agentReport({ id: "r-newer", date: "2026-07-01T00:00:00.000Z" }),
    ]);
    const { GET } = await import("./route");
    const res = await GET();
    const { reports } = await res.json();
    const oldIdx = reports.findIndex((r: { id: string }) => r.id === "r-old");
    const newerIdx = reports.findIndex((r: { id: string }) => r.id === "r-newer");
    expect(newerIdx).toBeLessThan(oldIdx);
  });
});
