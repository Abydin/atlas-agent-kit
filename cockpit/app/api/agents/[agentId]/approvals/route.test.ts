import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  renameSync: vi.fn(),
  mkdirSync: vi.fn(),
}));

vi.mock("@/lib/paths", () => ({
  paths: { approvals: "/fake/approvals.json" },
}));

import { readFileSync } from "node:fs";

const STORE = {
  approvals: [
    { id: "ap-1", agent: "hephaestus", action: "old one", tag: "irreversible", status: "denied", createdAt: "2026-07-01T00:00:00.000Z" },
    { id: "ap-2", agent: "Prometheus", action: "forge agent", tag: "irreversible", status: "approved", createdAt: "2026-07-02T00:00:00.000Z" },
    { id: "ap-3", agent: "hephaestus", action: "newest one", tag: "irreversible", status: "denied", createdAt: "2026-07-03T00:00:00.000Z" },
  ],
};

function mockFiles(map: Record<string, string>) {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
    if (p in map) return map[p];
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/agents/[agentId]/approvals - real per-agent approvals from approvals.json", () => {
  it("filters by agent case-insensitively and sorts newest first", async () => {
    mockFiles({ "/fake/approvals.json": JSON.stringify(STORE) });
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/hephaestus/approvals"), {
      params: Promise.resolve({ agentId: "hephaestus" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.approvals.map((a: { id: string }) => a.id)).toEqual(["ap-3", "ap-1"]);
  });

  it("matches a differently-cased agent field (Prometheus vs prometheus)", async () => {
    mockFiles({ "/fake/approvals.json": JSON.stringify(STORE) });
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/prometheus/approvals"), {
      params: Promise.resolve({ agentId: "prometheus" }),
    });
    const body = await res.json();
    expect(body.approvals).toHaveLength(1);
    expect(body.approvals[0].id).toBe("ap-2");
  });

  it("an agent with no approvals returns an empty array, not an error", async () => {
    mockFiles({ "/fake/approvals.json": JSON.stringify(STORE) });
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/athena/approvals"), {
      params: Promise.resolve({ agentId: "athena" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.approvals).toEqual([]);
  });

  it("missing approvals.json returns an empty array, not an error", async () => {
    mockFiles({});
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/hephaestus/approvals"), {
      params: Promise.resolve({ agentId: "hephaestus" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.approvals).toEqual([]);
  });

  it("rejects a non-lowercase-letters agentId", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/../etc/approvals"), {
      params: Promise.resolve({ agentId: "../etc" }),
    });
    expect(res.status).toBe(400);
  });
});
