import { describe, it, expect, vi, beforeEach } from "vitest";

const { resolveAgentRoute, isClaudeCapped, ParkedAgentError, DeferredAgentError } = vi.hoisted(() => {
  class ParkedAgentError extends Error {}
  class DeferredAgentError extends Error {}
  return {
    resolveAgentRoute: vi.fn(),
    isClaudeCapped: vi.fn(),
    ParkedAgentError,
    DeferredAgentError,
  };
});

vi.mock("@/lib/modelRouting", () => ({
  resolveAgentRoute: (...a: unknown[]) => resolveAgentRoute(...a),
  ParkedAgentError,
  DeferredAgentError,
}));
const runWithStdin = vi.fn();
const selectAgents = vi.fn();

vi.mock("@/lib/model", () => ({
  isClaudeCapped: (...a: unknown[]) => isClaudeCapped(...a),
  readRuntime: () => ({}),
  runWithStdin: (...a: unknown[]) => runWithStdin(...a),
  PYTHON: "python3",
}));
vi.mock("@/lib/roundtable", () => ({
  selectAgents: (...a: unknown[]) => selectAgents(...a),
}));
const ensureRoundtableSession = vi.fn();
const sendAndAwaitReply = vi.fn();
const ensureSession = vi.fn();
const waitForReady = vi.fn();
vi.mock("@/lib/bridge", () => ({
  ensureRoundtableSession: (...a: unknown[]) => ensureRoundtableSession(...a),
  sendAndAwaitReply: (...a: unknown[]) => sendAndAwaitReply(...a),
  ensureSession: (...a: unknown[]) => ensureSession(...a),
  waitForReady: (...a: unknown[]) => waitForReady(...a),
}));
const loadAgentCharter = vi.fn();
vi.mock("@/lib/pantheon", () => ({
  loadAgentCharter: (...a: unknown[]) => loadAgentCharter(...a),
}));

import {
  resolveTurnTier,
  planRoundHeuristic,
  planRoundLLM,
  planRound,
  runFacilitatorSynthesis,
  buildOpinionPrompt,
  runAgentTurn,
  partitionInvites,
  parsePlanJson,
  validatePlan,
} from "./roundtableFacilitator";

const AGENTS = [
  { name: "Hephaestus", status: "active", role: "Builder", color: "#f80" },
  { name: "Athena", status: "active", role: "Architect", color: "#08f" },
  { name: "Hermes", status: "active", role: "Scout", color: "#0f8" },
];

beforeEach(() => {
  vi.clearAllMocks();
  isClaudeCapped.mockReturnValue(false);
  resolveAgentRoute.mockReturnValue({ provider: "claude", env: {}, args: [] });
  ensureRoundtableSession.mockResolvedValue("roundtable");
  ensureSession.mockResolvedValue("agent-hephaestus");
  waitForReady.mockResolvedValue(true);
  loadAgentCharter.mockReturnValue(null);
});

describe("resolveTurnTier", () => {
  it("uses real Claude when atlas routes to the claude provider (uncapped)", () => {
    resolveAgentRoute.mockReturnValue({ provider: "claude", env: {}, args: [] });
    const t = resolveTurnTier("atlas");
    expect(t.useClaude).toBe(true);
    expect(t.capped).toBe(false);
    expect(t.modelPath).toContain("claude");
  });

  it("drops to the free floor when atlas routes to openrouter (capped)", () => {
    resolveAgentRoute.mockReturnValue({ provider: "openrouter", model: "minimax/minimax-m3", env: {}, args: [] });
    isClaudeCapped.mockReturnValue(true);
    const t = resolveTurnTier("atlas");
    expect(t.useClaude).toBe(false);
    expect(t.capped).toBe(true);
  });

  it("drops to the free floor when routing parks (short reset)", () => {
    resolveAgentRoute.mockImplementation(() => { throw new ParkedAgentError("parked"); });
    isClaudeCapped.mockReturnValue(true);
    const t = resolveTurnTier("atlas");
    expect(t.useClaude).toBe(false);
  });

  it("uses real Claude for an agent (not just atlas) when it routes to claude uncapped", () => {
    resolveAgentRoute.mockReturnValue({ provider: "claude", env: {}, args: [] });
    const t = resolveTurnTier("hephaestus");
    expect(t.useClaude).toBe(true);
    expect(resolveAgentRoute).toHaveBeenCalledWith("hephaestus", expect.anything());
    expect(t.modelPath).toContain("agent-hephaestus");
  });

  it("drops a capped agent to the free floor", () => {
    resolveAgentRoute.mockReturnValue({ provider: "openrouter", model: "x", env: {}, args: [] });
    isClaudeCapped.mockReturnValue(true);
    const t = resolveTurnTier("athena");
    expect(t.useClaude).toBe(false);
    expect(t.capped).toBe(true);
  });

  it("drops a capped agent to the free floor when its route DEFERS", () => {
    resolveAgentRoute.mockImplementation(() => { throw new DeferredAgentError("deferred"); });
    isClaudeCapped.mockReturnValue(true);
    const t = resolveTurnTier("ares");
    expect(t.useClaude).toBe(false);
  });
});

describe("planRoundHeuristic", () => {
  it("first round: everyone speaks, in roster order", () => {
    const plan = planRoundHeuristic({
      topic: "ship it?", participants: ["hephaestus", "athena", "hermes"],
      agents: AGENTS, lastSpeakers: [], firstRound: true,
    });
    expect(plan.speakers).toEqual(["hephaestus", "athena", "hermes"]);
    expect(plan.agenda).toBe("ship it?");
    expect(plan.summons).toEqual([]);
    expect(selectAgents).not.toHaveBeenCalled();
  });

  it("follow-up with >2 participants delegates to selectAgents", () => {
    selectAgents.mockReturnValue(["athena", "hermes"]);
    const plan = planRoundHeuristic({
      topic: "who reviews?", participants: ["hephaestus", "athena", "hermes"],
      agents: AGENTS, lastSpeakers: ["hephaestus"], firstRound: false,
    });
    expect(plan.speakers).toEqual(["athena", "hermes"]);
    expect(plan.summons).toEqual([]);
    expect(selectAgents).toHaveBeenCalledOnce();
  });
});

describe("runFacilitatorSynthesis", () => {
  it("uncapped: synthesizes via the warm roundtable session (not headless -p)", async () => {
    sendAndAwaitReply.mockResolvedValue("The table agreed to ship.");
    const out = await runFacilitatorSynthesis({
      topic: "ship?", replies: [{ agent: "athena", text: "yes" }],
      useClaude: true, projectContext: "", injectBoard: true,
    });
    expect(out.text).toBe("The table agreed to ship.");
    expect(out.modelPath).toContain("claude");
    expect(ensureRoundtableSession).toHaveBeenCalledOnce();
    expect(sendAndAwaitReply).toHaveBeenCalledOnce();
    expect(sendAndAwaitReply.mock.calls[0][0]).toBe("roundtable"); // the ensured session
    expect(runWithStdin).not.toHaveBeenCalled();
  });

  it("uncapped: prepends the Facilitator system prompt to the synthesis prompt", async () => {
    sendAndAwaitReply.mockResolvedValue("ok");
    await runFacilitatorSynthesis({
      topic: "ship?", replies: [{ agent: "athena", text: "yes" }],
      useClaude: true, projectContext: "", injectBoard: true,
    });
    const sentPrompt = sendAndAwaitReply.mock.calls[0][1] as string;
    expect(sentPrompt).toContain("You are Atlas, the Facilitator");
    expect(sentPrompt).toContain('Topic: "ship?"');
  });

  it("capped: synthesizes on the free floor engine with agent=atlas and inject_board", async () => {
    runWithStdin.mockResolvedValue("Free-floor synthesis.\n");
    const out = await runFacilitatorSynthesis({
      topic: "ship?", replies: [{ agent: "athena", text: "yes" }],
      useClaude: false, projectContext: "notes", injectBoard: false,
    });
    expect(out.text).toBe("Free-floor synthesis.");
    expect(sendAndAwaitReply).not.toHaveBeenCalled();
    const [, , payloadStr] = runWithStdin.mock.calls[0];
    const payload = JSON.parse(payloadStr as string);
    expect(payload.agent).toBe("atlas");
    expect(payload.inject_board).toBe(false);
    expect(payload.projectContext).toBe("notes");
  });

  it("G1: passes a timeoutMs to sendAndAwaitReply, defaulting to 120000", async () => {
    sendAndAwaitReply.mockResolvedValue("ok");
    await runFacilitatorSynthesis({
      topic: "ship?", replies: [{ agent: "athena", text: "yes" }],
      useClaude: true, projectContext: "", injectBoard: true,
    });
    const opts = sendAndAwaitReply.mock.calls[0][2];
    expect(opts).toMatchObject({ timeoutMs: 120000 });
  });

  it("G1: honors a caller-supplied timeoutMs override", async () => {
    sendAndAwaitReply.mockResolvedValue("ok");
    await runFacilitatorSynthesis({
      topic: "ship?", replies: [{ agent: "athena", text: "yes" }],
      useClaude: true, projectContext: "", injectBoard: true, timeoutMs: 10_000,
    });
    const opts = sendAndAwaitReply.mock.calls[0][2];
    expect(opts).toMatchObject({ timeoutMs: 10_000 });
  });

  it("G2: uncapped empty reply returns an honest unavailable notice, not blank text", async () => {
    sendAndAwaitReply.mockResolvedValue("   ");
    const out = await runFacilitatorSynthesis({
      topic: "ship?", replies: [{ agent: "athena", text: "yes" }],
      useClaude: true, projectContext: "", injectBoard: true,
    });
    expect(out.text).toBe("(synthesis unavailable)");
  });

  it("uncapped: a warm-session failure PROPAGATES so the route renders its honest notice", async () => {
    sendAndAwaitReply.mockRejectedValue(new Error("no complete reply within 45000ms"));
    await expect(
      runFacilitatorSynthesis({
        topic: "ship?", replies: [{ agent: "athena", text: "yes" }],
        useClaude: true, projectContext: "", injectBoard: true,
      }),
    ).rejects.toThrow(/no complete reply/);
  });

  it("G2: capped empty output returns an honest unavailable notice, not blank text", async () => {
    runWithStdin.mockResolvedValue("");
    const out = await runFacilitatorSynthesis({
      topic: "ship?", replies: [{ agent: "athena", text: "yes" }],
      useClaude: false, projectContext: "", injectBoard: false,
    });
    expect(out.text).toBe("(synthesis unavailable)");
  });
});

describe("buildOpinionPrompt", () => {
  it("frames the ask, carries the topic, and appends context when present", () => {
    const p = buildOpinionPrompt("ship the warm session?", "board: 3 open tasks");
    expect(p).toContain('Topic: "ship the warm session?"');
    expect(p).toContain("board: 3 open tasks");
    expect(p).toMatch(/in-character|your specialty|concise/i);
  });

  it("omits the context section entirely when context is blank", () => {
    const p = buildOpinionPrompt("ship?", "   ");
    expect(p).not.toMatch(/Context:/);
    expect(p).toContain('Topic: "ship?"');
  });
});

describe("runAgentTurn", () => {
  const claudeTier = { useClaude: true, capped: false, modelPath: "claude-warm (agent-hephaestus)" };
  const freeTier = { useClaude: false, capped: true, modelPath: "openrouter-free (roundtable_engine)" };

  it("uncapped: warms the agent's OWN fenced session and asks for its opinion", async () => {
    ensureSession.mockResolvedValue("agent-hephaestus");
    sendAndAwaitReply.mockResolvedValue("Ship it; the warm path halves latency.");
    const out = await runAgentTurn({
      agentId: "hephaestus", topic: "ship?", contextText: "", injectBoard: true, tier: claudeTier,
    });
    expect(out.text).toBe("Ship it; the warm path halves latency.");
    expect(out.modelPath).toContain("agent-hephaestus");
    expect(ensureSession).toHaveBeenCalledWith("hephaestus");
    expect(waitForReady).toHaveBeenCalledWith("agent-hephaestus", 30_000);
    expect(sendAndAwaitReply.mock.calls[0][0]).toBe("agent-hephaestus");
    expect(sendAndAwaitReply.mock.calls[0][1]).toContain('Topic: "ship?"');
    expect(runWithStdin).not.toHaveBeenCalled();
  });

  it("uncapped: passes DEFAULT_AGENT_TURN_TIMEOUT_MS (120000) unless overridden", async () => {
    sendAndAwaitReply.mockResolvedValue("ok");
    await runAgentTurn({ agentId: "athena", topic: "t", contextText: "", injectBoard: false, tier: claudeTier });
    expect(sendAndAwaitReply.mock.calls[0][2]).toMatchObject({ timeoutMs: 120_000 });
    sendAndAwaitReply.mockClear();
    await runAgentTurn({ agentId: "athena", topic: "t", contextText: "", injectBoard: false, tier: claudeTier, timeoutMs: 5_000 });
    expect(sendAndAwaitReply.mock.calls[0][2]).toMatchObject({ timeoutMs: 5_000 });
  });

  it("uncapped: an empty warm reply comes back as a blank string (route treats it as no-reply)", async () => {
    sendAndAwaitReply.mockResolvedValue("   ");
    const out = await runAgentTurn({ agentId: "hermes", topic: "t", contextText: "", injectBoard: false, tier: claudeTier });
    expect(out.text).toBe("");
  });

  it("uncapped: a warm-session failure PROPAGATES so the route records an honest notice", async () => {
    sendAndAwaitReply.mockRejectedValue(new Error("no complete reply within 120000ms"));
    await expect(
      runAgentTurn({ agentId: "hermes", topic: "t", contextText: "", injectBoard: false, tier: claudeTier }),
    ).rejects.toThrow(/no complete reply/);
  });

  it("A1: throws a specific error when waitForReady never confirms the session", async () => {
    waitForReady.mockResolvedValue(false);
    await expect(
      runAgentTurn({ agentId: "hephaestus", topic: "t", contextText: "", injectBoard: false, tier: claudeTier }),
    ).rejects.toThrow(/not ready/);
    expect(sendAndAwaitReply).not.toHaveBeenCalled();
  });

  it("capped: runs the free floor engine as the agent, honoring inject_board, no session spawn", async () => {
    runWithStdin.mockResolvedValue("Free-floor opinion.\n");
    const out = await runAgentTurn({
      agentId: "hephaestus", topic: "ship?", contextText: "notes", injectBoard: true, tier: freeTier,
    });
    expect(out.text).toBe("Free-floor opinion.");
    expect(ensureSession).not.toHaveBeenCalled();
    expect(sendAndAwaitReply).not.toHaveBeenCalled();
    const [, , payloadStr] = runWithStdin.mock.calls[0];
    const payload = JSON.parse(payloadStr as string);
    expect(payload.agent).toBe("hephaestus");
    expect(payload.inject_board).toBe(true);
    expect(payload.projectContext).toBe("notes");
    // parallel design: independent turns, so NO prior-reply threading in the messages.
    expect(payload.messages).toEqual([{ role: "user", content: "ship?" }]);
  });
});

describe("partitionInvites", () => {
  it("splits perform vs speak, dedupes, drops seated + atlas", () => {
    const invites = [
      { agent: "ares", reason: "a", mode: "perform" as const },
      { agent: "ares", reason: "dup", mode: "perform" as const },
      { agent: "hermes", reason: "", mode: "speak" as const },
      { agent: "athena", reason: "", mode: "speak" as const }, // already seated
      { agent: "atlas", reason: "", mode: "speak" as const }, // never
    ];
    const { performInvites, speakInvites } = partitionInvites(invites, ["athena"]);
    expect(performInvites.map((i) => i.agent)).toEqual(["ares"]);
    expect(speakInvites).toEqual(["hermes"]);
  });

  it("an agent invited to both modes resolves to the first-seen mode", () => {
    const { performInvites, speakInvites } = partitionInvites(
      [
        { agent: "ares", reason: "", mode: "perform" as const },
        { agent: "ares", reason: "", mode: "speak" as const },
      ],
      [],
    );
    expect(performInvites.map((i) => i.agent)).toEqual(["ares"]);
    expect(speakInvites).toEqual([]);
  });
});

describe("parsePlanJson", () => {
  it("parses a fenced ```json block", () => {
    const raw = 'blah\n```json\n{"agenda":"a","speakers":["athena"],"summons":[]}\n```\nblah';
    expect(parsePlanJson(raw)).toEqual({ agenda: "a", speakers: ["athena"], summons: [] });
  });

  it("falls back to the first {..last } when there is no fence", () => {
    const raw = 'here is my plan: {"agenda":"a","speakers":[]} thanks';
    expect(parsePlanJson(raw)).toEqual({ agenda: "a", speakers: [] });
  });

  it("returns null on unparseable input", () => {
    expect(parsePlanJson("no json here at all")).toBeNull();
  });

  it("returns null on malformed JSON inside the fence", () => {
    expect(parsePlanJson('```json\n{"agenda": oops}\n```')).toBeNull();
  });

  it("parses a reply with raw newlines inside string literals (TUI hard-wrap scrape artifact)", () => {
    // Reproduces the live bug (t-roundtable-planner): Claude Code's TUI hard-wraps long
    // rendered text at a fixed content width, and lib/bridge.ts parseTranscript joins
    // each wrapped pane line back into one logical assistant turn with a literal "\n" -
    // landing raw, unescaped newlines INSIDE JSON string literals. Before the fix,
    // JSON.parse threw "Bad control character in string literal" on every reply whose
    // agenda/reason text was long enough to wrap, so planRound silently fell back to the
    // heuristic on every live round. This raw string is captured verbatim (embedded
    // real \n via template literal) from an actual `roundtable` warm-session reply.
    const raw = `{"agenda":"Determine whether the roundtable source actually enforces the
per-round perform-dispatch cap, grounded in the real code rather than memory.
Neither seated participant can read or verify implementation, so this round's
substance depends on a summoned code-reader.","speakers":["calliope","pheme"],"summons":[{"agent":"asclepius","mode":"perform","reason":"The topic requires opening the
actual roundtable dispatch code and confirming the per-round perform cap is
enforced."}]}`;
    const parsed = parsePlanJson(raw) as {
      agenda: string;
      speakers: string[];
      summons: Array<{ agent: string; mode: string; reason: string }>;
    } | null;
    expect(parsed).not.toBeNull();
    // The reconstructed agenda is real synthesized prose, not the bare topic, and
    // contains none of the raw control characters that broke JSON.parse.
    expect(parsed!.agenda).toContain("Determine whether the roundtable source");
    expect(parsed!.agenda).not.toContain("\n");
    expect(parsed!.speakers).toEqual(["calliope", "pheme"]);
    expect(parsed!.summons).toEqual([
      {
        agent: "asclepius",
        mode: "perform",
        reason:
          "The topic requires opening the actual roundtable dispatch code and confirming the per-round perform cap is enforced.",
      },
    ]);
  });
});

describe("validatePlan", () => {
  const baseOpts = { participants: ["athena", "hermes"], firstRound: false, topic: "ship it?" };

  it("drops unknown agents from speakers and summons", () => {
    const out = validatePlan(
      {
        agenda: "a",
        speakers: ["athena", "notagod"],
        summons: [{ agent: "notagod", mode: "perform", reason: "x" }],
      },
      baseOpts,
    );
    expect(out?.speakers).toEqual(["athena"]);
    expect(out?.summons).toEqual([]);
  });

  it("drops atlas from both speakers and summons", () => {
    const out = validatePlan(
      {
        agenda: "a",
        speakers: ["athena", "atlas"],
        summons: [{ agent: "atlas", mode: "perform", reason: "x" }],
      },
      baseOpts,
    );
    expect(out?.speakers).toEqual(["athena"]);
    expect(out?.summons).toEqual([]);
  });

  it("clamps speakers to the order-preserving intersection with participants", () => {
    const out = validatePlan(
      { agenda: "a", speakers: ["hermes", "hephaestus", "athena"], summons: [] },
      baseOpts,
    );
    // hephaestus is not a seated participant in baseOpts -> dropped; order follows participants
    expect(out?.speakers).toEqual(["athena", "hermes"]);
  });

  it("caps summons at PLAN_SUMMONS_CAP (4), dropping the rest", () => {
    const summons = ["hephaestus", "ares", "apollo", "pheme", "plutus", "hestia"].map((agent) => ({
      agent,
      mode: "perform",
      reason: "x",
    }));
    const out = validatePlan({ agenda: "a", speakers: [], summons }, baseOpts);
    expect(out).toBeNull(); // empty speakers, non-first round -> null (see below test too)
  });

  it("caps summons at 4 when speakers are non-empty", () => {
    const summons = ["hephaestus", "ares", "apollo", "pheme", "plutus", "hestia"].map((agent) => ({
      agent,
      mode: "perform",
      reason: "x",
    }));
    const out = validatePlan({ agenda: "a", speakers: ["athena"], summons }, baseOpts);
    expect(out?.summons.length).toBe(4);
  });

  it("coerces mode to perform only on the literal string, else speak", () => {
    const out = validatePlan(
      {
        agenda: "a",
        speakers: ["athena"],
        summons: [
          { agent: "hephaestus", mode: "perform", reason: "x" },
          { agent: "ares", mode: "PERFORM", reason: "y" },
          { agent: "apollo", reason: "z" },
        ],
      },
      baseOpts,
    );
    expect(out?.summons).toEqual([
      { agent: "hephaestus", mode: "perform", reason: "x" },
      { agent: "ares", mode: "speak", reason: "y" },
      { agent: "apollo", mode: "speak", reason: "z" },
    ]);
  });

  it("falls back to the topic verbatim when agenda is empty", () => {
    const out = validatePlan({ agenda: "  ", speakers: ["athena"], summons: [] }, baseOpts);
    expect(out?.agenda).toBe("ship it?");
  });

  it("firstRound: forces speakers to every seated participant, preserving summons", () => {
    const out = validatePlan(
      { agenda: "a", speakers: ["athena"], summons: [{ agent: "ares", mode: "perform", reason: "x" }] },
      { ...baseOpts, firstRound: true },
    );
    expect(out?.speakers).toEqual(["athena", "hermes"]);
    expect(out?.summons).toEqual([{ agent: "ares", mode: "perform", reason: "x" }]);
  });

  it("non-first round with empty speakers after validation returns null", () => {
    const out = validatePlan({ agenda: "a", speakers: ["notagod"], summons: [] }, baseOpts);
    expect(out).toBeNull();
  });

  it("returns null for non-object input", () => {
    expect(validatePlan(null, baseOpts)).toBeNull();
    expect(validatePlan("nope", baseOpts)).toBeNull();
  });

  it("never summons an already-seated participant", () => {
    const out = validatePlan(
      { agenda: "a", speakers: ["athena"], summons: [{ agent: "hermes", mode: "perform", reason: "x" }] },
      baseOpts,
    );
    expect(out?.summons).toEqual([]);
  });
});

describe("planRoundLLM", () => {
  const baseCall = {
    topic: "ship it?",
    participants: ["athena", "hermes"],
    agents: AGENTS,
    lastSpeakers: [],
    firstRound: false,
    transcript: [],
  };

  it("valid parse: drives the warm roundtable session and returns the validated plan", async () => {
    sendAndAwaitReply.mockResolvedValue(
      '```json\n{"agenda":"ship it","speakers":["athena"],"summons":[{"agent":"ares","mode":"perform","reason":"check exposure"}]}\n```',
    );
    const out = await planRoundLLM(baseCall);
    expect(out).toEqual({
      agenda: "ship it",
      speakers: ["athena"],
      summons: [{ agent: "ares", mode: "perform", reason: "check exposure" }],
    });
    expect(ensureRoundtableSession).toHaveBeenCalledOnce();
    expect(sendAndAwaitReply.mock.calls[0][0]).toBe("roundtable");
    expect(sendAndAwaitReply.mock.calls[0][1]).toContain('Topic: "ship it?"');
    expect(sendAndAwaitReply.mock.calls[0][2]).toMatchObject({ timeoutMs: 60_000 });
  });

  it("drops an unknown agent from the parsed speakers", async () => {
    sendAndAwaitReply.mockResolvedValue(
      '```json\n{"agenda":"a","speakers":["athena","madeupgod"],"summons":[]}\n```',
    );
    const out = await planRoundLLM(baseCall);
    expect(out?.speakers).toEqual(["athena"]);
  });

  it("clamps speakers to seated participants", async () => {
    sendAndAwaitReply.mockResolvedValue(
      '```json\n{"agenda":"a","speakers":["hermes","hephaestus","athena"],"summons":[]}\n```',
    );
    const out = await planRoundLLM(baseCall);
    expect(out?.speakers).toEqual(["athena", "hermes"]);
  });

  it("caps summons at 4", async () => {
    const summons = ["hephaestus", "ares", "apollo", "pheme", "plutus", "hestia"]
      .map((agent) => `{"agent":"${agent}","mode":"perform","reason":"x"}`)
      .join(",");
    sendAndAwaitReply.mockResolvedValue(
      `\`\`\`json\n{"agenda":"a","speakers":["athena"],"summons":[${summons}]}\n\`\`\``,
    );
    const out = await planRoundLLM(baseCall);
    expect(out?.summons.length).toBe(4);
  });

  it("drops atlas even if the LLM names it", async () => {
    sendAndAwaitReply.mockResolvedValue(
      '```json\n{"agenda":"a","speakers":["athena","atlas"],"summons":[{"agent":"atlas","mode":"speak","reason":"x"}]}\n```',
    );
    const out = await planRoundLLM(baseCall);
    expect(out?.speakers).toEqual(["athena"]);
    expect(out?.summons).toEqual([]);
  });

  it("firstRound: narrows the LLM's speaker list back to every participant, keeps summons", async () => {
    sendAndAwaitReply.mockResolvedValue(
      '```json\n{"agenda":"a","speakers":["athena"],"summons":[{"agent":"ares","mode":"perform","reason":"x"}]}\n```',
    );
    const out = await planRoundLLM({ ...baseCall, firstRound: true });
    expect(out?.speakers).toEqual(["athena", "hermes"]);
    expect(out?.summons).toEqual([{ agent: "ares", mode: "perform", reason: "x" }]);
  });

  it("returns null when the reply is unparseable", async () => {
    sendAndAwaitReply.mockResolvedValue("not json at all, sorry");
    const out = await planRoundLLM(baseCall);
    expect(out).toBeNull();
  });

  it("returns null when validation fails (empty speakers, non-first round)", async () => {
    sendAndAwaitReply.mockResolvedValue('```json\n{"agenda":"a","speakers":[],"summons":[]}\n```');
    const out = await planRoundLLM(baseCall);
    expect(out).toBeNull();
  });

  it("propagates a session/timeout failure to the caller", async () => {
    sendAndAwaitReply.mockRejectedValue(new Error("no complete reply within 60000ms"));
    await expect(planRoundLLM(baseCall)).rejects.toThrow(/no complete reply/);
  });
});

describe("planRound (async orchestrator with fallback chain)", () => {
  // 3 participants + firstRound:false so the heuristic fallback exercises the
  // selectAgents branch (not the <=2-participants "everyone speaks" short-circuit).
  const baseCall = {
    topic: "ship it?",
    participants: ["athena", "hermes", "hephaestus"],
    agents: AGENTS,
    lastSpeakers: [],
    firstRound: false,
  };

  it("uses the LLM plan when it parses and validates cleanly", async () => {
    sendAndAwaitReply.mockResolvedValue('```json\n{"agenda":"llm agenda","speakers":["athena"],"summons":[]}\n```');
    const out = await planRound(baseCall);
    expect(out).toEqual({ agenda: "llm agenda", speakers: ["athena"], summons: [] });
  });

  it("fallback-on-capped: never calls the LLM when isClaudeCapped is true", async () => {
    isClaudeCapped.mockReturnValue(true);
    selectAgents.mockReturnValue(["athena"]);
    const out = await planRound(baseCall);
    expect(sendAndAwaitReply).not.toHaveBeenCalled();
    expect(out.speakers).toEqual(["athena"]);
    expect(out.summons).toEqual([]);
  });

  it("fallback-on-parked: never calls the LLM when resolveTurnTier(atlas) routes off Claude", async () => {
    resolveAgentRoute.mockImplementation(() => { throw new ParkedAgentError("parked"); });
    isClaudeCapped.mockReturnValue(true);
    selectAgents.mockReturnValue(["athena"]);
    const out = await planRound(baseCall);
    expect(sendAndAwaitReply).not.toHaveBeenCalled();
    expect(out.summons).toEqual([]);
  });

  it("abort: never calls the LLM when signal is already aborted", async () => {
    selectAgents.mockReturnValue(["athena"]);
    const controller = new AbortController();
    controller.abort();
    const out = await planRound({ ...baseCall, signal: controller.signal });
    expect(sendAndAwaitReply).not.toHaveBeenCalled();
    expect(out.summons).toEqual([]);
  });

  it("fallback-on-error: a warm-session throw falls back to the heuristic plan", async () => {
    selectAgents.mockReturnValue(["athena"]);
    sendAndAwaitReply.mockRejectedValue(new Error("session died"));
    const out = await planRound(baseCall);
    expect(out.speakers).toEqual(["athena"]);
    expect(out.summons).toEqual([]);
  });

  it("fallback-on-unparseable: garbage reply falls back to the heuristic plan", async () => {
    selectAgents.mockReturnValue(["athena"]);
    sendAndAwaitReply.mockResolvedValue("not json");
    const out = await planRound(baseCall);
    expect(out.speakers).toEqual(["athena"]);
    expect(out.summons).toEqual([]);
  });

  it("fallback-on-empty-speakers: a non-first round with no valid speakers falls back to the heuristic", async () => {
    selectAgents.mockReturnValue(["athena"]);
    sendAndAwaitReply.mockResolvedValue('```json\n{"agenda":"a","speakers":[],"summons":[]}\n```');
    const out = await planRound(baseCall);
    expect(out.speakers).toEqual(["athena"]);
    expect(out.summons).toEqual([]);
  });

  it("never throws: an unexpected exception anywhere in the chain still resolves to the heuristic", async () => {
    ensureRoundtableSession.mockRejectedValue(new Error("boom"));
    selectAgents.mockReturnValue(["athena"]);
    await expect(planRound(baseCall)).resolves.toEqual(
      expect.objectContaining({ speakers: ["athena"], summons: [] }),
    );
  });

  it("calls the LLM on the first round too (opening summons matter)", async () => {
    sendAndAwaitReply.mockResolvedValue('```json\n{"agenda":"a","speakers":["athena"],"summons":[]}\n```');
    await planRound({ ...baseCall, firstRound: true });
    expect(sendAndAwaitReply).toHaveBeenCalledOnce();
  });
});
