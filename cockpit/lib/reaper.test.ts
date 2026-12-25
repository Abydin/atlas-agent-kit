import { expect, test } from "vitest";
import { computeReapPlan, PROTECTED_SESSIONS, type LedgerRec, type TaskLite } from "./reaper";

// Phase 2 session reaper - close-on-done policy (pure, no tmux).
// Design: docs/closed-loop-lifecycle-design.md §5. The hard safety rules:
//   1. close only on POSITIVE signal (terminal ledger record AND task at terminal col)
//   2. never close a session with another open dispatch
//   3. never close a protected session (atlas / agent-hermes live human chat)
// TOCTOU busy/prompt re-check lives in bridge.closeSession, not here.

const tasks = (rows: Array<[string, string]>): Record<string, TaskLite> =>
  Object.fromEntries(rows.map(([id, col]) => [id, { id, col }]));

// Helpers default path="tmux": only a long-lived tmux dispatch owns a closeable
// agent-<id> session. Agent-path dispatches run as ephemeral subagents that exit on
// their own - they have NO tmux session and must never trigger a reap.
const done = (taskId: string, session: string, agent = "x"): LedgerRec => ({
  dispatchId: `d-${taskId}`,
  taskId,
  agent,
  path: "tmux",
  session,
  status: "done",
  ts: "2026-06-27T00:00:00Z",
  summary: `closed ${taskId}`,
});

const open = (taskId: string, session: string, agent = "x"): LedgerRec => ({
  dispatchId: `o-${taskId}`,
  taskId,
  agent,
  path: "tmux",
  session,
  status: "open",
  ts: "2026-06-27T00:00:00Z",
  summary: "",
});

// ── positive signal: done record + task flipped to done + alive → candidate ─────
test("proposes close when ledger done AND task is at done col AND session alive", () => {
  const plan = computeReapPlan(
    [done("t-900", "agent-throwaway")],
    tasks([["t-900", "done"]]),
    ["agent-throwaway"],
  );
  expect(plan.candidates.map((c) => c.session)).toEqual(["agent-throwaway"]);
  expect(plan.candidates[0].taskId).toBe("t-900");
});

// ── (a) task still open on the board → NOT a candidate (no positive signal) ──────
test("does NOT propose close when the task is not yet flipped to done", () => {
  const plan = computeReapPlan(
    [done("t-901", "agent-throwaway")],
    tasks([["t-901", "in-progress"]]), // ledger says done, board does not agree
    ["agent-throwaway"],
  );
  expect(plan.candidates).toHaveLength(0);
  expect(plan.skipped.some((s) => /not at terminal col/.test(s.reason))).toBe(true);
});

// ── (c) agent-hermes is protected even with a done record + flipped task ───────────
test("never proposes closing agent-hermes (protected live human session)", () => {
  const plan = computeReapPlan(
    [done("t-902", "agent-hermes", "hermes")],
    tasks([["t-902", "done"]]),
    ["agent-hermes"],
  );
  expect(plan.candidates).toHaveLength(0);
  expect(plan.skipped.some((s) => s.session === "agent-hermes" && /protected/.test(s.reason))).toBe(
    true,
  );
});

test("PROTECTED_SESSIONS contains atlas and agent-hermes", () => {
  expect(PROTECTED_SESSIONS.has("atlas")).toBe(true);
  expect(PROTECTED_SESSIONS.has("agent-hermes")).toBe(true);
});

// ── another open dispatch on the same session → NOT a candidate ──────────────────
test("does NOT propose close when the session has another OPEN dispatch", () => {
  const plan = computeReapPlan(
    [done("t-903", "agent-busy"), open("t-904", "agent-busy")],
    tasks([
      ["t-903", "done"],
      ["t-904", "in-progress"],
    ]),
    ["agent-busy"],
  );
  expect(plan.candidates).toHaveLength(0);
  expect(plan.skipped.some((s) => /other open dispatch/.test(s.reason))).toBe(true);
});

// ── an open dispatch that was later closed does NOT block the reap ───────────────
test("a previously-open dispatch that has its own done record does not block", () => {
  const plan = computeReapPlan(
    [open("t-905", "agent-seq"), done("t-905", "agent-seq")],
    tasks([["t-905", "done"]]),
    ["agent-seq"],
  );
  expect(plan.candidates.map((c) => c.session)).toEqual(["agent-seq"]);
});

// ── session no longer alive → nothing to reap ───────────────────────────────────
test("does NOT propose close when the session is no longer alive", () => {
  const plan = computeReapPlan(
    [done("t-906", "agent-gone")],
    tasks([["t-906", "done"]]),
    [], // not in the live list
  );
  expect(plan.candidates).toHaveLength(0);
  expect(plan.skipped.some((s) => /not alive/.test(s.reason))).toBe(true);
});

// ── ledger references a task not on the board → skip, do not crash ───────────────
test("does NOT propose close when the ledger task is not on the board", () => {
  const plan = computeReapPlan(
    [done("t-999", "agent-orphan")],
    tasks([]),
    ["agent-orphan"],
  );
  expect(plan.candidates).toHaveLength(0);
  expect(plan.skipped.some((s) => /no task on board/.test(s.reason))).toBe(true);
});

// ── failed status maps to blocked col as its positive signal ─────────────────────
test("a failed record is a candidate only when the task is at the blocked col", () => {
  const failed: LedgerRec = { ...done("t-907", "agent-failed"), status: "failed" };
  const yes = computeReapPlan([failed], tasks([["t-907", "blocked"]]), ["agent-failed"]);
  expect(yes.candidates).toHaveLength(1);
  const no = computeReapPlan([failed], tasks([["t-907", "done"]]), ["agent-failed"]);
  expect(no.candidates).toHaveLength(0);
});

// ── a session with NO terminal record is never a candidate (empty-ledger safety) ─
test("a live session with no terminal ledger record is never a candidate", () => {
  const plan = computeReapPlan([open("t-908", "agent-chat")], tasks([["t-908", "in-progress"]]), [
    "agent-chat",
  ]);
  expect(plan.candidates).toHaveLength(0);
});

// ── dedup: two done records for the same session yield one candidate ─────────────
test("dedups to one candidate per session", () => {
  const plan = computeReapPlan(
    [done("t-909", "agent-dup"), done("t-910", "agent-dup")],
    tasks([
      ["t-909", "done"],
      ["t-910", "done"],
    ]),
    ["agent-dup"],
  );
  expect(plan.candidates.map((c) => c.session)).toEqual(["agent-dup"]);
});

// ── derive session from agent when a TMUX record carries no session field ──────────
test("derives the session from the agent id when a tmux record omits session", () => {
  const rec: LedgerRec = { ...done("t-911", "", "athena"), session: "" };
  const plan = computeReapPlan([rec], tasks([["t-911", "done"]]), ["agent-athena"]);
  expect(plan.candidates.map((c) => c.session)).toEqual(["agent-athena"]);
});

// ── agent-path completion must NEVER reap the agent's cockpit tmux chat (rule #4) ───
test("never proposes closing on an agent-path completion, even if agent-<id> is alive", () => {
  const rec: LedgerRec = {
    dispatchId: "d-agent",
    taskId: "t-912",
    agent: "hephaestus",
    path: "agent",
    session: "",
    status: "done",
    ts: "2026-06-27T00:00:00Z",
    summary: "agent subagent done",
  };
  const plan = computeReapPlan([rec], tasks([["t-912", "done"]]), ["agent-hephaestus"]);
  expect(plan.candidates).toHaveLength(0);
});

// ── a record with no path at all is treated conservatively: not reapable ─────────
test("does NOT propose close when the record has no path (conservative)", () => {
  const rec: LedgerRec = {
    dispatchId: "d-nopath",
    taskId: "t-913",
    agent: "hephaestus",
    session: "agent-hephaestus",
    status: "done",
    ts: "2026-06-27T00:00:00Z",
    summary: "no path field",
  };
  const plan = computeReapPlan([rec], tasks([["t-913", "done"]]), ["agent-hephaestus"]);
  expect(plan.candidates).toHaveLength(0);
});
