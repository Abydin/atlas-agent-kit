import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));
vi.mock("@/lib/bridge", () => ({ listSessions: vi.fn() }));
vi.mock("@/lib/model", () => ({ readRuntime: vi.fn(() => ({})) }));

import { execFile } from "node:child_process";
import { listSessions } from "@/lib/bridge";
import { readRuntime } from "@/lib/model";

// promisify(execFile) calls execFile(cmd, args, opts, cb) under the hood -
// stub execFile to invoke its callback with the given stdout.
function mockLaunchctlOutput(stdout: string) {
  (execFile as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (...args: unknown[]) => {
      const cb = args[args.length - 1] as (err: unknown, res: { stdout: string; stderr: string }) => void;
      cb(null, { stdout, stderr: "" });
    },
  );
}

describe("listShells", () => {
  beforeEach(() => vi.clearAllMocks());

  it("excludes the atlas session (never touched, presence-read only per the hard constraint)", async () => {
    (listSessions as ReturnType<typeof vi.fn>).mockResolvedValue([
      { name: "atlas", created: 1, activity: 1 },
      { name: "agent-hephaestus", created: 1, activity: 1 },
    ]);
    const { listShells } = await import("./fleetExtras");
    const shells = await listShells();
    expect(shells.map((s) => s.name)).toEqual(["agent-hephaestus"]);
  });
});

describe("getMonitorRows", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reports 'off' for a monitor absent from launchctl list", async () => {
    mockLaunchctlOutput("- 0 com.atlas.cockpit\n");
    (readRuntime as ReturnType<typeof vi.fn>).mockReturnValue({});
    const { getMonitorRows } = await import("./fleetExtras");
    const rows = await getMonitorRows();
    const reaper = rows.find((r) => r.label === "reaper");
    expect(reaper).toMatchObject({ loaded: false, state: "off" });
  });

  it("reports a loaded StartInterval agent as armed even with pid '-' between ticks", async () => {
    mockLaunchctlOutput("- 0 com.atlas.reaper\n");
    (readRuntime as ReturnType<typeof vi.fn>).mockReturnValue({});
    const { getMonitorRows } = await import("./fleetExtras");
    const rows = await getMonitorRows();
    const reaper = rows.find((r) => r.label === "reaper");
    expect(reaper).toMatchObject({ loaded: true, pid: null, state: "armed" });
  });

  it("gives com.atlas.unblock a finer state: escalate-only when enabled but auto_answer is false", async () => {
    mockLaunchctlOutput("- 0 com.atlas.unblock\n");
    (readRuntime as ReturnType<typeof vi.fn>).mockReturnValue({
      unblock_enabled: true,
      unblock_auto_answer: false,
    });
    const { getMonitorRows } = await import("./fleetExtras");
    const rows = await getMonitorRows();
    const unblock = rows.find((r) => r.label === "unblock");
    expect(unblock).toMatchObject({ loaded: true, state: "escalate-only" });
  });

  it("gives com.atlas.unblock 'armed' when both gates are true", async () => {
    mockLaunchctlOutput("- 0 com.atlas.unblock\n");
    (readRuntime as ReturnType<typeof vi.fn>).mockReturnValue({
      unblock_enabled: true,
      unblock_auto_answer: true,
    });
    const { getMonitorRows } = await import("./fleetExtras");
    const rows = await getMonitorRows();
    const unblock = rows.find((r) => r.label === "unblock");
    expect(unblock).toMatchObject({ loaded: true, state: "armed" });
  });

  it("gives com.atlas.unblock 'idle' when loaded but the master switch is off", async () => {
    mockLaunchctlOutput("- 0 com.atlas.unblock\n");
    (readRuntime as ReturnType<typeof vi.fn>).mockReturnValue({ unblock_enabled: false });
    const { getMonitorRows } = await import("./fleetExtras");
    const rows = await getMonitorRows();
    const unblock = rows.find((r) => r.label === "unblock");
    expect(unblock).toMatchObject({ loaded: true, state: "idle" });
  });
});
