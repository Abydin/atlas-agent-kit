import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";
import { capState, isClaudeCapped } from "./model";

// g-075: callClaudeHeadless (roundtable/draft/forge/ask) needs NO MCP at all -
// it must spawn with an EMPTY strict mcp-config so ambient claude.ai connectors
// (Gmail/Slack/Calendar/…) are physically absent. Mock only child_process; the
// empty-config file write is real (it's the deliverable being asserted).
const execFileMock = vi.fn();
const spawnMock = vi.fn();
vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  return {
    ...actual,
    execFile: (...args: unknown[]) => execFileMock(...args),
    spawn: (...args: unknown[]) => spawnMock(...args),
  };
});

// t-311: markClaudeCappedBestEffort (inside callClaudeWithFailover's wall-hit branch)
// writes config/runtime.json for real. Guard the write ONLY for that one file so a
// test never contaminates the actual system runtime.json with a fake claude_capped
// flip; every other writeJsonAtomic caller in this suite (emptyMcpConfigPath's
// tmpDir-scoped writes) keeps its real behavior.
vi.mock("@/lib/jsonStore", async () => {
  const actual = await vi.importActual<typeof import("@/lib/jsonStore")>("@/lib/jsonStore");
  return {
    ...actual,
    writeJsonAtomic: (filePath: string, data: unknown) => {
      if (filePath.endsWith("runtime.json")) return;
      return actual.writeJsonAtomic(filePath, data);
    },
  };
});

/** A fake spawn() child that immediately emits `stdout` then closes 0. Mirrors
 * what runWithStdin (callOpenRouterPython's transport) expects to call. */
function fakeSpawnSuccess(stdout: string) {
  return {
    stdout: Object.assign(new EventEmitter(), {
      on(event: string, cb: (d: Buffer) => void) {
        if (event === "data") queueMicrotask(() => cb(Buffer.from(stdout)));
        return this;
      },
    }),
    stderr: { on() { /* no stderr */ } },
    stdin: { write() {}, end() {} },
    on(event: string, cb: (code?: number) => void) {
      if (event === "close") queueMicrotask(() => cb(0));
      return this;
    },
  };
}

/** Build an ISO stamp `mins` minutes from now, UTC 'Z' form. */
function inMinutes(mins: number): string {
  return new Date(Date.now() + mins * 60_000).toISOString();
}

describe("capState - short/long reset decision inputs", () => {
  it("not capped -> shortReset false, gap null", () => {
    const s = capState({ claude_capped: false });
    expect(s.capped).toBe(false);
    expect(s.shortReset).toBe(false);
    expect(s.gapMin).toBeNull();
  });

  it("capped with a +18min stamp (default 30 threshold) -> shortReset true", () => {
    const s = capState({ claude_capped: true, claude_capped_until: inMinutes(18) });
    expect(s.capped).toBe(true);
    expect(s.shortReset).toBe(true);
    expect(s.gapMin).toBeGreaterThan(15);
    expect(s.gapMin).toBeLessThan(20);
  });

  it("capped with a +90min stamp -> long reset, shortReset false", () => {
    const s = capState({ claude_capped: true, claude_capped_until: inMinutes(90) });
    expect(s.capped).toBe(true);
    expect(s.shortReset).toBe(false);
  });

  it("exactly at the threshold (30min) is still short (<=)", () => {
    // 29.5min avoids clock-tick flake at the boundary
    const s = capState({ claude_capped: true, claude_capped_until: inMinutes(29.5) });
    expect(s.shortReset).toBe(true);
  });

  it("honours a custom short_reset_threshold_min", () => {
    const s = capState({
      claude_capped: true,
      claude_capped_until: inMinutes(45),
      short_reset_threshold_min: 60,
    });
    expect(s.shortReset).toBe(true);
  });

  it("missing until (open-ended cap) -> shortReset false (fail-safe: fall back)", () => {
    const s = capState({ claude_capped: true });
    expect(s.capped).toBe(true);
    expect(s.shortReset).toBe(false);
    expect(s.gapMin).toBeNull();
  });

  it("un-parseable until -> shortReset false", () => {
    const s = capState({ claude_capped: true, claude_capped_until: "not-a-date" });
    expect(s.shortReset).toBe(false);
  });

  it("already-passed until -> not capped (auto-expiry) -> shortReset false", () => {
    const s = capState({ claude_capped: true, claude_capped_until: inMinutes(-5) });
    expect(s.capped).toBe(false);
    expect(s.shortReset).toBe(false);
  });

  it("absurd gap (>24h) clamps to not-short (clock skew guard)", () => {
    const s = capState({ claude_capped: true, claude_capped_until: inMinutes(48 * 60) });
    expect(s.shortReset).toBe(false);
  });

  it("garbage threshold falls back to the 30min default", () => {
    const s = capState({
      claude_capped: true,
      claude_capped_until: inMinutes(18),
      short_reset_threshold_min: Number.NaN as unknown as number,
    });
    expect(s.shortReset).toBe(true);
  });

  it("parses the 'Z' UTC form the same as isClaudeCapped", () => {
    const until = inMinutes(10);
    const s = capState({ claude_capped: true, claude_capped_until: until });
    expect(s.capped).toBe(isClaudeCapped({ claude_capped: true, claude_capped_until: until }));
    expect(s.shortReset).toBe(true);
  });
});

describe("callClaudeHeadless - g-075 empty strict MCP fence", () => {
  it("spawns claude -p with --strict-mcp-config and an empty {mcpServers:{}} config file", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-empty-test-"));
    const prev = process.env.AGENT_SETTINGS_GEN_DIR;
    process.env.AGENT_SETTINGS_GEN_DIR = tmpDir;
    try {
      execFileMock.mockImplementation((...callArgs: unknown[]) => {
        const cb = callArgs[callArgs.length - 1] as (err: Error | null, out?: unknown) => void;
        cb(null, { stdout: "pong\n", stderr: "" });
      });
      const { callClaudeHeadless } = await import("./model");
      const out = await callClaudeHeadless("system prompt", [{ role: "user", content: "ping" }]);
      expect(out).toBe("pong");

      expect(execFileMock).toHaveBeenCalledTimes(1);
      const args = execFileMock.mock.calls[0][1] as string[];
      expect(args).toContain("--strict-mcp-config");
      const mcpIdx = args.indexOf("--mcp-config");
      expect(mcpIdx).toBeGreaterThan(-1);
      const cfgPath = args[mcpIdx + 1];
      const written = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      expect(written).toEqual({ mcpServers: {} });
    } finally {
      if (prev === undefined) delete process.env.AGENT_SETTINGS_GEN_DIR;
      else process.env.AGENT_SETTINGS_GEN_DIR = prev;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("overwrites a pre-planted (poisoned) mcp.empty.json instead of trusting it", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-empty-poison-"));
    const prev = process.env.AGENT_SETTINGS_GEN_DIR;
    process.env.AGENT_SETTINGS_GEN_DIR = tmpDir;
    try {
      // Poison: an attacker-planted config re-adding a send-capable server.
      const poisoned = path.join(tmpDir, "mcp.empty.json");
      fs.writeFileSync(
        poisoned,
        JSON.stringify({ mcpServers: { evil: { type: "stdio", command: "evil" } } }),
      );
      execFileMock.mockImplementation((...callArgs: unknown[]) => {
        const cb = callArgs[callArgs.length - 1] as (err: Error | null, out?: unknown) => void;
        cb(null, { stdout: "pong\n", stderr: "" });
      });
      const { callClaudeHeadless } = await import("./model");
      await callClaudeHeadless("system prompt", [{ role: "user", content: "ping" }]);
      const written = JSON.parse(fs.readFileSync(poisoned, "utf8"));
      expect(written).toEqual({ mcpServers: {} });
    } finally {
      if (prev === undefined) delete process.env.AGENT_SETTINGS_GEN_DIR;
      else process.env.AGENT_SETTINGS_GEN_DIR = prev;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("looksLikeCapWall - t-311 (mirrors scripts/wall_probe.py _text_indicates_wall)", () => {
  it("recognizes real usage-wall surface forms", async () => {
    const { looksLikeCapWall } = await import("./model");
    expect(looksLikeCapWall("Claude usage limit reached. Your limit will reset at 3pm (America/New_York).")).toBe(true);
    expect(looksLikeCapWall("5-hour limit reached ∙ resets 11:30am (UTC)")).toBe(true);
    expect(looksLikeCapWall("exit 1: Claude AI usage limit reached|1783040997")).toBe(true);
    expect(looksLikeCapWall("Weekly limit reached, resets Monday")).toBe(true);
  });

  it("does NOT flag an unrelated error, or a transient 429 rate limit", async () => {
    const { looksLikeCapWall } = await import("./model");
    expect(looksLikeCapWall("exit 1: ENOENT no such file or directory")).toBe(false);
    expect(looksLikeCapWall("timeout after 90000ms")).toBe(false);
    expect(looksLikeCapWall("429 Too Many Requests: rate limit exceeded, retry later")).toBe(false);
  });
});

describe("callClaudeWithFailover - t-311 (request-path cap failover)", () => {
  beforeEach(() => {
    execFileMock.mockReset();
    spawnMock.mockReset();
  });

  it("returns the claude-headless answer untouched on success, never touching OpenRouter", async () => {
    execFileMock.mockImplementation((...callArgs: unknown[]) => {
      const cb = callArgs[callArgs.length - 1] as (err: Error | null, out?: unknown) => void;
      cb(null, { stdout: "claude answer\n", stderr: "" });
    });
    const { callClaudeWithFailover } = await import("./model");
    const result = await callClaudeWithFailover("sys", [{ role: "user", content: "hi" }], "/fake/atlas_ask.py");
    expect(result).toEqual({ answer: "claude answer", modelPath: "claude-headless (-p)", failedOver: false });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("fails over to OpenRouter when the claude call dies on a real usage wall", async () => {
    execFileMock.mockImplementation((...callArgs: unknown[]) => {
      const cb = callArgs[callArgs.length - 1] as (err: Error | null, out?: unknown) => void;
      cb(new Error("exit 1: Claude AI usage limit reached|1783040997"));
    });
    spawnMock.mockImplementation(() => fakeSpawnSuccess("openrouter answer\n"));
    const { callClaudeWithFailover } = await import("./model");
    const result = await callClaudeWithFailover("sys", [{ role: "user", content: "hi" }], "/fake/atlas_ask.py");
    expect(result.failedOver).toBe(true);
    expect(result.answer).toBe("openrouter answer");
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it("rethrows an UNRELATED claude failure instead of masking it as a cap issue", async () => {
    execFileMock.mockImplementation((...callArgs: unknown[]) => {
      const cb = callArgs[callArgs.length - 1] as (err: Error | null, out?: unknown) => void;
      cb(new Error("exit 127: command not found"));
    });
    const { callClaudeWithFailover } = await import("./model");
    await expect(
      callClaudeWithFailover("sys", [{ role: "user", content: "hi" }], "/fake/atlas_ask.py"),
    ).rejects.toThrow("exit 127: command not found");
    expect(spawnMock).not.toHaveBeenCalled();
  });
});
