import { describe, it, expect, vi, beforeEach } from "vitest";

// t-1782999949297 - runHeadlessDispatch/spawnHeadlessDispatch replace the old
// agent_loop.py fork for capped ("local"/"openrouter") task dispatches. This
// file isolates node:child_process + fs + the ledger so it can assert the exact
// command/env/args a route builds and how it closes the ledger, without touching
// real tmux (bridge.test.ts owns the real-tmux-dependent tests and deliberately
// does NOT mock execFile - see its header comment).

const execFileMock = vi.fn();
vi.mock("node:child_process", () => ({
  execFile: (...args: unknown[]) => execFileMock(...args),
}));

const appendLedgerMock = vi.fn();
vi.mock("@/lib/ledger", () => ({
  appendLedger: (...args: unknown[]) => appendLedgerMock(...args),
}));

const writeFileSyncMock = vi.fn();
const mkdirSyncMock = vi.fn();
const renameSyncMock = vi.fn(); // writeJsonAtomic (agent-mcp gen file) = writeFileSync tmp + renameSync
vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  return {
    ...actual,
    default: {
      ...actual,
      writeFileSync: (...args: unknown[]) => writeFileSyncMock(...args),
      mkdirSync: (...args: unknown[]) => mkdirSyncMock(...args),
      renameSync: (...args: unknown[]) => renameSyncMock(...args),
      readFileSync: actual.readFileSync, // resolveAgentSettingsPath/AGENT_SETTINGS reads the real fixture below
    },
    writeFileSync: (...args: unknown[]) => writeFileSyncMock(...args),
    mkdirSync: (...args: unknown[]) => mkdirSyncMock(...args),
    renameSync: (...args: unknown[]) => renameSyncMock(...args),
  };
});

// ensureSession's route resolution is pinned so the tmux-spawn argv test below is
// deterministic (independent of the live runtime.json cap state). runHeadlessDispatch
// never calls resolveAgentRoute (the route is a parameter), so the other tests are
// unaffected by this mock.
vi.mock("@/lib/modelRouting", async () => {
  const actual = await vi.importActual<typeof import("@/lib/modelRouting")>("@/lib/modelRouting");
  return {
    ...actual,
    resolveAgentRoute: () => ({ provider: "claude", model: undefined, env: {}, args: [] }),
  };
});

/** The generated agent-mcp.<id>.json content captured off the mocked fs write. */
function writtenAgentMcpConfig(agent: string): { mcpServers: Record<string, unknown> } {
  const call = writeFileSyncMock.mock.calls.find(
    (c) => typeof c[0] === "string" && (c[0] as string).includes(`agent-mcp.${agent}.json`),
  );
  expect(call, `expected an agent-mcp.${agent}.json write`).toBeDefined();
  return JSON.parse(call![1] as string);
}

const baseRoute = {
  provider: "local" as const,
  model: "qwen3:8b",
  env: { ANTHROPIC_BASE_URL: "http://localhost:11434", ANTHROPIC_AUTH_TOKEN: "ollama", ANTHROPIC_API_KEY: "" },
  args: ["--model", "qwen3:8b"],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runHeadlessDispatch - local/openrouter env construction", () => {
  it("spawns claude -p with --agent, --settings, and the route's provider env merged into process.env", async () => {
    // t-136: non-"claude" providers spawn with --output-format stream-json --verbose
    // (the CLI's plain -p result synthesis is empty for OpenRouter/local models - see
    // bridge.ts extractAnswerFromStreamJson) and the answer is reconstructed from the
    // assistant events' text content blocks, not read verbatim off stdout.
    execFileMock.mockImplementation((_bin, _args, opts, cb) => {
      // capture is done via the mock.calls assertion below; just succeed.
      const stdout = [
        JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "ok from apollo" }] } }),
        JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "..." }] } }),
      ].join("\n");
      cb(null, { stdout, stderr: "" });
    });
    const { runHeadlessDispatch } = await import("./bridge");
    const result = await runHeadlessDispatch({
      agent: "apollo",
      taskId: "t-10",
      dispatchId: "d-10",
      question: "reply with the word ok",
      route: baseRoute,
    });

    expect(result.error).toBeNull();
    expect(result.answer).toBe("ok from apollo");
    expect(result.provider).toBe("local");

    expect(execFileMock).toHaveBeenCalledTimes(1);
    const [bin, args, opts] = execFileMock.mock.calls[0];
    expect(typeof bin).toBe("string");
    expect(args).toEqual(
      expect.arrayContaining([
        "-p", "reply with the word ok",
        "--agent", "apollo",
        "--permission-mode", "default",
        "--output-format", "stream-json",
        "--verbose",
        "--model", "qwen3:8b",
      ]),
    );
    expect(args).toContain("--settings");
    // g-075 outward fence: BOTH flags present, unconditionally, on the headless path.
    expect(args).toContain("--mcp-config");
    expect(args).toContain("--strict-mcp-config");
    const mcpIdx = (args as string[]).indexOf("--mcp-config");
    expect(args[mcpIdx + 1]).toMatch(/agent-mcp\.apollo\.json$/);
    // the generated file carries ONLY the sanctioned read servers - no send surface.
    const mcpConfig = writtenAgentMcpConfig("apollo");
    expect(Object.keys(mcpConfig.mcpServers).sort()).toEqual(["codegraph", "context7"]);
    for (const key of Object.keys(mcpConfig.mcpServers)) {
      expect(key).not.toMatch(/gmail|slack|chat|calendar|drive|notion|supabase|posthog|figma/i);
    }
    // env carries the local-provider triple merged on top of process.env, per resolveAgentRoute.
    expect(opts.env.ANTHROPIC_BASE_URL).toBe("http://localhost:11434");
    expect(opts.env.ANTHROPIC_AUTH_TOKEN).toBe("ollama");
    expect(opts.env.ANTHROPIC_API_KEY).toBe(""); // never leaks a real key through to a "local" route

    // CLOSE ledger record: done, agent path (no tmux session to reap).
    expect(appendLedgerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        dispatchId: "d-10",
        taskId: "t-10",
        agent: "apollo",
        path: "agent",
        status: "done",
      }),
    );
  });

  it("t-136: the \"claude\" provider path is untouched - plain -p, no --output-format flag, stdout read verbatim", async () => {
    execFileMock.mockImplementation((_bin, _args, opts, cb) => {
      cb(null, { stdout: "ok from asclepius\n", stderr: "" });
    });
    const { runHeadlessDispatch } = await import("./bridge");
    const result = await runHeadlessDispatch({
      agent: "asclepius",
      taskId: "t-15",
      dispatchId: "d-15",
      question: "reply with the word ok",
      route: { provider: "claude", model: undefined, env: {}, args: [] },
    });

    expect(result.error).toBeNull();
    expect(result.answer).toBe("ok from asclepius"); // trimmed stdout, verbatim - not stream-json parsed
    const [, args] = execFileMock.mock.calls[0];
    expect(args).not.toContain("--output-format");
    expect(args).not.toContain("stream-json");
    expect(args).not.toContain("--verbose");
    // g-075: the outward fence flags are provider-invariant - present for "claude" too.
    expect(args).toContain("--mcp-config");
    expect(args).toContain("--strict-mcp-config");
  });

  it("closes the ledger as failed and never throws when the CLI call errors", async () => {
    execFileMock.mockImplementation((_bin, _args, _opts, cb) => {
      cb(new Error("exit 1: some tool denied"), { stdout: "", stderr: "" });
    });
    const { runHeadlessDispatch } = await import("./bridge");
    const result = await runHeadlessDispatch({
      agent: "hermes",
      taskId: "t-11",
      dispatchId: "d-11",
      question: "research X",
      route: {
        provider: "openrouter",
        model: "minimax/minimax-m2.5:free",
        env: { ANTHROPIC_BASE_URL: "https://openrouter.ai/api", ANTHROPIC_AUTH_TOKEN: "sk-or", ANTHROPIC_API_KEY: "" },
        args: ["--model", "minimax/minimax-m2.5:free"],
      },
    });

    expect(result.answer).toBeNull();
    expect(result.error).toMatch(/some tool denied/);
    expect(appendLedgerMock).toHaveBeenCalledWith(
      expect.objectContaining({ dispatchId: "d-11", status: "failed", path: "agent" }),
    );
  });

  // ── Athena finding #2 (t-1783002257008, no false green) ─────────────────────
  it("treats empty stdout as blocked, not done, with a reason recorded", async () => {
    execFileMock.mockImplementation((_bin, _args, _opts, cb) => {
      cb(null, { stdout: "", stderr: "" });
    });
    const { runHeadlessDispatch } = await import("./bridge");
    const result = await runHeadlessDispatch({
      agent: "apollo",
      taskId: "t-12",
      dispatchId: "d-12",
      question: "reply with the word ok",
      route: baseRoute,
    });

    expect(result.answer).toBeNull();
    expect(result.error).toMatch(/empty/i);
    expect(appendLedgerMock).toHaveBeenCalledWith(
      expect.objectContaining({ dispatchId: "d-12", status: "blocked", path: "agent" }),
    );
    const ledgerCall = appendLedgerMock.mock.calls[0][0];
    expect(ledgerCall.summary).toMatch(/blocked/i);
  });

  it("treats whitespace-only stdout as blocked, not done", async () => {
    execFileMock.mockImplementation((_bin, _args, _opts, cb) => {
      cb(null, { stdout: "   \n\t\n  ", stderr: "" });
    });
    const { runHeadlessDispatch } = await import("./bridge");
    const result = await runHeadlessDispatch({
      agent: "apollo",
      taskId: "t-13",
      dispatchId: "d-13",
      question: "reply with the word ok",
      route: baseRoute,
    });

    expect(result.answer).toBeNull();
    expect(appendLedgerMock).toHaveBeenCalledWith(
      expect.objectContaining({ dispatchId: "d-13", status: "blocked" }),
    );
  });

  // ── Athena finding #4 (redact secret values before persisting) ──────────────
  it("redacts the injected env secret values out of a CLI error before persisting", async () => {
    execFileMock.mockImplementation((_bin, _args, _opts, cb) => {
      const err = new Error("auth error: token ollama rejected by upstream (token=ollama)");
      cb(err, { stdout: "", stderr: "" });
    });
    const { runHeadlessDispatch } = await import("./bridge");
    const result = await runHeadlessDispatch({
      agent: "apollo",
      taskId: "t-14",
      dispatchId: "d-14",
      question: "reply with the word ok",
      route: baseRoute, // ANTHROPIC_AUTH_TOKEN: "ollama"
    });

    expect(result.error).not.toContain("ollama");
    expect(result.error).toContain("[redacted]");
    const ledgerCall = appendLedgerMock.mock.calls[0][0];
    expect(ledgerCall.summary).not.toContain("ollama");
  });
});

// ── g-075: interactive tmux spawn carries the same MCP outward fence ──────────
describe("ensureSession - per-agent --mcp-config outward fence (g-075)", () => {
  it("cold tmux spawn passes --mcp-config <agent-mcp file> and --strict-mcp-config next to --settings", async () => {
    execFileMock.mockImplementation((...callArgs: unknown[]) => {
      const cb = callArgs[callArgs.length - 1] as (err: Error | null, out?: unknown) => void;
      const args = callArgs[1] as string[];
      if (args.includes("has-session")) return cb(new Error("no session")); // cold spawn path
      cb(null, { stdout: "", stderr: "" });
    });
    const { ensureSession } = await import("./bridge");
    const session = await ensureSession("hermes");
    expect(session).toBe("agent-hermes");

    const spawnCall = execFileMock.mock.calls.find((c) => (c[1] as string[])[0] === "new-session");
    expect(spawnCall, "expected a tmux new-session spawn").toBeDefined();
    const args = spawnCall![1] as string[];
    expect(args).toContain("--settings");
    expect(args).toContain("--mcp-config");
    expect(args).toContain("--strict-mcp-config");
    expect(args[args.indexOf("--mcp-config") + 1]).toMatch(/agent-mcp\.hermes\.json$/);
    // the generated file: only the sanctioned read servers, nothing send-capable.
    const mcpConfig = writtenAgentMcpConfig("hermes");
    expect(Object.keys(mcpConfig.mcpServers).sort()).toEqual(["codegraph", "context7"]);
  });
});

// ── t-257: the ask-bar path (agent=null -> atlas) must actually spawn Atlas ──────
describe("ensureSession - atlas cold spawn (t-257)", () => {
  it("cold-spawns the atlas session as a plain claude TUI (no --agent, no --settings fence)", async () => {
    execFileMock.mockImplementation((...callArgs: unknown[]) => {
      const cb = callArgs[callArgs.length - 1] as (err: Error | null, out?: unknown) => void;
      const args = callArgs[1] as string[];
      if (args.includes("has-session")) return cb(new Error("no session")); // cold path
      cb(null, { stdout: "", stderr: "" });
    });
    const { ensureSession } = await import("./bridge");
    const session = await ensureSession(null); // the ask-bar sends agent: null
    expect(session).toBe("atlas");

    const spawnCall = execFileMock.mock.calls.find((c) => (c[1] as string[])[0] === "new-session");
    expect(spawnCall, "expected a tmux new-session spawn for atlas").toBeDefined();
    const args = spawnCall![1] as string[];
    expect(args).toContain("-s");
    expect(args[args.indexOf("-s") + 1]).toBe("atlas");
    // Atlas is the full-trust orchestrator (same invocation as agent/atlas_terminal.sh):
    // plain `claude`, no per-agent fence flags.
    expect(args).not.toContain("--agent");
    expect(args).not.toContain("--settings");
    expect(args).not.toContain("--mcp-config");
  });

  it("sendToSessionVerified resends when the cold TUI eats the first send, succeeds once the text echoes", async () => {
    let captures = 0;
    execFileMock.mockImplementation((...callArgs: unknown[]) => {
      const cb = callArgs[callArgs.length - 1] as (err: Error | null, out?: unknown) => void;
      const args = callArgs[1] as string[];
      if (args[0] === "capture-pane") {
        captures += 1;
        // 1st capture: prompt only, text eaten. 2nd: the message echoed.
        return cb(null, { stdout: captures === 1 ? "❯ \n────" : "> hello atlas cold boot\n✻ thinking", stderr: "" });
      }
      cb(null, { stdout: "", stderr: "" });
    });
    const { sendToSessionVerified } = await import("./bridge");
    const ok = await sendToSessionVerified("hello atlas cold boot", "atlas");
    expect(ok).toBe(true);
    const sends = execFileMock.mock.calls.filter((c) => (c[1] as string[])[0] === "send-keys" && (c[1] as string[]).includes("-l"));
    expect(sends.length).toBe(2); // first eaten -> exactly one resend
  }, 15000);

  it("does not spawn when the atlas session is already alive", async () => {
    execFileMock.mockImplementation((...callArgs: unknown[]) => {
      const cb = callArgs[callArgs.length - 1] as (err: Error | null, out?: unknown) => void;
      cb(null, { stdout: "", stderr: "" }); // has-session succeeds -> alive
    });
    const { ensureSession } = await import("./bridge");
    await ensureSession("atlas");
    const spawnCall = execFileMock.mock.calls.find((c) => (c[1] as string[])[0] === "new-session");
    expect(spawnCall).toBeUndefined();
  });
});
