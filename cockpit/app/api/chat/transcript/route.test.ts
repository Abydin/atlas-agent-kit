import { describe, it, expect, vi, beforeEach } from "vitest";

// t-290: the transcript route now emits an explicit `cleared` boolean so
// CommandSpine's t-267 empty-parse guard (which holds the previous thread on
// ANY empty parse to survive mid-generation/respawn flicker) can tell a
// genuine /clear apart from those transients instead of holding the stale
// thread forever. See lib/bridge.ts `isClearedPane` for the pane-shape logic;
// this route just wires it to "empty parse AND pane genuinely settled empty".

const capturePane = vi.fn();
const detectPrompt = vi.fn(() => null);
const parseTranscript = vi.fn();
const isBusy = vi.fn(() => false);
const isClearedPane = vi.fn(() => false);
const parseContextPct = vi.fn(() => null);
const sessionAlive = vi.fn(() => true);
const sessionNameFor = vi.fn((agent: string | null) => (agent ? `agent-${agent}` : "atlas"));

vi.mock("@/lib/bridge", () => ({
  capturePane: (...args: unknown[]) => capturePane(...args),
  detectPrompt: (...args: unknown[]) => detectPrompt(...args),
  parseTranscript: (...args: unknown[]) => parseTranscript(...args),
  parseContextPct: (...args: unknown[]) => parseContextPct(...args),
  isBusy: (...args: unknown[]) => isBusy(...args),
  isClearedPane: (...args: unknown[]) => isClearedPane(...args),
  sessionAlive: (...args: unknown[]) => sessionAlive(...args),
  sessionNameFor: (...args: unknown[]) => sessionNameFor(...args),
}));

function get() {
  return new Request("http://localhost/api/chat/transcript");
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionAlive.mockResolvedValue(true);
  capturePane.mockResolvedValue("some pane text");
  detectPrompt.mockReturnValue(null);
  isBusy.mockReturnValue(false);
  parseContextPct.mockReturnValue(null);
});

describe("GET /api/chat/transcript - cleared discriminator (t-290)", () => {
  it("welcome-pane + idle + zero turns => cleared: true", async () => {
    parseTranscript.mockReturnValue([]);
    isClearedPane.mockReturnValue(true);
    const { GET } = await import("./route");
    const res = await GET(get());
    const body = await res.json();
    expect(body.alive).toBe(true);
    expect(body.messages).toEqual([]);
    expect(body.cleared).toBe(true);
  });

  it("busy/mid-generation empty parse => cleared: false (transient, not a real clear)", async () => {
    parseTranscript.mockReturnValue([]);
    isBusy.mockReturnValue(true);
    isClearedPane.mockReturnValue(false); // isReady requires !isBusy, so a real pane never reports cleared here
    const { GET } = await import("./route");
    const res = await GET(get());
    const body = await res.json();
    expect(body.busy).toBe(true);
    expect(body.messages).toEqual([]);
    expect(body.cleared).toBe(false);
  });

  it("normal populated pane => cleared: false with turns intact, even if isClearedPane alone would fire", async () => {
    const turns = [
      { role: "you", text: "hi" },
      { role: "atlas", text: "hello" },
    ];
    parseTranscript.mockReturnValue(turns);
    // isClearedPane only looks at pane shape (idle + banner), not turn count -
    // the route must still gate on messages.length === 0 so a populated,
    // banner-still-in-view early conversation is never mistaken for a clear.
    isClearedPane.mockReturnValue(true);
    const { GET } = await import("./route");
    const res = await GET(get());
    const body = await res.json();
    expect(body.messages).toEqual(turns);
    expect(body.cleared).toBe(false);
  });

  it("session not alive => unchanged shape, no cleared claim either way", async () => {
    sessionAlive.mockResolvedValue(false);
    const { GET } = await import("./route");
    const res = await GET(get());
    const body = await res.json();
    expect(body.alive).toBe(false);
    expect(body.messages).toEqual([]);
    expect(capturePane).not.toHaveBeenCalled();
  });
});

describe("GET /api/chat/transcript - contextPct (t-289)", () => {
  it("passes through parseContextPct's value when the status line has one", async () => {
    parseTranscript.mockReturnValue([]);
    parseContextPct.mockReturnValue(5);
    const { GET } = await import("./route");
    const res = await GET(get());
    const body = await res.json();
    expect(body.contextPct).toBe(5);
  });

  it("null when the status line hasn't printed a context segment yet (fresh/cleared session)", async () => {
    parseTranscript.mockReturnValue([]);
    parseContextPct.mockReturnValue(null);
    const { GET } = await import("./route");
    const res = await GET(get());
    const body = await res.json();
    expect(body.contextPct).toBeNull();
  });

  it("session not alive => contextPct: null without touching the pane", async () => {
    sessionAlive.mockResolvedValue(false);
    const { GET } = await import("./route");
    const res = await GET(get());
    const body = await res.json();
    expect(body.contextPct).toBeNull();
    expect(parseContextPct).not.toHaveBeenCalled();
  });
});
