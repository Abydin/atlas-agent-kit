import { describe, it, expect, vi, beforeEach } from "vitest";

// t-1783024030332 - Terminals close control. The route must reject anything that
// isn't a real agent-<id> session shape BEFORE it reaches bridge.ts's closeSession,
// so a malformed/arbitrary session name (or the atlas session, which never matches
// the agent-<id> shape) can never be killed from this endpoint.

const closeSession = vi.fn();

vi.mock("@/lib/bridge", async () => {
  const actual = await vi.importActual<typeof import("@/lib/bridge")>("@/lib/bridge");
  return {
    ...actual,
    closeSession: (...args: unknown[]) => closeSession(...args),
  };
});

import { POST } from "./route";
import { isAgentSessionName } from "@/lib/bridge";

function post(session: string) {
  return POST(new Request("http://localhost/x", { method: "POST" }), {
    params: Promise.resolve({ session }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("isAgentSessionName", () => {
  it("accepts well-formed agent session names", () => {
    expect(isAgentSessionName("agent-hermes")).toBe(true);
    expect(isAgentSessionName("agent-asclepius")).toBe(true);
    expect(isAgentSessionName("agent-test-kill")).toBe(true);
    expect(isAgentSessionName("agent-a1")).toBe(true);
  });

  it("rejects the atlas (human) session", () => {
    expect(isAgentSessionName("atlas")).toBe(false);
  });

  it("rejects non-agent-shaped, empty, and injection-shaped strings", () => {
    expect(isAgentSessionName("")).toBe(false);
    expect(isAgentSessionName("agent-")).toBe(false);
    expect(isAgentSessionName("agent-1abc")).toBe(false); // must start with a letter after agent-
    expect(isAgentSessionName("AGENT-HERMES")).toBe(false); // case-sensitive: sessions are always lowercase
    expect(isAgentSessionName("agent-hermes; rm -rf /")).toBe(false);
    expect(isAgentSessionName("agent-hermes rm -rf")).toBe(false);
    expect(isAgentSessionName("../etc/passwd")).toBe(false);
    expect(isAgentSessionName("agent-hermes\n")).toBe(false);
    expect(isAgentSessionName("random-session")).toBe(false);
  });
});

describe("POST /api/terminal/sessions/[session]/close", () => {
  it("rejects a malformed session name with 400 and never calls closeSession", async () => {
    const res = await post("../etc/passwd");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.closed).toBe(false);
    expect(body.reason).toMatch(/not an agent session/i);
    expect(closeSession).not.toHaveBeenCalled();
  });

  it("rejects the atlas session with 400 and never calls closeSession", async () => {
    const res = await post("atlas");
    expect(res.status).toBe(400);
    expect(closeSession).not.toHaveBeenCalled();
  });

  it("passes a well-formed agent session straight through to closeSession", async () => {
    closeSession.mockResolvedValueOnce({ closed: true, reason: "killed" });
    const res = await post("agent-testkill");
    expect(closeSession).toHaveBeenCalledWith("agent-testkill");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ closed: true, reason: "killed" });
  });

  it("surfaces a refused close (e.g. busy pane) as 409", async () => {
    closeSession.mockResolvedValueOnce({ closed: false, reason: "aborted: pane busy (mid-generation)" });
    const res = await post("agent-testkill");
    expect(res.status).toBe(409);
  });
});
