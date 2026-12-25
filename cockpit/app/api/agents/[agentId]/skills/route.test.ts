import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
}));

vi.mock("@/lib/paths", () => ({
  ATLAS_HOME: "/fake/atlas-agent-kit",
}));

import { readFileSync } from "node:fs";

const DISTILLED = `# Hephaestus - learned skills

**SELF-CHECK before declaring done:** confirm you ran the tests.

> Distilled patterns from task completion cycles. Task-dated raw entries archived to Recent raw lessons (undigested) section.


## Distilled skills

### State persistence and atomicity
When writing critical state, use atomic writes: write to a temp file then rename.

### Date and time handling
Use full datetime for overdue comparisons.


## Recent raw lessons (undigested)

(This section is a holding area for new task-dated entries appended by the Slice-5 learning loop.)
## 2026-07-03 · Build cockpit models + projects features
- some raw task lesson that must NOT show up as a skill

---

## PLAYBOOK - Hephaestus: build + code

\`\`\`
TRIGGER - build stuff.
\`\`\`
`;

const NONE_DISTILLED = `# Apollo - learned skills

> Distilled patterns from task completion cycles. Task-dated raw entries archived to Recent raw lessons (undigested) section.


## Distilled skills

None distilled yet.


## Recent raw lessons (undigested)

(Holding area comment.)

---

## PLAYBOOK - Apollo: analytics + insight

\`\`\`
TRIGGER - analytics question.
\`\`\`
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

describe("GET /api/agents/[agentId]/skills - real distilled skills, not task activity", () => {
  it("returns distilled ## Skills entries (title + body), not raw task-dated lessons", async () => {
    mockFiles({ "/fake/atlas-agent-kit/agents/hephaestus/skills/learned.md": DISTILLED });
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/hephaestus/skills"), {
      params: Promise.resolve({ agentId: "hephaestus" }),
    });
    const body = await res.json();
    expect(body.skills).toHaveLength(2);
    expect(body.skills.map((s: { title: string }) => s.title)).toEqual([
      "State persistence and atomicity",
      "Date and time handling",
    ]);
    // must not leak the raw task-dated lesson as a "skill"
    const titles = body.skills.map((s: { title: string; summary: string }) => `${s.title} ${s.summary}`).join(" ");
    expect(titles).not.toContain("Build cockpit models + projects features");
  });

  it("agent with 'None distilled yet.' returns an honest empty list, not task titles", async () => {
    mockFiles({ "/fake/atlas-agent-kit/agents/apollo/skills/learned.md": NONE_DISTILLED });
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/apollo/skills"), {
      params: Promise.resolve({ agentId: "apollo" }),
    });
    const body = await res.json();
    expect(body.skills).toEqual([]);
  });

  it("missing learned.md returns an empty list, not an error", async () => {
    mockFiles({});
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/nogod/skills"), {
      params: Promise.resolve({ agentId: "nogod" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skills).toEqual([]);
  });

  it("rejects a non-lowercase-letters agentId", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/agents/../etc/skills"), {
      params: Promise.resolve({ agentId: "../etc" }),
    });
    expect(res.status).toBe(400);
  });
});
