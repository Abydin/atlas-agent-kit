import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
  readdirSync: vi.fn(() => []),
}));

vi.mock("@/lib/paths", () => ({
  ATLAS_HOME: "/fake/atlas-agent-kit",
  paths: { pantheon: "/fake/atlas-agent-kit/agents/PANTHEON.md" },
}));

import { readFileSync } from "node:fs";

const HEPHAESTUS_MD = `# Hephaestus - the Builder

You are **Hephaestus**, agent of the forge.

## Boundaries
- You implement; you do not decide architecture (that's Athena) or merge/ship consequential changes (Atlas escalates).
- No blanket auto-approve. Destructive/irreversible actions stop and escalate to Atlas.

## Skills - your toolkit
- \`superpowers:test-driven-development\` - invoke BEFORE writing implementation code.
`;

function mockFiles(map: Record<string, string>) {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
    if (p in map) return map[p];
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/agents/[agentId]/charter - real Boundaries + Skills-toolkit from AGENT.md", () => {
  it("returns boundaries + tools parsed from the agent's AGENT.md", async () => {
    mockFiles({ "/fake/atlas-agent-kit/agents/hephaestus/AGENT.md": HEPHAESTUS_MD });
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/hephaestus/charter"), {
      params: Promise.resolve({ agentId: "hephaestus" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.boundaries).toHaveLength(2);
    expect(body.tools).toHaveLength(1);
    expect(body.tools[0]).toContain("superpowers:test-driven-development");
  });

  it("agent with no AGENT.md returns honest empty arrays, not an error", async () => {
    mockFiles({});
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/atlas/charter"), {
      params: Promise.resolve({ agentId: "atlas" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ boundaries: [], tools: [] });
  });

  it("rejects a non-lowercase-letters agentId", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/../etc/charter"), {
      params: Promise.resolve({ agentId: "../etc" }),
    });
    expect(res.status).toBe(400);
  });
});
