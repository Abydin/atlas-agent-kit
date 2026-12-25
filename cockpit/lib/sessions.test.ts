import { describe, it, expect, vi, beforeEach } from "vitest";

const listSessions = vi.fn();
vi.mock("@/lib/bridge", () => ({ listSessions: () => listSessions() }));
let store: unknown;
vi.mock("@/lib/jsonStore", () => ({
  readJsonStore: () => store ?? { sessions: [] },
  writeJsonAtomic: (_p: string, d: unknown) => { store = d; },
}));
vi.mock("@/lib/paths", () => ({ paths: { sessions: "/fake/sessions.json" } }));

import { registerSession, reapSession, listReconciled, reapIdle } from "./sessions";

beforeEach(() => { store = { sessions: [] }; listSessions.mockReset(); });

describe("session registry reconcile", () => {
  it("adopts a live tmux session that has no record", async () => {
    listSessions.mockResolvedValue([{ name: "atlas", created: 1, activity: 2 }]);
    const list = await listReconciled();
    expect(list.find((s) => s.id === "atlas")?.kind).toBe("atlas");
    expect(list.find((s) => s.id === "atlas")?.status).toBe("live");
  });
  it("marks a non-dispatch record reaped when its tmux is gone while tmux is otherwise alive", async () => {
    registerSession({ id: "agent-hephaestus", kind: "agent", label: "Hephaestus", tmuxName: "agent-hephaestus", mode: "watch" });
    listSessions.mockResolvedValue([{ name: "atlas", created: 0, activity: 0 }]); // tmux alive, but this record's session is gone
    const list = await listReconciled();
    expect(list.find((s) => s.id === "agent-hephaestus")?.status).toBe("reaped");
  });
  it("keeps a dispatch record (tmuxName null) at its stored status", async () => {
    registerSession({ id: "dispatch-t1", kind: "dispatch", label: "build", tmuxName: null, mode: "watch", taskId: "t1" });
    listSessions.mockResolvedValue([]);
    const list = await listReconciled();
    expect(list.find((s) => s.id === "dispatch-t1")?.status).toBe("live");
  });
  it("GUARD A: never reaps atlas, even when its tmux session is gone", async () => {
    registerSession({ id: "atlas", kind: "atlas", label: "Atlas", tmuxName: "atlas", mode: "watch" });
    listSessions.mockResolvedValue([]); // tmux gone entirely
    const list = await listReconciled();
    expect(list.find((s) => s.id === "atlas")?.status).not.toBe("reaped");
  });
  it("GUARD B: does not downgrade liveness when the tmux probe is empty/failed", async () => {
    registerSession({ id: "agent-hephaestus", kind: "agent", label: "Hephaestus", tmuxName: "agent-hephaestus", mode: "watch" });
    listSessions.mockResolvedValue([]); // empty/failed probe, not genuine absence
    const list = await listReconciled();
    expect(list.find((s) => s.id === "agent-hephaestus")?.status).toBe("live");
  });
  it("GUARD C: defaults unstamped timestamps to Date.now(), never 0", () => {
    registerSession({ id: "agent-athena", kind: "agent", label: "Athena", tmuxName: "agent-athena", mode: "watch" });
    const rec = (store as { sessions: { id: string; lastActivity: number }[] }).sessions.find((s) => s.id === "agent-athena");
    expect(rec?.lastActivity).toBeGreaterThan(0);
  });
  it("GUARD D: never adopts a foreign tmux session as an agent", async () => {
    listSessions.mockResolvedValue([
      { name: "atlas", created: 1, activity: 2 },
      { name: "work", created: 1, activity: 2 },
    ]);
    const list = await listReconciled();
    expect(list.find((s) => s.id === "atlas")).toBeTruthy();
    expect(list.find((s) => s.id === "work")).toBeUndefined();
  });
});

describe("reapIdle", () => {
  it("reaps an idle agent session but never atlas", async () => {
    registerSession({ id: "atlas", kind: "atlas", label: "Atlas", tmuxName: "atlas", mode: "watch", lastActivity: 0 });
    registerSession({ id: "agent-hephaestus", kind: "agent", label: "Hephaestus", tmuxName: "agent-hephaestus", mode: "watch", lastActivity: 0 });
    listSessions.mockResolvedValue([
      { name: "atlas", created: 0, activity: 0 },
      { name: "agent-hephaestus", created: 0, activity: 0 },
    ]);
    const kill = vi.fn().mockResolvedValue(true);
    const now = 100 * 60_000;
    const reaped = await reapIdle(now, kill);
    expect(reaped).toEqual(["agent-hephaestus"]);
    expect(kill).toHaveBeenCalledWith("agent-hephaestus");
    expect(kill).not.toHaveBeenCalledWith("atlas");
  });

  it("does NOT reap an agent with recent tmux activity (FIX B: warm session honored)", async () => {
    registerSession({ id: "agent-athena", kind: "agent", label: "Athena", tmuxName: "agent-athena", mode: "watch", lastActivity: 0 });
    const now = 40 * 60_000;
    const recentActivitySec = Math.floor(now / 1000) - 60; // 1 min ago, in epoch seconds
    listSessions.mockResolvedValue([{ name: "agent-athena", created: 0, activity: recentActivitySec }]);
    const kill = vi.fn().mockResolvedValue(true);
    const reaped = await reapIdle(now, kill);
    expect(reaped).toEqual([]);
    expect(kill).not.toHaveBeenCalled();
  });

  it("adopted record lastActivity is in millis (FIX A)", async () => {
    listSessions.mockResolvedValue([{ name: "agent-x", created: 1000, activity: 2000 }]);
    const list = await listReconciled();
    expect(list.find((s) => s.id === "agent-x")?.lastActivity).toBe(2000 * 1000);
  });

  it("never idle-reaps a protected session", async () => {
    registerSession({ id: "agent-hermes", kind: "agent", label: "Hermes", tmuxName: "agent-hermes", mode: "watch", lastActivity: 0 });
    listSessions.mockResolvedValue([{ name: "agent-hermes", created: 0, activity: 0 }]);
    const kill = vi.fn().mockResolvedValue(true);
    const now = 40 * 60_000;
    const reaped = await reapIdle(now, kill, new Set(["agent-hermes"]));
    expect(reaped).toEqual([]);
    expect(kill).not.toHaveBeenCalled();
  });

  it("no-op on empty tmux probe (C1/R6: never mass-reap on a transient tmux hiccup)", async () => {
    registerSession({ id: "agent-hephaestus", kind: "agent", label: "Hephaestus", tmuxName: "agent-hephaestus", mode: "watch", lastActivity: 0 });
    listSessions.mockResolvedValue([]); // empty/failed probe
    const kill = vi.fn().mockResolvedValue(true);
    const now = 40 * 60_000;
    const reaped = await reapIdle(now, kill);
    expect(reaped).toEqual([]);
    expect(kill).not.toHaveBeenCalled();
  });

  it("does not reap a session absent from the current live probe", async () => {
    registerSession({ id: "agent-hephaestus", kind: "agent", label: "Hephaestus", tmuxName: "agent-hephaestus", mode: "watch", lastActivity: 0 });
    // probe is non-empty but does not include this record's tmuxName
    listSessions.mockResolvedValue([{ name: "atlas", created: 0, activity: 0 }]);
    const kill = vi.fn().mockResolvedValue(true);
    const now = 40 * 60_000;
    const reaped = await reapIdle(now, kill);
    expect(reaped).toEqual([]);
    expect(kill).not.toHaveBeenCalled();
  });

  it("does not mark reaped when the kill is refused", async () => {
    registerSession({ id: "agent-hephaestus", kind: "agent", label: "Hephaestus", tmuxName: "agent-hephaestus", mode: "watch", lastActivity: 0 });
    listSessions.mockResolvedValue([{ name: "agent-hephaestus", created: 0, activity: 0 }]);
    const kill = vi.fn().mockResolvedValue(false); // kill refused
    const now = 100 * 60_000;
    const reaped = await reapIdle(now, kill);
    expect(reaped).toEqual([]);
    expect(kill).toHaveBeenCalledWith("agent-hephaestus");
    const list = await listReconciled();
    expect(list.find((s) => s.id === "agent-hephaestus")?.status).not.toBe("reaped");
  });

  it("skips an interactive-mode session", async () => {
    registerSession({ id: "agent-hephaestus", kind: "agent", label: "Hephaestus", tmuxName: "agent-hephaestus", mode: "interactive", lastActivity: 0 });
    listSessions.mockResolvedValue([{ name: "agent-hephaestus", created: 0, activity: 0 }]);
    const kill = vi.fn().mockResolvedValue(true);
    const now = 40 * 60_000;
    const reaped = await reapIdle(now, kill);
    expect(reaped).toEqual([]);
    expect(kill).not.toHaveBeenCalled();
  });
});
