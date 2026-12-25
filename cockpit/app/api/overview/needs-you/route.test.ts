import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  existsSync: vi.fn(() => true),
  mkdirSync: vi.fn(),
  renameSync: vi.fn(),
}));

vi.mock("@/lib/paths", () => ({
  paths: { tasks: "/fake/tasks.json", dispatchLedger: "/fake/dispatch_ledger.jsonl" },
  ATLAS_HOME: "/fake/atlas-agent-kit",
}));

// stdout is set per-test via setLaunchctlStdout(); the execFile mock reads it lazily.
let launchctlStdout = "";
function setLaunchctlStdout(stdout: string) {
  launchctlStdout = stdout;
}

vi.mock("node:child_process", () => ({
  execFile: vi.fn(
    (
      _cmd: string,
      _args: string[],
      _opts: unknown,
      cb: (err: Error | null, result: { stdout: string }) => void
    ) => {
      cb(null, { stdout: launchctlStdout });
    }
  ),
}));

const summarizeParked = vi.fn(() => ({ count: 0, soonestResumeAt: null, entries: [] }));
vi.mock("@/lib/parkedDispatch", () => ({
  summarizeParked: () => summarizeParked(),
}));

vi.mock("node:util", () => ({
  promisify:
    (fn: unknown) =>
    (...args: unknown[]) =>
      new Promise((resolve, reject) => {
        (fn as (...args: unknown[]) => void)(...args, (err: Error | null, result: unknown) => {
          if (err) reject(err);
          else resolve(result);
        });
      }),
}));

import { readFileSync } from "node:fs";

function mockTasks(tasks: unknown) {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
    if (p === "/fake/tasks.json") return JSON.stringify({ tasks });
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

describe("GET /api/overview/needs-you", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    launchctlStdout = "";
  });

  it("aggregates blocked tasks, stopped services, and stale in-progress tasks", async () => {
    setLaunchctlStdout("1234 0 com.atlas.stt\n- 0 com.atlas.tts");
    const now = Date.now();
    const staleTs = new Date(now - 5 * 60 * 60 * 1000).toISOString(); // 5h ago
    const freshTs = new Date(now - 30 * 60 * 1000).toISOString(); // 30m ago

    mockTasks([
      { id: "t-1", agent: "hephaestus", desc: "blocked thing", col: "blocked", updatedAt: freshTs },
      { id: "t-2", agent: "asclepius", desc: "stale in-progress thing", col: "in-progress", updatedAt: staleTs },
      { id: "t-3", agent: "athena", desc: "fresh in-progress thing", col: "in-progress", updatedAt: freshTs },
      { id: "t-4", agent: "atlas", desc: "done thing", col: "done", updatedAt: staleTs },
    ]);

    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.blocked).toEqual([{ id: "t-1", agent: "hephaestus", desc: "blocked thing" }]);
    expect(body.staleInProgress).toHaveLength(1);
    expect(body.staleInProgress[0].id).toBe("t-2");
    expect(body.stoppedServices.some((s: { label: string }) => s.label === "com.atlas.tts")).toBe(true);
    expect(body.stoppedServices.some((s: { label: string }) => s.label === "com.atlas.stt")).toBe(false);
  });

  it("surfaces parked (auto-resuming) dispatches from summarizeParked", async () => {
    setLaunchctlStdout("");
    mockTasks([]);
    summarizeParked.mockReturnValueOnce({
      count: 2,
      soonestResumeAt: "2026-07-03T14:05:00Z",
      entries: [
        { parkId: "pk-1", agent: "hermes", taskId: "t-9", target: "agent", resumeAfter: "2026-07-03T14:05:00Z", status: "parked", retries: 0 },
        { parkId: "pk-2", agent: "apollo", taskId: "t-8", target: "agent", resumeAfter: "2026-07-03T14:20:00Z", status: "parked", retries: 0 },
      ],
    });

    const { GET } = await import("./route");
    const res = await GET();
    const body = await res.json();
    expect(body.parked.count).toBe(2);
    expect(body.parked.soonestResumeAt).toBe("2026-07-03T14:05:00Z");
    expect(body.parked.entries).toHaveLength(2);
  });

  it("returns empty arrays when nothing needs attention", async () => {
    setLaunchctlStdout(
      [
        "1 0 com.atlas.stt",
        "1 0 com.atlas.tts",
        "1 0 com.atlas.cockpit",
        "1 0 com.atlas.terminal",
        "1 0 com.atlas.morningbrief",
        "1 0 com.atlas.wakeword",
      ].join("\n")
    );
    mockTasks([]);

    const { GET } = await import("./route");
    const res = await GET();
    const body = await res.json();

    expect(body.blocked).toEqual([]);
    expect(body.staleInProgress).toEqual([]);
    expect(body.stoppedServices).toEqual([]);
  });

  it("returns 500 when the task store is corrupted", async () => {
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation(() => "not json");

    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(500);
  });

  it("t-297: surfaces only ESCALATED blocked-prompt entries under blockedOnHuman, never the still-pending ones", async () => {
    setLaunchctlStdout("");
    process.env.BLOCKED_PROMPTS_PATH = "/fake/blocked_prompts.json";
    const blocked = [
      {
        session: "agent-hermes",
        agent: "hermes",
        taskId: "t-9",
        question: "Do you want to proceed?",
        options: ["1. Yes", "2. No"],
        promptSignature: "sig-pending",
        firstDetectedAt: "2026-07-07T09:00:00.000Z",
        lastSeenAt: "2026-07-07T09:00:00.000Z",
        alerted: true,
        // no escalatedAt -> Atlas may still be deciding / already auto-answered
      },
      {
        session: "agent-mnemosyne",
        agent: "mnemosyne",
        taskId: null,
        question: "This command requires approval: rm -rf build",
        options: ["1. Yes", "2. No"],
        promptSignature: "sig-escalated",
        firstDetectedAt: "2026-07-07T09:00:00.000Z",
        lastSeenAt: "2026-07-07T09:05:00.000Z",
        alerted: true,
        escalatedAt: "2026-07-07T09:05:01.000Z",
        escalationReason: "tier0-deny: destructive pattern matched",
      },
    ];
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p === "/fake/tasks.json") return JSON.stringify({ tasks: [] });
      if (p === "/fake/blocked_prompts.json") return JSON.stringify({ blocked });
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });

    try {
      const { GET } = await import("./route");
      const res = await GET();
      const body = await res.json();
      expect(body.blockedOnHuman).toHaveLength(1);
      expect(body.blockedOnHuman[0].session).toBe("agent-mnemosyne");
      expect(body.blockedOnHuman[0].escalationReason).toMatch(/tier0-deny/);
    } finally {
      delete process.env.BLOCKED_PROMPTS_PATH;
    }
  });
});
