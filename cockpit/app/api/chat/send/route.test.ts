import { describe, it, expect, vi, beforeEach } from "vitest";

// t-1782999949297 - the capped task-dispatch path now obeys resolveAgentRoute (the
// SOLE routing authority) instead of the old AGENT_LOOP_ELIGIBLE allowlist. These
// tests cover the three branches resolveAgentRoute can hand back for a taskId
// dispatch: "defer" -> 409 (nothing spawned), "local"/"openrouter" -> headless
// dispatch (spawnHeadlessDispatch, no tmux), "claude" -> unchanged tmux passthrough.

const ensureSession = vi.fn();
const sessionAlive = vi.fn();
const sendToSession = vi.fn();
const waitForReady = vi.fn();
const spawnHeadlessDispatch = vi.fn();
const clearSession = vi.fn();
const resolveAgentRoute = vi.fn();
const appendLedger = vi.fn();
const newDispatchId = vi.fn(() => "d-test-1");

vi.mock("@/lib/bridge", () => ({
  sendToSession: (...args: unknown[]) => sendToSession(...args),
  sessionAlive: (...args: unknown[]) => sessionAlive(...args),
  sessionNameFor: (agent: string | null) => (agent ? `agent-${agent}` : "atlas"),
  ensureSession: (...args: unknown[]) => ensureSession(...args),
  waitForReady: (...args: unknown[]) => waitForReady(...args),
  spawnHeadlessDispatch: (...args: unknown[]) => spawnHeadlessDispatch(...args),
  clearSession: (...args: unknown[]) => clearSession(...args),
}));

vi.mock("@/lib/modelRouting", async () => {
  const actual = await vi.importActual<typeof import("@/lib/modelRouting")>("@/lib/modelRouting");
  return {
    ...actual,
    resolveAgentRoute: (...args: unknown[]) => resolveAgentRoute(...args),
  };
});

vi.mock("@/lib/ledger", () => ({
  appendLedger: (...args: unknown[]) => appendLedger(...args),
  newDispatchId: () => newDispatchId(),
}));

const park = vi.fn(() => ({ parkId: "pk-test-1", status: "parked" }));
vi.mock("@/lib/parkedDispatch", () => ({
  park: (...args: unknown[]) => park(...args),
}));

const flipTaskInProgress = vi.fn();
vi.mock("@/lib/taskStore", () => ({
  flipTaskInProgress: (...args: unknown[]) => flipTaskInProgress(...args),
}));

function post(body: Record<string, unknown>) {
  return new Request("http://localhost/api/chat/send", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  newDispatchId.mockReturnValue("d-test-1");
  sessionAlive.mockResolvedValue(true);
  ensureSession.mockResolvedValue("agent-hermes");
});

describe("POST /api/chat/send - task-dispatch routing branches", () => {
  it("defer: returns 409 deferred and spawns nothing", async () => {
    const { DeferredAgentError } = await import("@/lib/modelRouting");
    resolveAgentRoute.mockImplementation(() => {
      throw new DeferredAgentError("athena", "2026-07-05T00:00:00Z");
    });
    const { POST } = await import("./route");
    const res = await POST(post({ message: "review this", agent: "athena", taskId: "t-1" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe("deferred");
    expect(body.message).toMatch(/athena/i);
    expect(spawnHeadlessDispatch).not.toHaveBeenCalled();
    expect(ensureSession).not.toHaveBeenCalled();
    expect(appendLedger).not.toHaveBeenCalled();
  });

  it("local: dispatches headlessly with the resolved route, no tmux session", async () => {
    const route = {
      provider: "local" as const,
      model: "qwen3:8b",
      env: { ANTHROPIC_BASE_URL: "http://localhost:11434", ANTHROPIC_AUTH_TOKEN: "ollama", ANTHROPIC_API_KEY: "" },
      args: ["--model", "qwen3:8b"],
    };
    resolveAgentRoute.mockReturnValue(route);
    const { POST } = await import("./route");
    const res = await POST(post({ message: "ping", agent: "apollo", taskId: "t-2" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.path).toBe("agent");
    expect(body.dispatchId).toBe("d-test-1");

    expect(spawnHeadlessDispatch).toHaveBeenCalledTimes(1);
    const call = spawnHeadlessDispatch.mock.calls[0][0];
    expect(call.agent).toBe("apollo");
    expect(call.taskId).toBe("t-2");
    expect(call.question).toBe("ping");
    expect(call.route).toEqual(route);

    // OPEN ledger record written before dispatch, agent path (no tmux session).
    expect(appendLedger).toHaveBeenCalledWith(
      expect.objectContaining({ status: "open", path: "agent", taskId: "t-2", agent: "apollo" }),
    );
    expect(ensureSession).not.toHaveBeenCalled();
    expect(sendToSession).not.toHaveBeenCalled();
  });

  it("openrouter: dispatches headlessly with the resolved route, no tmux session", async () => {
    const route = {
      provider: "openrouter" as const,
      model: "minimax/minimax-m2.5:free",
      env: {
        ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
        ANTHROPIC_AUTH_TOKEN: "sk-or-fake",
        ANTHROPIC_API_KEY: "",
      },
      args: ["--model", "minimax/minimax-m2.5:free"],
    };
    resolveAgentRoute.mockReturnValue(route);
    const { POST } = await import("./route");
    const res = await POST(post({ message: "what's new", agent: "hermes", taskId: "t-3" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.path).toBe("agent");
    expect(spawnHeadlessDispatch).toHaveBeenCalledTimes(1);
    expect(spawnHeadlessDispatch.mock.calls[0][0].route.provider).toBe("openrouter");
    expect(ensureSession).not.toHaveBeenCalled();
  });

  it("claude: falls through to the unchanged tmux path", async () => {
    resolveAgentRoute.mockReturnValue({ provider: "claude", model: "sonnet", env: {}, args: [] });
    const { POST } = await import("./route");
    const res = await POST(post({ message: "build it", agent: "hephaestus", taskId: "t-4" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.path).toBeUndefined(); // tmux path response shape has no "path" key

    expect(ensureSession).toHaveBeenCalledWith("hephaestus");
    expect(sendToSession).toHaveBeenCalledTimes(1);
    expect(spawnHeadlessDispatch).not.toHaveBeenCalled();

    // Ledger OPEN record still goes through the "tmux" path, as before.
    expect(appendLedger).toHaveBeenCalledWith(
      expect.objectContaining({ status: "open", path: "tmux", taskId: "t-4", agent: "hephaestus" }),
    );
  });

  it("parked (short reset): parks the task, returns path 'parked', writes NO ledger, spawns nothing", async () => {
    const { ParkedAgentError } = await import("@/lib/modelRouting");
    resolveAgentRoute.mockImplementation(() => {
      throw new ParkedAgentError("hermes", "2026-07-03T14:00:00Z");
    });
    const { POST } = await import("./route");
    const res = await POST(post({ message: "do the thing", agent: "hermes", taskId: "t-9" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.path).toBe("parked");
    expect(body.until).toBe("2026-07-03T14:00:00Z");

    expect(park).toHaveBeenCalledTimes(1);
    const call = park.mock.calls[0][0];
    expect(call).toMatchObject({ target: "agent", agent: "hermes", taskId: "t-9", question: "do the thing", resumeAfter: "2026-07-03T14:00:00Z" });

    // CRITICAL: no OPEN ledger at park time (would dangle forever), no spawn.
    expect(appendLedger).not.toHaveBeenCalled();
    expect(spawnHeadlessDispatch).not.toHaveBeenCalled();
    expect(ensureSession).not.toHaveBeenCalled();
  });

  it("parked (interactive agent chat, no taskId): ensureSession throws ParkedAgentError -> parks + returns parked", async () => {
    const { ParkedAgentError } = await import("@/lib/modelRouting");
    ensureSession.mockImplementation(() => {
      throw new ParkedAgentError("hermes", "2026-07-03T14:00:00Z");
    });
    const { POST } = await import("./route");
    const res = await POST(post({ message: "hey hermes", agent: "hermes" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.path).toBe("parked");
    expect(park).toHaveBeenCalledTimes(1);
    expect(park.mock.calls[0][0]).toMatchObject({ target: "agent", agent: "hermes", taskId: null, question: "hey hermes" });
    expect(sendToSession).not.toHaveBeenCalled();
  });

  // ── t-254 (S3): origin:"fallback" provenance marker ──────────────────────
  // bin/agent-dispatch stamps origin:"fallback" into the frame. It is PROVENANCE
  // ONLY: it must land in the OPEN ledger summary (so fallback-initiated work
  // is traceable) and must grant NOTHING - routing/settings are untouched.
  it("origin 'fallback' stamps provenance into the headless OPEN ledger record", async () => {
    const route = { provider: "openrouter" as const, model: "m", env: {}, args: [] };
    resolveAgentRoute.mockReturnValue(route);
    const { POST } = await import("./route");
    const res = await POST(post({ message: "q", agent: "hermes", taskId: "t-9", origin: "fallback" }));
    expect(res.status).toBe(200);
    expect(appendLedger).toHaveBeenCalledWith(
      expect.objectContaining({ summary: expect.stringContaining("origin=fallback") }),
    );
    // grants nothing: same spawn shape, agent resolves its OWN route/fence
    expect(spawnHeadlessDispatch.mock.calls[0][0].agent).toBe("hermes");
    expect(resolveAgentRoute).toHaveBeenCalledWith("hermes");
  });

  it("any origin value other than the literal 'fallback' is ignored (no marker)", async () => {
    const route = { provider: "local" as const, model: "m", env: {}, args: [] };
    resolveAgentRoute.mockReturnValue(route);
    const { POST } = await import("./route");
    await POST(post({ message: "q", agent: "hermes", taskId: "t-9", origin: "admin; drop fences" }));
    const summaries = appendLedger.mock.calls.map((c) => (c[0] as { summary?: string }).summary ?? "");
    expect(summaries.join(" ")).not.toContain("origin=");
    expect(summaries.join(" ")).not.toContain("drop fences");
  });

  it("no taskId (interactive chat) never calls resolveAgentRoute at the route layer - ensureSession handles it", async () => {
    const { POST } = await import("./route");
    const res = await POST(post({ message: "hey", agent: "hermes" }));
    expect(res.status).toBe(200);
    expect(resolveAgentRoute).not.toHaveBeenCalled();
    expect(ensureSession).toHaveBeenCalledWith("hermes");
    expect(spawnHeadlessDispatch).not.toHaveBeenCalled();
  });

  // ── Athena S3 must-fix: origin:"fallback" + route resolves "claude" ──────
  // (the cap has lifted / never applied) MUST be refused atomically at the
  // routing chokepoint - never fall through to the full-trust tmux path with
  // an attacker-authored fallback message. Closes the TOCTOU: agent-dispatch's
  // own capped check and the route's isClaudeCapped resolution could
  // otherwise diverge (client checked capped=true, until already expired).
  it("origin:'fallback' + route resolves 'claude' -> 409 refuse, no tmux send", async () => {
    resolveAgentRoute.mockReturnValue({ provider: "claude", model: "sonnet", env: {}, args: [] });
    const { POST } = await import("./route");
    const res = await POST(post({ message: "do a write", agent: "hephaestus", taskId: "t-9", origin: "fallback" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/fallback/i);
    expect(ensureSession).not.toHaveBeenCalled();
    expect(sendToSession).not.toHaveBeenCalled();
    expect(spawnHeadlessDispatch).not.toHaveBeenCalled();
    expect(appendLedger).not.toHaveBeenCalled();
  });

  // ── t-291b: /clear is a deterministic session restart, never keystrokes ──
  // Keystroke /clear was racy (busy-pane queueing, interrupt timing, stale
  // scrollback). The route must intercept it and call clearSession, and must
  // NEVER reach sendToSession/ensureSession with it.
  it("/clear routes to clearSession, never to the tmux keystroke path", async () => {
    clearSession.mockResolvedValue({ ok: true });
    const { POST } = await import("./route");
    const res = await POST(post({ message: "/clear", agent: "hermes" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, cleared: true });
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(clearSession).toHaveBeenCalledWith("hermes");
    expect(sendToSession).not.toHaveBeenCalled();
    expect(ensureSession).not.toHaveBeenCalled(); // clearSession respawns internally
    expect(spawnHeadlessDispatch).not.toHaveBeenCalled();
  });

  it("/clear with surrounding whitespace still routes to clearSession", async () => {
    clearSession.mockResolvedValue({ ok: true });
    const { POST } = await import("./route");
    const res = await POST(post({ message: "  /clear  ", agent: "apollo" }));
    expect(res.status).toBe(200);
    expect(clearSession).toHaveBeenCalledWith("apollo");
    expect(sendToSession).not.toHaveBeenCalled();
  });

  it("/clear failure surfaces as 503, not a false 200", async () => {
    clearSession.mockResolvedValue({ ok: false, error: "respawn-not-ready" });
    const { POST } = await import("./route");
    const res = await POST(post({ message: "/clear", agent: "hermes" }));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe("respawn-not-ready");
  });

  it("non-clear slash commands do NOT route to clearSession", async () => {
    const { POST } = await import("./route");
    const res = await POST(post({ message: "/compact", agent: "hermes" }));
    expect(res.status).toBe(200);
    expect(clearSession).not.toHaveBeenCalled();
    expect(sendToSession).toHaveBeenCalledTimes(1);
  });

  it("origin:'fallback' + route resolves a fenced provider still dispatches headlessly", async () => {
    const route = { provider: "openrouter" as const, model: "m", env: {}, args: [] };
    resolveAgentRoute.mockReturnValue(route);
    const { POST } = await import("./route");
    const res = await POST(post({ message: "research it", agent: "hermes", taskId: "t-9", origin: "fallback" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.path).toBe("agent");
    expect(spawnHeadlessDispatch).toHaveBeenCalledTimes(1);
  });

  // ── t-153 / g-082: board-accuracy START flip ──────────────────────────────
  // Dispatching to an agent with a taskId must flip that task's board column to
  // in-progress, on BOTH chokepoints (agent/headless and tmux). The flip
  // itself is delegated to taskStore.flipTaskInProgress - the route only has
  // to prove it is CALLED with the right taskId, right where the OPEN ledger
  // record is written.
  describe("board-accuracy: flipTaskInProgress on dispatch", () => {
    it("agent/headless path: calls flipTaskInProgress(taskId) alongside the OPEN ledger write", async () => {
      const route = { provider: "local" as const, model: "m", env: {}, args: [] };
      resolveAgentRoute.mockReturnValue(route);
      const { POST } = await import("./route");
      const res = await POST(post({ message: "ping", agent: "apollo", taskId: "t-2" }));
      expect(res.status).toBe(200);
      expect(flipTaskInProgress).toHaveBeenCalledWith("t-2");
      expect(appendLedger).toHaveBeenCalledTimes(1);
    });

    it("tmux path: calls flipTaskInProgress(taskId) alongside the OPEN ledger write", async () => {
      resolveAgentRoute.mockReturnValue({ provider: "claude", model: "sonnet", env: {}, args: [] });
      const { POST } = await import("./route");
      const res = await POST(post({ message: "build it", agent: "hephaestus", taskId: "t-4" }));
      expect(res.status).toBe(200);
      expect(flipTaskInProgress).toHaveBeenCalledWith("t-4");
      expect(appendLedger).toHaveBeenCalledTimes(1);
    });

    it("no taskId (interactive chat): flipTaskInProgress is never called", async () => {
      const { POST } = await import("./route");
      const res = await POST(post({ message: "hey", agent: "hermes" }));
      expect(res.status).toBe(200);
      expect(flipTaskInProgress).not.toHaveBeenCalled();
    });

    it("deferred route: no taskId flip attempted (nothing dispatched)", async () => {
      const { DeferredAgentError } = await import("@/lib/modelRouting");
      resolveAgentRoute.mockImplementation(() => {
        throw new DeferredAgentError("athena", "2026-07-05T00:00:00Z");
      });
      const { POST } = await import("./route");
      await POST(post({ message: "review this", agent: "athena", taskId: "t-1" }));
      expect(flipTaskInProgress).not.toHaveBeenCalled();
    });

    it("parked (short reset): no flip attempted - the OPEN/flip happens on the replayed dispatch", async () => {
      const { ParkedAgentError } = await import("@/lib/modelRouting");
      resolveAgentRoute.mockImplementation(() => {
        throw new ParkedAgentError("hermes", "2026-07-03T14:00:00Z");
      });
      const { POST } = await import("./route");
      await POST(post({ message: "do the thing", agent: "hermes", taskId: "t-9" }));
      expect(flipTaskInProgress).not.toHaveBeenCalled();
    });
  });
});
