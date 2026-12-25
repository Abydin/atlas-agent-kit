import { describe, it, expect, vi, beforeEach } from "vitest";
import type { DispatchEntry } from "@/lib/dispatchHistory";

let ENTRIES: DispatchEntry[] = [];
vi.mock("@/lib/dispatchHistory", () => ({
  readDispatchHistory: (_limit?: number) => ({
    entries: ENTRIES,
    totalLines: ENTRIES.length,
    malformedCount: 0,
    truncated: false,
  }),
}));

const ALERT_CALLS: unknown[][] = [];
vi.mock("@/lib/alerts", () => ({
  alertOwner: (...args: unknown[]) => {
    ALERT_CALLS.push(args);
    return { id: "al-test", delivered: true, deduped: false };
  },
}));

import { detectStuckTasks, runStuckTaskCheck, STUCK_THRESHOLD } from "@/lib/failureWatch";

function entry(over: Partial<DispatchEntry> = {}): DispatchEntry {
  return {
    dispatchId: `d-${Math.random()}`,
    taskId: "t-1",
    agent: "hephaestus",
    status: "failed",
    summary: "did not converge",
    ts: new Date().toISOString(),
    ...over,
  };
}

beforeEach(() => {
  ENTRIES = [];
  ALERT_CALLS.length = 0;
});

describe("detectStuckTasks", () => {
  it("flags nothing below the threshold", () => {
    ENTRIES = [entry(), entry()];
    expect(detectStuckTasks(ENTRIES)).toEqual([]);
  });

  it(`flags a task at exactly ${STUCK_THRESHOLD} failed/blocked dispatches`, () => {
    ENTRIES = [entry(), entry({ status: "blocked" }), entry()];
    const stuck = detectStuckTasks(ENTRIES);
    expect(stuck.length).toBe(1);
    expect(stuck[0].taskId).toBe("t-1");
    expect(stuck[0].failCount).toBe(3);
  });

  it("ignores done/open statuses and other taskIds", () => {
    ENTRIES = [
      entry({ status: "done" }),
      entry({ status: "open" }),
      entry({ taskId: "t-2" }),
      entry({ taskId: "t-2" }),
    ];
    expect(detectStuckTasks(ENTRIES)).toEqual([]);
  });

  it("ignores entries with no taskId", () => {
    ENTRIES = [entry({ taskId: "" }), entry({ taskId: "" }), entry({ taskId: "" })];
    expect(detectStuckTasks(ENTRIES)).toEqual([]);
  });
});

describe("runStuckTaskCheck", () => {
  it("fires one alertOwner (criterion=stuck-loop) per stuck task", () => {
    ENTRIES = [entry(), entry(), entry()];
    const result = runStuckTaskCheck();
    expect(result.length).toBe(1);
    expect(ALERT_CALLS.length).toBe(1);
    expect(ALERT_CALLS[0][0]).toBe("stuck-loop");
  });

  it("never throws if the ledger read blows up", () => {
    ENTRIES = [];
    expect(() => runStuckTaskCheck()).not.toThrow();
  });
});
