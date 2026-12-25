import { describe, it, expect, vi, beforeEach } from "vitest";

// t-153: shared task-store helpers extracted from app/api/tasks/route.ts so
// both the board route and the dispatch chokepoints (chat/send) mutate
// tasks.json through exactly one read/write path. flipTaskInProgress is the
// best-effort START flip: todo/backlog -> in-progress on agent dispatch, never
// clobbering an already-active or terminal column.

const readJsonStore = vi.fn();
const writeJsonAtomic = vi.fn();

vi.mock("@/lib/jsonStore", () => ({
  readJsonStore: (...args: unknown[]) => readJsonStore(...args),
  writeJsonAtomic: (...args: unknown[]) => writeJsonAtomic(...args),
}));

function task(overrides: Partial<{ id: string; col: string }> = {}) {
  return {
    id: "t-1",
    agent: "hephaestus",
    agentColor: "#888",
    project: "atlas-agent-kit",
    desc: "do the thing",
    col: "todo",
    progress: 0,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    notes: "",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("flipTaskInProgress", () => {
  it("flips a 'todo' task to 'in-progress' and persists via writeJsonAtomic", async () => {
    readJsonStore.mockReturnValue({ tasks: [task({ id: "t-1", col: "todo" })] });
    const { flipTaskInProgress } = await import("./taskStore");
    flipTaskInProgress("t-1");
    expect(writeJsonAtomic).toHaveBeenCalledTimes(1);
    const [, written] = writeJsonAtomic.mock.calls[0];
    expect(written.tasks[0].col).toBe("in-progress");
  });

  it("flips a 'backlog' task to 'in-progress'", async () => {
    readJsonStore.mockReturnValue({ tasks: [task({ id: "t-1", col: "backlog" })] });
    const { flipTaskInProgress } = await import("./taskStore");
    flipTaskInProgress("t-1");
    expect(writeJsonAtomic).toHaveBeenCalledTimes(1);
    const [, written] = writeJsonAtomic.mock.calls[0];
    expect(written.tasks[0].col).toBe("in-progress");
  });

  it("leaves an already 'in-progress' task untouched (idempotent, no write)", async () => {
    readJsonStore.mockReturnValue({ tasks: [task({ id: "t-1", col: "in-progress" })] });
    const { flipTaskInProgress } = await import("./taskStore");
    flipTaskInProgress("t-1");
    expect(writeJsonAtomic).not.toHaveBeenCalled();
  });

  it("leaves a 'done' task untouched (never clobber terminal state)", async () => {
    readJsonStore.mockReturnValue({ tasks: [task({ id: "t-1", col: "done" })] });
    const { flipTaskInProgress } = await import("./taskStore");
    flipTaskInProgress("t-1");
    expect(writeJsonAtomic).not.toHaveBeenCalled();
  });

  it("leaves a 'blocked' task untouched", async () => {
    readJsonStore.mockReturnValue({ tasks: [task({ id: "t-1", col: "blocked" })] });
    const { flipTaskInProgress } = await import("./taskStore");
    flipTaskInProgress("t-1");
    expect(writeJsonAtomic).not.toHaveBeenCalled();
  });

  it("leaves a 'cancelled' task untouched", async () => {
    readJsonStore.mockReturnValue({ tasks: [task({ id: "t-1", col: "cancelled" })] });
    const { flipTaskInProgress } = await import("./taskStore");
    flipTaskInProgress("t-1");
    expect(writeJsonAtomic).not.toHaveBeenCalled();
  });

  it("no-ops silently when the taskId is not on the board", async () => {
    readJsonStore.mockReturnValue({ tasks: [task({ id: "t-1", col: "todo" })] });
    const { flipTaskInProgress } = await import("./taskStore");
    expect(() => flipTaskInProgress("t-999")).not.toThrow();
    expect(writeJsonAtomic).not.toHaveBeenCalled();
  });

  it("no-ops silently when taskId is empty/undefined", async () => {
    readJsonStore.mockReturnValue({ tasks: [task({ id: "t-1", col: "todo" })] });
    const { flipTaskInProgress } = await import("./taskStore");
    expect(() => flipTaskInProgress("")).not.toThrow();
    expect(() => flipTaskInProgress(undefined as unknown as string)).not.toThrow();
    expect(writeJsonAtomic).not.toHaveBeenCalled();
  });

  it("never throws even if the store read itself fails (best-effort)", async () => {
    readJsonStore.mockImplementation(() => {
      throw new Error("corrupt store");
    });
    const { flipTaskInProgress } = await import("./taskStore");
    expect(() => flipTaskInProgress("t-1")).not.toThrow();
    expect(writeJsonAtomic).not.toHaveBeenCalled();
  });

  it("preserves all other fields on the flipped task (round-trips full store)", async () => {
    readJsonStore.mockReturnValue({
      tasks: [
        task({ id: "t-1", col: "todo" }),
        task({ id: "t-2", col: "done" }),
      ],
    });
    const { flipTaskInProgress } = await import("./taskStore");
    flipTaskInProgress("t-1");
    const [, written] = writeJsonAtomic.mock.calls[0];
    expect(written.tasks).toHaveLength(2);
    expect(written.tasks[0]).toMatchObject({ id: "t-1", col: "in-progress", desc: "do the thing", agent: "hephaestus" });
    expect(written.tasks[1]).toMatchObject({ id: "t-2", col: "done" });
  });
});
