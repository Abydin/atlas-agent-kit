import { describe, it, expect, vi, beforeEach } from "vitest";
const capturePane = vi.fn();
const listReconciled = vi.fn();
vi.mock("@/lib/bridge", () => ({ capturePane: (...a: unknown[]) => capturePane(...a) }));
vi.mock("@/lib/sessions", () => ({ listReconciled: () => listReconciled() }));
beforeEach(() => { vi.clearAllMocks(); });

describe("GET session stream", () => {
  it("404s a session that is not in the registry", async () => {
    listReconciled.mockResolvedValue([{ id: "atlas", tmuxName: "atlas", status: "live" }]);
    const { GET } = await import("./route");
    const res = await GET(new Request("http://t"), { params: Promise.resolve({ id: "ghost" }) });
    expect(res.status).toBe(404);
  });
  it("returns pane lines for a live session", async () => {
    listReconciled.mockResolvedValue([{ id: "atlas", tmuxName: "atlas", status: "live" }]);
    capturePane.mockResolvedValue("hello from atlas");
    const { GET } = await import("./route");
    const res = await GET(new Request("http://t"), { params: Promise.resolve({ id: "atlas" }) });
    expect((await res.json()).lines).toContain("hello from atlas");
  });
});
