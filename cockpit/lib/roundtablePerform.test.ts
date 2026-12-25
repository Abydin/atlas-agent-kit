import { describe, test, expect, vi, beforeEach } from "vitest";

const { runHeadlessDispatch, resolveAgentRoute, appendReport } = vi.hoisted(() => ({
  runHeadlessDispatch: vi.fn(),
  resolveAgentRoute: vi.fn(),
  appendReport: vi.fn(() => true),
}));

vi.mock("@/lib/bridge", () => ({ runHeadlessDispatch }));
vi.mock("@/lib/reports", () => ({
  appendReport,
  newReportId: () => "rep-test",
  REPORT_BODY_CAP_BYTES: 4096,
}));
vi.mock("@/lib/modelRouting", async () => {
  const actual = await vi.importActual<typeof import("@/lib/modelRouting")>("@/lib/modelRouting");
  return { ...actual, resolveAgentRoute };
});
vi.mock("@/lib/model", () => ({
  readRuntime: () => ({}),
  isClaudeCapped: () => false,
}));

import { runPerformDispatch, buildPerformPrompt } from "./roundtablePerform";
import { ParkedAgentError } from "@/lib/modelRouting";

beforeEach(() => {
  vi.clearAllMocks();
  resolveAgentRoute.mockReturnValue({ provider: "claude", model: undefined, env: {}, args: [] });
});

test("success: distills a CONCLUSION line and writes a Report", async () => {
  runHeadlessDispatch.mockResolvedValue({
    answer: "I read auth.ts.\nCONCLUSION: the token TTL is 15m, refresh is missing.",
    error: null, agent: "ares", dispatchId: "d1", taskId: "roundtable-perform",
  });
  const r = await runPerformDispatch({ agent: "ares", reason: "check auth", topic: "security" });
  expect(r.ok).toBe(true);
  expect(r.conclusion).toBe("the token TTL is 15m, refresh is missing.");
  expect(r.reportId).not.toBeNull();
  expect(appendReport).toHaveBeenCalledOnce();
});

test("success without CONCLUSION: is NOT accepted as ok:true", async () => {
  runHeadlessDispatch.mockResolvedValue({ answer: "Short finding here.", error: null, agent: "ares", dispatchId: "d2" });
  const r = await runPerformDispatch({ agent: "ares", reason: "x", topic: "t" });
  expect(r.ok).toBe(false);
  expect(r.conclusion).toContain("no distilled conclusion");
  expect(appendReport).not.toHaveBeenCalled();
});

test("dispatch error: honest non-fabricated notice, no Report", async () => {
  runHeadlessDispatch.mockResolvedValue({ answer: null, error: "boom", agent: "ares", dispatchId: "d3" });
  const r = await runPerformDispatch({ agent: "ares", reason: "x", topic: "t" });
  expect(r.ok).toBe(false);
  expect(r.conclusion).toContain("could not complete");
  expect(appendReport).not.toHaveBeenCalled();
});

test("empty answer: treated as failure, not a blank success", async () => {
  runHeadlessDispatch.mockResolvedValue({ answer: "   ", error: null, agent: "ares", dispatchId: "d4" });
  const r = await runPerformDispatch({ agent: "ares", reason: "x", topic: "t" });
  expect(r.ok).toBe(false);
});

test("parked agent: honest notice, dispatch never called", async () => {
  resolveAgentRoute.mockImplementation(() => { throw new ParkedAgentError("ares", "2026-07-15T12:00:00Z"); });
  const r = await runPerformDispatch({ agent: "ares", reason: "x", topic: "t" });
  expect(r.ok).toBe(false);
  expect(r.conclusion).toMatch(/parked|deferred/i);
  expect(runHeadlessDispatch).not.toHaveBeenCalled();
});

test("oversized answer with CONCLUSION: still writes exactly one Report", async () => {
  const big = "x".repeat(5000);
  runHeadlessDispatch.mockResolvedValue({
    answer: `${big}\nCONCLUSION: the oversized finding was distilled fine.`,
    error: null, agent: "ares", dispatchId: "d5",
  });
  const r = await runPerformDispatch({ agent: "ares", reason: "x", topic: "t" });
  expect(r.ok).toBe(true);
  expect(r.conclusion).toBe("the oversized finding was distilled fine.");
  expect(appendReport).toHaveBeenCalledOnce();
  expect(r.reportId).not.toBeNull();
});

test("timeout: honest non-fabricated notice", async () => {
  runHeadlessDispatch.mockReturnValue(new Promise(() => {})); // never resolves
  const r = await runPerformDispatch({ agent: "ares", reason: "x", topic: "t", timeoutMs: 20 });
  expect(r.ok).toBe(false);
  expect(r.conclusion).toMatch(/in time/);
  expect(appendReport).not.toHaveBeenCalled();
});

test("buildPerformPrompt names the agent's real-tool contract and the CONCLUSION line", () => {
  const p = buildPerformPrompt("security review", "threat-model tokens");
  expect(p).toMatch(/CONCLUSION:/);
  expect(p).toContain("threat-model tokens");
});
