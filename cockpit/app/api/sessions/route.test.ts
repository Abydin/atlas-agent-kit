import { describe, it, expect, vi, beforeEach } from "vitest";

const listReconciled = vi.fn();
const reapSession = vi.fn();
const closeSession = vi.fn();
const clearSession = vi.fn();

vi.mock("@/lib/sessions", () => ({
  listReconciled: () => listReconciled(),
  reapSession: (id: string) => reapSession(id),
}));
vi.mock("@/lib/bridge", () => ({
  closeSession: (...a: unknown[]) => closeSession(...a),
  clearSession: (...a: unknown[]) => clearSession(...a),
  isAgentSessionName: (n: string) => n.startsWith("agent-"),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/sessions", () => {
  it("returns the reconciled list", async () => {
    listReconciled.mockResolvedValue([{ id: "atlas", kind: "atlas" }]);
    const { GET } = await import("./route");
    const res = await GET();
    expect((await res.json()).sessions[0].id).toBe("atlas");
  });
});

describe("PATCH /api/sessions", () => {
  it("reap requires an id", async () => {
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://t", { method: "PATCH", body: JSON.stringify({ action: "reap" }) }),
    );
    expect(res.status).toBe(400);
  });

  it("clear on an agent session maps the session id back to an agentId, not the raw session name", async () => {
    clearSession.mockResolvedValue({ ok: true });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://t", {
        method: "PATCH",
        body: JSON.stringify({ id: "agent-hephaestus", action: "clear" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(clearSession).toHaveBeenCalledWith("hephaestus");
  });

  it("clear on the atlas session passes null (not the raw id)", async () => {
    clearSession.mockResolvedValue({ ok: true });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://t", {
        method: "PATCH",
        body: JSON.stringify({ id: "atlas", action: "clear" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(clearSession).toHaveBeenCalledWith(null);
  });

  it("clear on a non-atlas/non-agent id is rejected", async () => {
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://t", {
        method: "PATCH",
        body: JSON.stringify({ id: "roundtable", action: "clear" }),
      }),
    );
    expect(res.status).toBe(400);
    expect(clearSession).not.toHaveBeenCalled();
  });

  it("reap on an agent session kills the pane then reaps the record when closeSession succeeds", async () => {
    closeSession.mockResolvedValue({ closed: true, reason: "killed" });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://t", {
        method: "PATCH",
        body: JSON.stringify({ id: "agent-hephaestus", action: "reap" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(closeSession).toHaveBeenCalledWith("agent-hephaestus");
    expect(reapSession).toHaveBeenCalledWith("agent-hephaestus");
  });

  it("reap on an agent session does not reap when closeSession refuses (busy pane)", async () => {
    closeSession.mockResolvedValue({ closed: false, reason: "aborted: pane busy" });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://t", {
        method: "PATCH",
        body: JSON.stringify({ id: "agent-hephaestus", action: "reap" }),
      }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("aborted: pane busy");
    expect(reapSession).not.toHaveBeenCalled();
  });

  it("reap on a non-agent id skips closeSession and reaps directly", async () => {
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://t", {
        method: "PATCH",
        body: JSON.stringify({ id: "dispatch-t1", action: "reap" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(closeSession).not.toHaveBeenCalled();
    expect(reapSession).toHaveBeenCalledWith("dispatch-t1");
  });

  it("atlas is not reapable", async () => {
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://t", {
        method: "PATCH",
        body: JSON.stringify({ id: "atlas", action: "reap" }),
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("atlas is not reapable");
    expect(reapSession).not.toHaveBeenCalled();
  });

  it("rejects a non-string id with a clean 400", async () => {
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://t", {
        method: "PATCH",
        body: JSON.stringify({ id: 123, action: "reap" }),
      }),
    );
    expect(res.status).toBe(400);
  });
});
