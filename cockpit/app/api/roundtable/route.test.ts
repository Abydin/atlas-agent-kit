import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { runRound, type RoundEvent } from "@/lib/roundtableStream";

const readRuntime = vi.fn();
const registerSession = vi.fn();
const extractArtifact = vi.fn();
const extractInvites = vi.fn();
const loadAgents = vi.fn();
const resolveTurnTier = vi.fn();
const runAgentTurn = vi.fn();
const runFacilitatorSynthesis = vi.fn();
const planRound = vi.fn();
const partitionInvites = vi.fn();
const runPerformDispatch = vi.fn();

vi.mock("@/lib/model", () => ({
  readRuntime: () => readRuntime(),
  runWithStdin: vi.fn(),
  PYTHON: "python3",
}));
vi.mock("@/lib/sessions", () => ({ registerSession: (...a: unknown[]) => registerSession(...a) }));
vi.mock("@/lib/projector/extractArtifact", () => ({
  extractArtifact: (t: string) => extractArtifact(t),
  extractInvites: (t: string, valid: unknown) => extractInvites(t, valid),
}));
vi.mock("@/lib/pantheon", () => ({ loadAgents: () => loadAgents() }));
vi.mock("@/lib/agents", () => ({ AGENT_NAMES: ["hephaestus", "athena", "hermes", "atlas"] }));
vi.mock("@/lib/roundtableContext", () => ({
  selectTopicContext: (input: { source: string; projectContext?: string }) => ({
    injectBoard: input.source === "board",
    contextText: input.projectContext ?? "",
  }),
}));
vi.mock("@/lib/roundtableFacilitator", () => ({
  resolveTurnTier: (...a: unknown[]) => resolveTurnTier(...a),
  planRound: (...a: unknown[]) => planRound(...a),
  runAgentTurn: (...a: unknown[]) => runAgentTurn(...a),
  runFacilitatorSynthesis: (...a: unknown[]) => runFacilitatorSynthesis(...a),
  partitionInvites: (...a: unknown[]) => partitionInvites(...a),
}));
vi.mock("@/lib/roundtablePerform", () => ({
  runPerformDispatch: (...a: unknown[]) => runPerformDispatch(...a),
}));

beforeEach(() => {
  vi.clearAllMocks();
  readRuntime.mockReturnValue({});
  loadAgents.mockReturnValue([{ name: "Hephaestus", status: "active", role: "Builder", color: "#f80" }]);
  extractArtifact.mockImplementation((text: string) => ({ slide: null, annotations: [], cleanedText: text }));
  extractInvites.mockImplementation((text: string) => ({ invites: [], cleanedText: text }));
  resolveTurnTier.mockReturnValue({ useClaude: true, capped: false, modelPath: "claude-warm (roundtable)" });
  planRound.mockImplementation(async (opts: { participants: string[] }) => ({ agenda: "a", speakers: opts.participants, summons: [] }));
  runAgentTurn.mockResolvedValue({ text: "an agent reply", modelPath: "claude-warm (agent-x)" });
  runFacilitatorSynthesis.mockResolvedValue({ text: "synth", modelPath: "claude-warm (roundtable)" });
  partitionInvites.mockReturnValue({ performInvites: [], speakInvites: [] });
  runPerformDispatch.mockResolvedValue({
    agent: "x",
    ok: true,
    conclusion: "done",
    modelPath: "claude-headless (perform)",
    reportId: null,
  });
});

async function postRound(body: Record<string, unknown>) {
  const { POST } = await import("./route");
  return POST(new Request("http://t", { method: "POST", body: JSON.stringify(body) }));
}

/**
 * Reads a POST /api/roundtable NDJSON Response to completion and folds the event stream
 * back into the legacy one-shot shape the old atomic route returned, so every
 * behavioral assertion written against the old contract still reads the same way.
 * Also returns the raw `events` array for streaming-specific assertions (arrival order,
 * heartbeats, terminal-event exclusivity).
 */
async function drainRound(res: Response) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: RoundEvent[] = [];
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim()) events.push(JSON.parse(line));
    }
  }
  if (buf.trim()) events.push(JSON.parse(buf));

  let agenda = "";
  const speakTurns: { role: "agent"; agent: string; text: string }[] = [];
  const tailTurns: { role: "agent"; agent: string; text: string }[] = [];
  let synthesis: { role: "synthesis"; agent: "atlas"; text: string } = { role: "synthesis", agent: "atlas", text: "" };
  let modelPath = "";
  let capped = false;
  let invited: string[] = [];
  let performed: { agent: string; ok: boolean }[] = [];
  let error: string | null = null;

  for (const evt of events) {
    switch (evt.type) {
      case "plan":
        agenda = evt.agenda;
        break;
      case "turn":
        speakTurns[evt.index] = { role: "agent", agent: evt.agent, text: evt.text };
        break;
      case "perform_dropped":
      case "perform_result":
        tailTurns.push({ role: "agent", agent: evt.agent, text: evt.text });
        break;
      case "invited":
        invited = evt.agents;
        break;
      case "synthesis":
        synthesis = { role: "synthesis", agent: "atlas", text: evt.text };
        modelPath = evt.modelPath;
        capped = evt.capped;
        break;
      case "done":
        agenda = evt.agenda;
        invited = evt.invited;
        performed = evt.performed;
        modelPath = evt.modelPath;
        capped = evt.capped;
        break;
      case "error":
        error = evt.error;
        break;
      case "heartbeat":
        break;
    }
  }

  const turns = [...speakTurns.filter(Boolean), ...tailTurns];
  return { events, ok: !error, agenda, turns, synthesis, modelPath, capped, invited, performed, error };
}

describe("POST /api/roundtable round contract (drained NDJSON stream)", () => {
  it("streams application/x-ndjson with no-cache headers", async () => {
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/x-ndjson");
    expect(res.headers.get("Cache-Control")).toBe("no-cache, no-transform");
    expect(res.headers.get("X-Accel-Buffering")).toBe("no");
  });

  it("drives one turn per speaker and a closing synthesis", async () => {
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    const body = await drainRound(res);
    expect(body.ok).toBe(true);
    expect(body.turns).toHaveLength(1);
    expect(body.turns[0]).toMatchObject({ role: "agent", agent: "hephaestus", text: "an agent reply" });
    expect(body.synthesis).toMatchObject({ role: "synthesis", agent: "atlas", text: "synth" });
    expect(runAgentTurn).toHaveBeenCalledTimes(1);
  });

  it("resolves the tier PER-AGENT (one resolveTurnTier per speaker, plus atlas for synthesis)", async () => {
    const res = await postRound({
      topic: "ship?", participants: ["hephaestus", "athena"], firstRound: true,
    });
    await drainRound(res);
    // one call per speaker + one for the atlas synthesis tier
    expect(resolveTurnTier).toHaveBeenCalledWith("hephaestus", expect.anything());
    expect(resolveTurnTier).toHaveBeenCalledWith("athena", expect.anything());
    expect(resolveTurnTier).toHaveBeenCalledWith("atlas", expect.anything());
  });

  it("runs speak turns in PARALLEL (all dispatched before any resolves)", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    runAgentTurn.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return { text: "reply", modelPath: "claude-warm (agent-x)" };
    });
    const res = await postRound({ topic: "ship?", participants: ["hephaestus", "athena", "hermes"], firstRound: true });
    await drainRound(res);
    expect(maxInFlight).toBeGreaterThan(1); // proof of concurrency, not a sequential loop
  });

  it("preserves speaker ORDER in the folded turns despite out-of-order completion", async () => {
    runAgentTurn.mockImplementation(async (opts: { agentId: string }) => {
      // hephaestus resolves LAST, hermes FIRST - folded order must still follow plan.speakers.
      const delay = opts.agentId === "hephaestus" ? 15 : opts.agentId === "athena" ? 8 : 1;
      await new Promise((r) => setTimeout(r, delay));
      return { text: `${opts.agentId} says hi`, modelPath: "claude-warm (agent-x)" };
    });
    const res = await postRound({
      topic: "ship?", participants: ["hephaestus", "athena", "hermes"], firstRound: true,
    });
    const body = await drainRound(res);
    expect(body.turns.map((t) => t.agent)).toEqual(["hephaestus", "athena", "hermes"]);
  });

  it("STREAMING: turn events arrive in COMPLETION order, fast before slow", async () => {
    runAgentTurn.mockImplementation(async (opts: { agentId: string }) => {
      const delay = opts.agentId === "hephaestus" ? 15 : opts.agentId === "athena" ? 8 : 1;
      await new Promise((r) => setTimeout(r, delay));
      return { text: `${opts.agentId} says hi`, modelPath: "claude-warm (agent-x)" };
    });
    const res = await postRound({
      topic: "ship?", participants: ["hephaestus", "athena", "hermes"], firstRound: true,
    });
    const body = await drainRound(res);
    const turnEvents = body.events.filter((e): e is Extract<RoundEvent, { type: "turn" }> => e.type === "turn");
    // arrival order = completion order (fastest first), NOT plan/speaker order.
    expect(turnEvents.map((e) => e.agent)).toEqual(["hermes", "athena", "hephaestus"]);
  });

  it("STREAMING: plan is the first event on the wire", async () => {
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    const body = await drainRound(res);
    expect(body.events[0]?.type).toBe("plan");
  });

  it("STREAMING: perform_start precedes its own perform_result", async () => {
    partitionInvites.mockReturnValue({
      performInvites: [{ agent: "hermes", reason: "look it up", mode: "perform" as const }],
      speakInvites: [],
    });
    // The ordering guarantee comes from runRound's own control flow (emit(perform_start)
    // is awaited BEFORE runPerformDispatch is even called), not from timing - a small
    // real delay here is just to make the test meaningful (a same-tick resolve would
    // still pass trivially).
    runPerformDispatch.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ agent: "hermes", ok: true, conclusion: "found it", modelPath: "claude-headless (perform)", reportId: null }),
            5,
          ),
        ),
    );
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    const body = await drainRound(res);

    const startIdx = body.events.findIndex((e) => e.type === "perform_start");
    const resultIdx = body.events.findIndex((e) => e.type === "perform_result");
    expect(startIdx).toBeGreaterThanOrEqual(0);
    expect(resultIdx).toBeGreaterThan(startIdx);
    expect(body.performed).toEqual([{ agent: "hermes", ok: true }]);
  });

  it("STREAMING: a thrown round emits exactly one terminal event (error), never a done", async () => {
    loadAgents.mockImplementation(() => {
      throw new Error("board unreachable");
    });
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    const body = await drainRound(res);
    const terminal = body.events.filter((e) => e.type === "done" || e.type === "error");
    expect(terminal).toHaveLength(1);
    expect(terminal[0].type).toBe("error");
    expect(body.error).toContain("board unreachable");
  });

  it("STREAMING: every successful round ends in exactly one terminal `done` event", async () => {
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    const body = await drainRound(res);
    const terminal = body.events.filter((e) => e.type === "done" || e.type === "error");
    expect(terminal).toHaveLength(1);
    expect(terminal[0].type).toBe("done");
  });

  it("reflects the real cap state in the response, not a hardcode", async () => {
    resolveTurnTier.mockReturnValue({ useClaude: false, capped: true, modelPath: "openrouter-free (roundtable_engine)" });
    runFacilitatorSynthesis.mockResolvedValue({ text: "synth", modelPath: "openrouter-free (roundtable_engine)" });
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    const body = await drainRound(res);
    expect(body.capped).toBe(true);
    expect(body.modelPath).toContain("openrouter-free");
  });

  it("400s when topic is missing (plain JSON, before the stream opens)", async () => {
    const res = await postRound({ participants: ["hephaestus"] });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.ok).toBe(false);
  });

  it("400s when participants is empty (plain JSON, before the stream opens)", async () => {
    const res = await postRound({ topic: "hi", participants: [] });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.ok).toBe(false);
  });

  it("registers the roundtable visibility record without a tmux session", async () => {
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    await drainRound(res);
    expect(registerSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "roundtable", kind: "roundtable", tmuxName: null }),
    );
  });

  it("G3: refuses to synthesize from an empty transcript, never spending a metered call", async () => {
    planRound.mockResolvedValue({ agenda: "a", speakers: [], summons: [] });
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    const body = await drainRound(res);
    expect(body.turns).toHaveLength(0);
    expect(body.synthesis.text).toBe("(no replies to synthesize)");
    expect(runFacilitatorSynthesis).not.toHaveBeenCalled();
  });

  it("G4: does not retry a failed synthesis call", async () => {
    runFacilitatorSynthesis.mockRejectedValue(new Error("timed out"));
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    const body = await drainRound(res);
    expect(runFacilitatorSynthesis).toHaveBeenCalledTimes(1);
    expect(body.synthesis.text).toContain("timed out");
  });

  it("a failed turn records an honest notice but does NOT count toward the G3 real-reply guard", async () => {
    runAgentTurn.mockRejectedValue(new Error("session died"));
    const res = await postRound({
      topic: "ship?", participants: ["hephaestus", "athena"], firstRound: true,
    });
    const body = await drainRound(res);
    expect(body.turns).toHaveLength(2);
    expect(body.turns[0].text).toContain("failed to respond");
    expect(body.synthesis.text).toBe("(no replies to synthesize)");
    expect(runFacilitatorSynthesis).not.toHaveBeenCalled();
  });

  it("still synthesizes when at least one turn succeeds among failures", async () => {
    runAgentTurn
      .mockRejectedValueOnce(new Error("session died"))
      .mockResolvedValueOnce({ text: "a real opinion", modelPath: "claude-warm (agent-x)" });
    const res = await postRound({
      topic: "ship?", participants: ["hephaestus", "athena"], firstRound: true,
    });
    const body = await drainRound(res);
    expect(runFacilitatorSynthesis).toHaveBeenCalledTimes(1);
    expect(body.synthesis.text).toBe("synth");
  });

  it("an empty (non-throwing) turn is recorded as a notice and does NOT count as a real reply", async () => {
    runAgentTurn.mockResolvedValue({ text: "", modelPath: "claude-warm (agent-x)" });
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    const body = await drainRound(res);
    expect(body.turns).toHaveLength(1);
    expect(body.turns[0].text).toContain("no spoken");
    expect(runFacilitatorSynthesis).not.toHaveBeenCalled();
  });

  it("G2: re-applies the guard after autoPresentTurn so a pure-artifact synthesis cannot slip a blank through", async () => {
    runFacilitatorSynthesis.mockResolvedValue({ text: "::present slide only::", modelPath: "claude-warm (roundtable)" });
    extractArtifact.mockImplementation((text: string) =>
      text === "::present slide only::"
        ? { slide: { kind: "text", body: "x" }, annotations: [], cleanedText: "" }
        : { slide: null, annotations: [], cleanedText: text },
    );
    const res = await postRound({ topic: "ship?", participants: ["hephaestus"], firstRound: true });
    const body = await drainRound(res);
    expect(body.synthesis.text).toBe("(synthesis unavailable)");
  });

  it("A3: atlas is not a speaker, even if it slips into the participants list", async () => {
    planRound.mockResolvedValue({ agenda: "a", speakers: ["hephaestus", "atlas"], summons: [] });
    const res = await postRound({
      topic: "ship?", participants: ["hephaestus", "atlas"], firstRound: true,
    });
    const body = await drainRound(res);
    expect(runAgentTurn).toHaveBeenCalledTimes(1);
    expect(runAgentTurn).not.toHaveBeenCalledWith(expect.objectContaining({ agentId: "atlas" }));
    expect(body.turns.map((t) => t.agent)).toEqual(["hephaestus"]);
  });

  it("t-335 fast-follow item 4: an already-aborted signal skips perform dispatch and synthesis, and still terminates cleanly", async () => {
    // A real speak turn succeeds (realReplyCount > 0), and a perform invite is queued -
    // both the pre-perform and pre-synthesis `signal.aborted` guards would otherwise
    // fire a metered Claude call here if either guard regressed.
    partitionInvites.mockReturnValue({
      performInvites: [{ agent: "hermes", reason: "dig in", mode: "perform" as const }],
      speakInvites: [],
    });
    const events: RoundEvent[] = [];
    const controller = new AbortController();
    controller.abort();

    await runRound(
      {
        topic: "ship?",
        participants: ["hephaestus"],
        lastSpeakers: [],
        firstRound: true,
        signal: controller.signal,
      },
      (evt) => {
        events.push(evt);
      },
    );

    expect(runPerformDispatch).not.toHaveBeenCalled();
    expect(runFacilitatorSynthesis).not.toHaveBeenCalled();
    const terminal = events.filter((e) => e.type === "done" || e.type === "error");
    expect(terminal).toHaveLength(1);
    expect(terminal[0].type).toBe("done");
  });
});

describe("POST /api/roundtable heartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires a heartbeat during a long perform dispatch", async () => {
    partitionInvites.mockReturnValue({
      performInvites: [{ agent: "hermes", reason: "dig in", mode: "perform" as const }],
      speakInvites: [],
    });
    runPerformDispatch.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(
            () => resolve({ agent: "hermes", ok: true, conclusion: "done", modelPath: "claude-headless (perform)", reportId: null }),
            40_000,
          );
        }),
    );

    const { POST } = await import("./route");
    const res = await POST(new Request("http://t", { method: "POST", body: JSON.stringify({ topic: "ship?", participants: ["hephaestus"], firstRound: true }) }));

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const events: RoundEvent[] = [];
    const readLoop = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (line.trim()) events.push(JSON.parse(line));
        }
      }
    })();

    // advance past two heartbeat intervals while the perform dispatch is still pending
    await vi.advanceTimersByTimeAsync(31_000);
    expect(events.filter((e) => e.type === "heartbeat").length).toBeGreaterThanOrEqual(2);

    // let the perform dispatch (and the rest of the round) finish
    await vi.advanceTimersByTimeAsync(20_000);
    await readLoop;

    expect(events.some((e) => e.type === "done")).toBe(true);
  });
});
