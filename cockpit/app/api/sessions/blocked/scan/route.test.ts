import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// t-296 / t-132 Phase A - the scan route wires listSessions -> capturePane ->
// detectPrompt into the pure buildScan builder, persists, and (t-297) pages
// The user only as a BACKSTOP once a confirmed block has sat unhandled and
// unescalated past BACKSTOP_ESCALATE_MIN. Mock bridge + alerts so this test
// drives real tmux panes through the REAL detectPrompt/isBusy (single-sourced,
// per design) while keeping tmux/network/ntfy entirely out of the test.

const listSessions = vi.fn();
const capturePane = vi.fn();
const alertOwner = vi.fn();

vi.mock("@/lib/bridge", async () => {
  const actual = await vi.importActual<typeof import("@/lib/bridge")>("@/lib/bridge");
  return {
    ...actual,
    listSessions: (...args: unknown[]) => listSessions(...args),
    capturePane: (...args: unknown[]) => capturePane(...args),
  };
});

vi.mock("@/lib/alerts", async () => {
  const actual = await vi.importActual<typeof import("@/lib/alerts")>("@/lib/alerts");
  return {
    ...actual,
    alertOwner: (...args: unknown[]) => alertOwner(...args),
  };
});

const PROMPT_PANE = [
  "  Bash(npm install left-pad)",
  "",
  "  Do you want to proceed?",
  "  ❯ 1. Yes",
  "    2. No, and tell Claude what to do differently (esc)",
].join("\n");

const IDLE_PANE = "⏺ done.\n\n❯ \n──────────";

let tmpDir: string;

beforeEach(() => {
  vi.clearAllMocks();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "blocked-route-"));
  process.env.BLOCKED_PROMPTS_PATH = path.join(tmpDir, "blocked_prompts.json");
  process.env.ATLAS_HOME = tmpDir; // dispatchLedger path derives from this; missing file -> []
});

afterEach(() => {
  delete process.env.BLOCKED_PROMPTS_PATH;
  delete process.env.ATLAS_HOME;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("POST /api/sessions/blocked/scan", () => {
  it("enumerates only agent-* sessions (never atlas), persists a new block, and does not alarm on scan 1", async () => {
    listSessions.mockResolvedValue([
      { name: "agent-hermes", created: 0, activity: 0 },
      { name: "atlas", created: 0, activity: 0 },
    ]);
    capturePane.mockImplementation(async (_lines: number, session: string) =>
      session === "agent-hermes" ? PROMPT_PANE : IDLE_PANE,
    );

    const { POST } = await import("./route");
    const res = await POST();
    const body = await res.json();

    expect(body.ok).toBe(true);
    expect(body.scanned).toBe(1); // atlas excluded from enumeration entirely
    expect(body.blocked).toHaveLength(1);
    expect(body.blocked[0].session).toBe("agent-hermes");
    expect(alertOwner).not.toHaveBeenCalled();

    const { readBlocked } = await import("@/lib/blockedPrompts");
    expect(readBlocked()).toHaveLength(1);
  });

  it("t-297: does NOT alarm on the 2-sweep confirmation alone (that would page for every block the fast Atlas-unblock watcher is about to auto-answer)", async () => {
    listSessions.mockResolvedValue([{ name: "agent-hermes", created: 0, activity: 0 }]);
    capturePane.mockResolvedValue(PROMPT_PANE);

    const { POST } = await import("./route");
    await POST(); // scan 1: persists, no alarm
    expect(alertOwner).not.toHaveBeenCalled();

    const res2 = await POST(); // scan 2: 2-sweep confirmed, but still within the backstop window
    const body2 = await res2.json();
    expect(alertOwner).not.toHaveBeenCalled();
    expect(body2.blocked[0].alerted).toBe(true); // confirmed...
    expect(body2.backstopped).toHaveLength(0); // ...but not yet paged

    await POST(); // scan 3: still fresh -> still no page
    expect(alertOwner).not.toHaveBeenCalled();
  });

  it("t-297 backstop: pages the user exactly once for a block still unhandled+unescalated past BACKSTOP_ESCALATE_MIN, and marks it escalated", async () => {
    process.env.BACKSTOP_ESCALATE_MIN = "25";
    listSessions.mockResolvedValue([{ name: "agent-hermes", created: 0, activity: 0 }]);
    capturePane.mockResolvedValue(PROMPT_PANE);

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-07-07T09:00:00.000Z"));
      const { POST } = await import("./route");
      await POST(); // scan 1: first detected, no alarm

      vi.setSystemTime(new Date("2026-07-07T09:01:00.000Z"));
      await POST(); // scan 2: 2-sweep confirmed, still fresh -> no page
      expect(alertOwner).not.toHaveBeenCalled();

      vi.setSystemTime(new Date("2026-07-07T09:26:00.000Z")); // 26m since firstDetectedAt
      const res3 = await POST(); // scan 3: aged past the backstop threshold -> pages once
      const body3 = await res3.json();
      expect(alertOwner).toHaveBeenCalledTimes(1);
      const [criterion, severity, , opts] = alertOwner.mock.calls[0];
      expect(criterion).toBe("stuck-loop");
      expect(severity).toBe("warn");
      expect(opts.dedupeKey).toMatch(/^blocked-prompt-backstop:agent-hermes:/);
      expect(body3.backstopped).toHaveLength(1);

      const { readBlocked } = await import("@/lib/blockedPrompts");
      const patched = readBlocked()[0];
      expect(patched.escalatedAt).toBeTruthy();
      expect(patched.escalationReason).toMatch(/backstop/);

      // scan 4: already escalated -> never re-pages
      vi.setSystemTime(new Date("2026-07-07T10:00:00.000Z"));
      await POST();
      expect(alertOwner).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      delete process.env.BACKSTOP_ESCALATE_MIN;
    }
  });

  it("t-297: never pages a block the fast watcher already handled (atlasHandledAt set)", async () => {
    listSessions.mockResolvedValue([{ name: "agent-hermes", created: 0, activity: 0 }]);
    capturePane.mockResolvedValue(PROMPT_PANE);

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-07-07T09:00:00.000Z"));
      const { POST } = await import("./route");
      await POST();
      vi.setSystemTime(new Date("2026-07-07T09:01:00.000Z"));
      await POST();

      const { readBlocked, writeBlocked } = await import("@/lib/blockedPrompts");
      const entries = readBlocked();
      entries[0].atlasHandledAt = "2026-07-07T09:01:30.000Z";
      writeBlocked(entries);

      vi.setSystemTime(new Date("2026-07-07T10:00:00.000Z")); // well past the backstop window
      await POST();
      expect(alertOwner).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the record once the session is answered/dead (drops off the next scan)", async () => {
    listSessions.mockResolvedValue([{ name: "agent-hermes", created: 0, activity: 0 }]);
    capturePane.mockResolvedValue(PROMPT_PANE);
    const { POST } = await import("./route");
    await POST();

    listSessions.mockResolvedValue([]); // session gone
    const res = await POST();
    const body = await res.json();
    expect(body.blocked).toHaveLength(0);

    const { readBlocked } = await import("@/lib/blockedPrompts");
    expect(readBlocked()).toHaveLength(0);
  });
});

describe("GET /api/sessions/blocked/scan", () => {
  it("returns the persisted set without capturing any panes", async () => {
    const { writeBlocked } = await import("@/lib/blockedPrompts");
    writeBlocked([
      {
        session: "agent-hermes",
        agent: "hermes",
        taskId: null,
        question: "Do you want to proceed?",
        options: ["1. Yes", "2. No"],
        promptSignature: "abc123",
        firstDetectedAt: "2026-07-07T09:00:00.000Z",
        lastSeenAt: "2026-07-07T09:00:00.000Z",
        alerted: false,
      },
    ]);
    const { GET } = await import("./route");
    const res = await GET();
    const body = await res.json();
    expect(body.blocked).toHaveLength(1);
    expect(capturePane).not.toHaveBeenCalled();
  });
});
