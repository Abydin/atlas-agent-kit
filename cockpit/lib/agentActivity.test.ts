import { describe, it, expect, vi, beforeEach } from "vitest";

// t-312: agentActivity.ts joins sidecars + parent-transcript tool_results + the
// dispatch ledger. Mock the fs surface it touches and lib/dispatchHistory (the
// ledger reader already has its own tests) + lib/modelRouting (ditto).

vi.mock("node:fs", () => ({
  readdirSync: vi.fn(),
  statSync: vi.fn(),
  readFileSync: vi.fn(),
  openSync: vi.fn(),
  readSync: vi.fn(),
  closeSync: vi.fn(),
}));

vi.mock("@/lib/dispatchHistory", () => ({
  readDispatchHistory: vi.fn(() => ({ entries: [], totalLines: 0, malformedCount: 0, truncated: false })),
}));

vi.mock("@/lib/modelRouting", () => ({
  describeAgentRoute: vi.fn((agent: string) => ({
    agent,
    capped: false,
    cappedUntil: null,
    normal: { provider: "claude", model: "sonnet" },
    cappedFallback: { provider: "claude", model: "sonnet" },
    effective: { provider: "claude", model: "sonnet" },
  })),
}));

import { readdirSync, statSync, readFileSync } from "node:fs";
import { readDispatchHistory } from "@/lib/dispatchHistory";

const HOME_PROJECT_SUFFIX = "/.claude/projects/-home-user";

describe("parseTaskId", () => {
  it("parses 't-312 · goal' (middot separator)", async () => {
    const { parseTaskId } = await import("./agentActivity");
    expect(parseTaskId("t-312 · goal here")).toEqual({ taskId: "t-312", task: "goal here" });
  });

  it("parses 't-312 goal' (bare space)", async () => {
    const { parseTaskId } = await import("./agentActivity");
    expect(parseTaskId("t-312 build the live-activity bridge")).toEqual({
      taskId: "t-312",
      task: "build the live-activity bridge",
    });
  });

  it("parses 't-312: goal' (colon separator)", async () => {
    const { parseTaskId } = await import("./agentActivity");
    expect(parseTaskId("t-312: build it")).toEqual({ taskId: "t-312", task: "build it" });
  });

  it("returns null taskId for a bare description with no prefix", async () => {
    const { parseTaskId } = await import("./agentActivity");
    expect(parseTaskId("just a goal, no task id")).toEqual({
      taskId: null,
      task: "just a goal, no task id",
    });
  });
});

describe("buildAgentActivity", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (readDispatchHistory as ReturnType<typeof vi.fn>).mockReturnValue({
      entries: [],
      totalLines: 0,
      malformedCount: 0,
      truncated: false,
    });
    const { __resetAgentActivityCacheForTests } = await import("./agentActivity");
    __resetAgentActivityCacheForTests();
  });

  function mockFs(opts: {
    sessionDir: string;
    sessionMtimeMs: number;
    metaMtimeMs: number;
    metaFiles: Record<string, unknown>; // filename -> parsed meta
    childTranscripts?: Record<string, string>; // filename -> raw jsonl
    parentTranscript?: string; // raw jsonl for the parent session transcript
  }) {
    (readdirSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p.endsWith(HOME_PROJECT_SUFFIX)) return [opts.sessionDir];
      if (p.endsWith("/subagents")) return Object.keys(opts.metaFiles);
      return [];
    });
    (statSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p.endsWith("/subagents")) return { isDirectory: () => true, mtimeMs: opts.sessionMtimeMs };
      if (p.endsWith(".meta.json")) return { mtimeMs: opts.metaMtimeMs };
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      const base = p.split("/").pop() || "";
      if (base in opts.metaFiles) return JSON.stringify(opts.metaFiles[base]);
      if (opts.childTranscripts && base in opts.childTranscripts) return opts.childTranscripts[base];
      if (opts.parentTranscript && p.endsWith(`${opts.sessionDir}.jsonl`)) return opts.parentTranscript;
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    // scanParentCompletions uses statSync(transcriptPath).size + openSync/readSync/closeSync,
    // not readFileSync - stub those to fall through to "no parent transcript" (size 0) unless
    // a test needs completion detection, which uses a dedicated mock below.
  }

  it("returns empty when no session has a recent subagents/ dir", async () => {
    (readdirSync as ReturnType<typeof vi.fn>).mockReturnValue([]);
    const { buildAgentActivity } = await import("./agentActivity");
    expect(buildAgentActivity(Date.now())).toEqual({ session: null, updatedAt: null, agents: [] });
  });

  it("marks a freshly-dispatched agent (no transcript activity yet) as 'dispatched', not 'stalled'", async () => {
    const now = Date.now();
    mockFs({
      sessionDir: "sess1",
      sessionMtimeMs: now,
      metaMtimeMs: now - 5_000, // dispatched 5s ago
      metaFiles: {
        "agent-abc.meta.json": { agentType: "hephaestus", description: "t-312 · build it", toolUseId: "toolu_1" },
      },
      childTranscripts: { "agent-abc.jsonl": "" }, // no lines yet
    });
    (statSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p.endsWith("/subagents")) return { isDirectory: () => true, mtimeMs: now };
      if (p.endsWith(".meta.json")) return { mtimeMs: now - 5_000 };
      if (p.endsWith(".jsonl")) return { size: 0 }; // parent transcript: empty
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });

    const { buildAgentActivity } = await import("./agentActivity");
    const tree = buildAgentActivity(now);
    expect(tree.agents).toHaveLength(1);
    expect(tree.agents[0]).toMatchObject({
      agent: "hephaestus",
      taskId: "t-312",
      task: "build it",
      status: "dispatched",
    });
  });

  it("an agent idle >90s with no completion signal computes 'stalled' internally but is DROPPED from the visible list (the per-agent recency gate treats an uncompleted stale ghost as noise, not a row to render)", async () => {
    const now = Date.now();
    const staleTs = new Date(now - 120_000).toISOString();
    mockFs({
      sessionDir: "sess1",
      sessionMtimeMs: now,
      metaMtimeMs: now - 200_000,
      metaFiles: {
        "agent-abc.meta.json": { agentType: "athena", description: "t-1 review", toolUseId: "toolu_2" },
      },
      childTranscripts: {
        "agent-abc.jsonl": JSON.stringify({
          timestamp: staleTs,
          message: { content: [{ type: "tool_use", name: "Read" }] },
        }),
      },
    });
    (statSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p.endsWith("/subagents")) return { isDirectory: () => true, mtimeMs: now };
      if (p.endsWith(".meta.json")) return { mtimeMs: now - 200_000 };
      if (p.endsWith(".jsonl")) return { size: 0 };
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });

    const { buildAgentActivity } = await import("./agentActivity");
    const tree = buildAgentActivity(now);
    // The uncompleted stale ghost is dropped from the visible list entirely -
    // the per-agent recency gate surfaces only live/dispatched/running agents
    // plus done/failed within the window. A 120s-idle uncompleted agent is noise.
    expect(tree.agents.find((a) => a.agent === "athena" && a.taskId === "t-1")).toBeUndefined();
  });

  it("marks an agent 'done' when the parent transcript has a completed task-notification for its agentId (NOT a tool_result - that fires immediately on async launch, verified against a live transcript)", async () => {
    const now = Date.now();
    const activeTs = new Date(now - 5_000).toISOString();
    // real shape: a queue-operation event whose `content` is the raw XML notification,
    // keyed by <task-id> == the sidecar's agentId (agent-abc -> "abc"), not the dispatch toolUseId.
    const parentLine = JSON.stringify({
      type: "queue-operation",
      operation: "enqueue",
      timestamp: new Date(now - 1_000).toISOString(),
      content:
        "<task-notification>\n<task-id>abc</task-id>\n<tool-use-id>toolu_followup</tool-use-id>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>",
    });
    mockFs({
      sessionDir: "sess1",
      sessionMtimeMs: now,
      metaMtimeMs: now - 10_000,
      metaFiles: {
        "agent-abc.meta.json": { agentType: "hermes", description: "t-9 research it", toolUseId: "toolu_done" },
      },
      childTranscripts: {
        "agent-abc.jsonl": JSON.stringify({
          timestamp: activeTs,
          message: { content: [{ type: "tool_use", name: "WebSearch" }] },
        }),
      },
      parentTranscript: parentLine + "\n",
    });

    const parentBuf = Buffer.from(parentLine + "\n", "utf-8");
    (statSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p.endsWith("/subagents")) return { isDirectory: () => true, mtimeMs: now };
      if (p.endsWith(".meta.json")) return { mtimeMs: now - 10_000 };
      if (p.endsWith("sess1.jsonl")) return { size: parentBuf.length };
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });

    const fsMod = await import("node:fs");
    (fsMod.openSync as ReturnType<typeof vi.fn>).mockReturnValue(3);
    (fsMod.readSync as ReturnType<typeof vi.fn>).mockImplementation(
      (_fd: number, buf: Buffer) => {
        parentBuf.copy(buf, 0);
        return parentBuf.length;
      },
    );
    (fsMod.closeSync as ReturnType<typeof vi.fn>).mockReturnValue(undefined);

    const { buildAgentActivity } = await import("./agentActivity");
    const tree = buildAgentActivity(now);
    expect(tree.agents[0].status).toBe("done");
  });

  it("regression: a plain tool_result on the dispatch's toolUseId must NOT be read as done - it's the async-launch ack, not completion", async () => {
    const now = Date.now();
    const activeTs = new Date(now - 5_000).toISOString();
    // this is the REAL shape the harness writes the instant an Agent dispatch is
    // fired in background mode - content.type "tool_result" on the dispatch's own
    // toolUseId, with toolUseResult.status "async_launched". A naive "any tool_result
    // matching toolUseId == done" implementation (the original design's assumption)
    // would wrongly mark this agent done 5s after dispatch while it's still running.
    const parentLine = JSON.stringify({
      type: "user",
      timestamp: new Date(now - 4_000).toISOString(),
      message: {
        content: [{ type: "tool_result", tool_use_id: "toolu_dispatch", content: [{ type: "text", text: "Async agent launched successfully." }] }],
      },
      toolUseResult: { isAsync: true, status: "async_launched", agentId: "abc" },
    });
    mockFs({
      sessionDir: "sess1",
      sessionMtimeMs: now,
      metaMtimeMs: now - 10_000,
      metaFiles: {
        "agent-abc.meta.json": { agentType: "hephaestus", description: "t-312 build it", toolUseId: "toolu_dispatch" },
      },
      childTranscripts: {
        "agent-abc.jsonl": JSON.stringify({
          timestamp: activeTs,
          message: { content: [{ type: "tool_use", name: "Bash" }] },
        }),
      },
      parentTranscript: parentLine + "\n",
    });
    const parentBuf = Buffer.from(parentLine + "\n", "utf-8");
    (statSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p.endsWith("/subagents")) return { isDirectory: () => true, mtimeMs: now };
      if (p.endsWith(".meta.json")) return { mtimeMs: now - 10_000 };
      if (p.endsWith("sess1.jsonl")) return { size: parentBuf.length };
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const fsMod = await import("node:fs");
    (fsMod.openSync as ReturnType<typeof vi.fn>).mockReturnValue(3);
    (fsMod.readSync as ReturnType<typeof vi.fn>).mockImplementation((_fd: number, buf: Buffer) => {
      parentBuf.copy(buf, 0);
      return parentBuf.length;
    });
    (fsMod.closeSync as ReturnType<typeof vi.fn>).mockReturnValue(undefined);

    const { buildAgentActivity } = await import("./agentActivity");
    const tree = buildAgentActivity(now);
    expect(tree.agents[0].status).not.toBe("done");
    expect(tree.agents[0].status).toBe("running"); // active 5s ago, well within LIVE_MS
  });

  it("falls back to the ledger CLOSE record (failed/blocked) when there is no tool_result", async () => {
    const now = Date.now();
    mockFs({
      sessionDir: "sess1",
      sessionMtimeMs: now,
      metaMtimeMs: now - 10_000,
      metaFiles: {
        "agent-abc.meta.json": { agentType: "hephaestus", description: "t-5 ship it", toolUseId: "toolu_x" },
      },
      childTranscripts: { "agent-abc.jsonl": "" },
    });
    (statSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p.endsWith("/subagents")) return { isDirectory: () => true, mtimeMs: now };
      if (p.endsWith(".meta.json")) return { mtimeMs: now - 10_000 };
      if (p.endsWith(".jsonl")) return { size: 0 };
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    (readDispatchHistory as ReturnType<typeof vi.fn>).mockReturnValue({
      entries: [
        { dispatchId: "d-1", taskId: "t-5", agent: "hephaestus", status: "failed", summary: "blew up", ts: new Date(now).toISOString() },
      ],
      totalLines: 1,
      malformedCount: 0,
      truncated: false,
    });

    const { buildAgentActivity } = await import("./agentActivity");
    const tree = buildAgentActivity(now);
    expect(tree.agents[0].status).toBe("failed");
  });

  // Field-test regression: on a long-lived session (`atlas`, constantly appended
  // to, so it always passes the SESSION-level recency gate) the endpoint was
  // dumping every subagent the session ever spawned - 87 agents (76 stalled +
  // 11 stale "done", 0 live) instead of "who's on what right now". The fix is a
  // separate PER-AGENT visibility gate: settled (done/failed) agents only stay
  // visible for AGENT_VISIBLE_WINDOW_MS past their own lastTs; stalled ghosts
  // with no completion signal at all are dropped outright.
  it("gates the returned agent list by PER-AGENT recency, not just per-session recency: old settled/stalled agents drop out, a currently-running one and a recently-settled one stay", async () => {
    const now = Date.now();
    const THIRTY_MIN = 30 * 60 * 1000;
    const FIVE_MIN = 5 * 60 * 1000;

    const metaFiles: Record<string, { dispatchedAtMs: number }> = {
      "agent-old-done": { dispatchedAtMs: now - THIRTY_MIN }, // settled long ago -> drop
      "agent-old-stalled": { dispatchedAtMs: now - THIRTY_MIN }, // never settled, long idle -> drop
      "agent-recent-done": { dispatchedAtMs: now - FIVE_MIN }, // settled recently -> keep
      "agent-running": { dispatchedAtMs: now - 10_000 }, // active right now -> keep
    };
    const metaContent: Record<string, unknown> = {
      "agent-old-done.meta.json": { agentType: "hephaestus", description: "t-1 old finished work" },
      "agent-old-stalled.meta.json": { agentType: "athena", description: "t-2 old wedged review" },
      "agent-recent-done.meta.json": { agentType: "hermes", description: "t-3 recent research" },
      "agent-running.meta.json": { agentType: "aphrodite", description: "t-4 live polish" },
    };
    const childTranscripts: Record<string, string> = {
      "agent-old-done.jsonl": JSON.stringify({
        timestamp: new Date(now - THIRTY_MIN + 5_000).toISOString(),
        message: { content: [{ type: "tool_use", name: "Edit" }] },
      }),
      "agent-old-stalled.jsonl": JSON.stringify({
        timestamp: new Date(now - THIRTY_MIN + 5_000).toISOString(),
        message: { content: [{ type: "tool_use", name: "Read" }] },
      }),
      "agent-recent-done.jsonl": JSON.stringify({
        timestamp: new Date(now - FIVE_MIN + 5_000).toISOString(),
        message: { content: [{ type: "tool_use", name: "WebSearch" }] },
      }),
      "agent-running.jsonl": JSON.stringify({
        timestamp: new Date(now - 5_000).toISOString(),
        message: { content: [{ type: "tool_use", name: "Edit" }] },
      }),
    };
    // task-notifications for the two "done" agents only - old-stalled and
    // running never got one, matching their intended status.
    const notifOld = `<task-notification>\n<task-id>old-done</task-id>\n<status>completed</status>\n</task-notification>`;
    const notifRecent = `<task-notification>\n<task-id>recent-done</task-id>\n<status>completed</status>\n</task-notification>`;
    const parentLines = [
      JSON.stringify({ type: "queue-operation", timestamp: new Date(now - THIRTY_MIN + 10_000).toISOString(), content: notifOld }),
      JSON.stringify({ type: "queue-operation", timestamp: new Date(now - FIVE_MIN + 10_000).toISOString(), content: notifRecent }),
    ];
    const parentText = parentLines.join("\n") + "\n";
    const parentBuf = Buffer.from(parentText, "utf-8");

    (readdirSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p.endsWith(HOME_PROJECT_SUFFIX)) return ["sess1"];
      if (p.endsWith("/subagents")) return Object.keys(metaContent);
      return [];
    });
    (statSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p.endsWith("/subagents")) return { isDirectory: () => true, mtimeMs: now }; // dir itself constantly touched (atlas-like)
      for (const [name, info] of Object.entries(metaFiles)) {
        if (p.endsWith(`${name}.meta.json`)) return { mtimeMs: info.dispatchedAtMs };
      }
      if (p.endsWith("sess1.jsonl")) return { size: parentBuf.length };
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      const base = p.split("/").pop() || "";
      if (base in metaContent) return JSON.stringify(metaContent[base]);
      if (base in childTranscripts) return childTranscripts[base];
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const fsMod = await import("node:fs");
    (fsMod.openSync as ReturnType<typeof vi.fn>).mockReturnValue(3);
    (fsMod.readSync as ReturnType<typeof vi.fn>).mockImplementation((_fd: number, buf: Buffer) => {
      parentBuf.copy(buf, 0);
      return parentBuf.length;
    });
    (fsMod.closeSync as ReturnType<typeof vi.fn>).mockReturnValue(undefined);

    const { buildAgentActivity } = await import("./agentActivity");
    const tree = buildAgentActivity(now);
    const ids = tree.agents.map((a) => a.agentId).sort();
    expect(ids).toEqual(["recent-done", "running"]);
    expect(tree.agents.find((a) => a.agentId === "running")?.status).toBe("running");
    expect(tree.agents.find((a) => a.agentId === "recent-done")?.status).toBe("done");
  });
});
