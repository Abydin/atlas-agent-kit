import { describe, it, expect, vi, beforeEach } from "vitest";

// t-278 - the busy-guard in front of restartAtlasSession's UNCONDITIONAL kill.
// restartAtlasSession genuinely kills the live `atlas` tmux session (the human's
// own conversation), so it - and the pane-read helpers - are mocked here rather
// than exercised for real. See the route's own docblock for the control flow this
// asserts: busy/prompt + no force -> 409, nothing persisted, restart never called;
// force:true -> proceeds regardless; idle -> proceeds as before.

import type { PendingPrompt } from "@/lib/bridge";

const restartAtlasSession = vi.fn();
const sessionAlive = vi.fn(async () => true);
const capturePane = vi.fn(async () => "idle pane\n");
const isBusy = vi.fn(() => false);
const detectPrompt = vi.fn<(pane: string) => PendingPrompt | null>(() => null);

vi.mock("@/lib/bridge", () => ({
  restartAtlasSession: (...args: unknown[]) => restartAtlasSession(...args),
  sessionAlive: (...args: unknown[]) => sessionAlive(...args),
  capturePane: (...args: unknown[]) => capturePane(...args),
  isBusy: (...args: unknown[]) => isBusy(...args),
  detectPrompt: (...args: unknown[]) => detectPrompt(...args),
}));

const readJsonStore = vi.fn(() => ({}));
const writeJsonAtomic = vi.fn();

vi.mock("@/lib/jsonStore", () => ({
  readJsonStore: (...args: unknown[]) => readJsonStore(...args),
  writeJsonAtomic: (...args: unknown[]) => writeJsonAtomic(...args),
}));

vi.mock("@/lib/paths", () => ({
  paths: { runtime: "/fake/runtime.json" },
}));

import { POST } from "./route";

function post(body: Record<string, unknown>) {
  return POST(
    new Request("http://localhost/api/atlas/permission-mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  restartAtlasSession.mockResolvedValue({ killed: true });
  capturePane.mockResolvedValue("idle pane\n");
  isBusy.mockReturnValue(false);
  detectPrompt.mockReturnValue(null);
});

describe("POST /api/atlas/permission-mode busy-guard (t-278)", () => {
  it("busy pane + no force: 409 needsConfirm, mode NOT persisted, restart NOT called", async () => {
    isBusy.mockReturnValue(true);
    const res = await post({ mode: "acceptEdits" });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, busy: true, needsConfirm: true });
    expect(writeJsonAtomic).not.toHaveBeenCalled();
    expect(restartAtlasSession).not.toHaveBeenCalled();
  });

  it("pending prompt + no force: 409 needsConfirm, mode NOT persisted, restart NOT called", async () => {
    detectPrompt.mockReturnValue({ raw: "Do you want to...", options: ["1. Yes", "2. No"], detectedAt: Date.now() });
    const res = await post({ mode: "plan" });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.needsConfirm).toBe(true);
    expect(writeJsonAtomic).not.toHaveBeenCalled();
    expect(restartAtlasSession).not.toHaveBeenCalled();
  });

  it("busy pane + force:true: proceeds - persists and restarts", async () => {
    isBusy.mockReturnValue(true);
    const res = await post({ mode: "acceptEdits", force: true });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(writeJsonAtomic).toHaveBeenCalledTimes(1);
    expect(restartAtlasSession).toHaveBeenCalledTimes(1);
  });

  it("idle pane, no force: proceeds - persists and restarts as before", async () => {
    const res = await post({ mode: "manual" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(writeJsonAtomic).toHaveBeenCalledTimes(1);
    expect(restartAtlasSession).toHaveBeenCalledTimes(1);
  });
});
