import { describe, it, expect, vi, beforeEach } from "vitest";
import { runRound, type RoundEvent } from "@/lib/roundtableStream";

/**
 * Integration coverage for the Phase 2.5b planner<->stream wiring (t-337 commit 3/3).
 * Unlike app/api/roundtable/route.test.ts (which mocks partitionInvites outright to
 * assert on the surrounding control flow), this file keeps the REAL partitionInvites
 * from lib/roundtableFacilitator so the planned-summons merge (planned summons first,
 * ahead of the reactive ::invite markers, before partitionInvites runs) is exercised
 * end-to-end - dedup precedence and the perform cap are real, not asserted-via-mock.
 */

const readRuntime = vi.fn();
const registerSession = vi.fn();
const extractArtifact = vi.fn();
const extractInvites = vi.fn();
const loadAgents = vi.fn();
const resolveTurnTier = vi.fn();
const runAgentTurn = vi.fn();
const runFacilitatorSynthesis = vi.fn();
const planRound = vi.fn();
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
vi.mock("@/lib/pantheon", () => ({
  loadAgents: () => loadAgents(),
  loadAgentCharter: () => null,
}));
vi.mock("@/lib/agents", () => ({
  AGENT_NAMES: ["atlas", "hephaestus", "athena", "hermes", "ares", "apollo", "pheme"],
}));
vi.mock("@/lib/roundtableContext", () => ({
  selectTopicContext: (input: { source: string; projectContext?: string }) => ({
    injectBoard: input.source === "board",
    contextText: input.projectContext ?? "",
  }),
}));
vi.mock("@/lib/roundtablePerform", () => ({
  runPerformDispatch: (...a: unknown[]) => runPerformDispatch(...a),
}));
// Partial mock: keep the REAL partitionInvites so the planned/reactive merge is a true
// integration test; only the LLM/session-facing pieces are stubbed.
vi.mock("@/lib/roundtableFacilitator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/roundtableFacilitator")>();
  return {
    ...actual,
    resolveTurnTier: (...a: unknown[]) => resolveTurnTier(...a),
    planRound: (...a: unknown[]) => planRound(...a),
    runAgentTurn: (...a: unknown[]) => runAgentTurn(...a),
    runFacilitatorSynthesis: (...a: unknown[]) => runFacilitatorSynthesis(...a),
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  readRuntime.mockReturnValue({});
  loadAgents.mockReturnValue([{ name: "Hephaestus", status: "active", role: "Builder", color: "#f80" }]);
  extractArtifact.mockImplementation((text: string) => ({ slide: null, annotations: [], cleanedText: text }));
  extractInvites.mockImplementation((text: string) => ({ invites: [], cleanedText: text }));
  resolveTurnTier.mockReturnValue({ useClaude: true, capped: false, modelPath: "claude-warm (roundtable)" });
  planRound.mockResolvedValue({ agenda: "a", speakers: ["hephaestus"], summons: [] });
  runAgentTurn.mockResolvedValue({ text: "an agent reply", modelPath: "claude-warm (agent-x)" });
  runFacilitatorSynthesis.mockResolvedValue({ text: "synth", modelPath: "claude-warm (roundtable)" });
  runPerformDispatch.mockResolvedValue({
    agent: "x",
    ok: true,
    conclusion: "done",
    modelPath: "claude-headless (perform)",
    reportId: null,
  });
});

async function collectEvents(params: Parameters<typeof runRound>[0]): Promise<RoundEvent[]> {
  const events: RoundEvent[] = [];
  await runRound(params, (evt) => {
    events.push(evt);
  });
  return events;
}

const baseParams = {
  topic: "ship?",
  participants: ["hephaestus"],
  lastSpeakers: [],
  firstRound: true,
};

describe("runRound: planned-summons integration (real partitionInvites)", () => {
  it("fires a perform_start for a planned perform summon of a NON-seated agent", async () => {
    planRound.mockResolvedValue({
      agenda: "a",
      speakers: ["hephaestus"],
      summons: [{ agent: "ares", mode: "perform" as const, reason: "check exposure" }],
    });
    const events = await collectEvents(baseParams);
    const start = events.find((e) => e.type === "perform_start");
    expect(start).toMatchObject({ type: "perform_start", agent: "ares", reason: "check exposure" });
  });

  it("planned wins dedup precedence over a same-round reactive ::invite for the same agent (single perform)", async () => {
    planRound.mockResolvedValue({
      agenda: "a",
      speakers: ["hephaestus"],
      summons: [{ agent: "ares", mode: "perform" as const, reason: "planned reason" }],
    });
    extractInvites.mockImplementation((text: string) => ({
      invites: [{ agent: "ares", reason: "reactive reason", mode: "speak" as const }],
      cleanedText: text,
    }));
    const events = await collectEvents(baseParams);
    const starts = events.filter((e) => e.type === "perform_start");
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ agent: "ares", reason: "planned reason" });
    // planned resolved ares to perform, so it must NOT also show up seated for next round.
    const invited = events.find((e) => e.type === "invited");
    expect(invited).toMatchObject({ type: "invited", agents: [] });
  });

  it("drops a planned perform over the per-round cap as perform_dropped", async () => {
    planRound.mockResolvedValue({
      agenda: "a",
      speakers: ["hephaestus"],
      summons: [
        { agent: "ares", mode: "perform" as const, reason: "one" },
        { agent: "apollo", mode: "perform" as const, reason: "two" },
        { agent: "pheme", mode: "perform" as const, reason: "three" }, // over PERFORM_CAP_PER_ROUND (2)
      ],
    });
    const events = await collectEvents(baseParams);
    const starts = events.filter((e) => e.type === "perform_start");
    const dropped = events.filter((e) => e.type === "perform_dropped");
    expect(starts).toHaveLength(2);
    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toMatchObject({ type: "perform_dropped", agent: "pheme" });
  });

  it("the plan RoundEvent carries the planned summons", async () => {
    const summons = [{ agent: "ares", mode: "perform" as const, reason: "check exposure" }];
    planRound.mockResolvedValue({ agenda: "a", speakers: ["hephaestus"], summons });
    const events = await collectEvents(baseParams);
    const plan = events.find((e) => e.type === "plan");
    expect(plan).toMatchObject({ type: "plan", agenda: "a", speakers: ["hephaestus"], summons });
  });

  it("passes runtime + signal + an empty transcript through to planRound", async () => {
    const controller = new AbortController();
    await collectEvents({ ...baseParams, signal: controller.signal });
    expect(planRound).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: "ship?",
        participants: ["hephaestus"],
        runtime: expect.anything(),
        signal: controller.signal,
        transcript: [],
      }),
    );
  });
});
