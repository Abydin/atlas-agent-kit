import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * t-129/t-130: end-to-end stage -> deny/approve -> execute -> DELETE cycle
 * against a real (but fully in-memory) agentForge + agentWriter, so the test
 * exercises the actual artifact plan/write/remove logic, not a mock of it.
 * Only node:fs, jsonStore, and paths are faked.
 */

const H = vi.hoisted(() => ({ files: new Map<string, string>() }));
const files = H.files;

function normPath(p: string) {
  return p.endsWith("/") ? p.slice(0, -1) : p;
}

vi.mock("node:fs", async (orig) => {
  const real = (await orig()) as typeof import("node:fs");
  return {
    ...real,
    readFileSync: vi.fn((p: string) => {
      const key = normPath(p);
      if (H.files.has(key)) return H.files.get(key)!;
      const err = new Error(`ENOENT: ${p}`) as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    }),
    writeFileSync: vi.fn((p: string, data: string) => { H.files.set(normPath(p), data); }),
    existsSync: vi.fn((p: string) => {
      const key = normPath(p);
      if (H.files.has(key)) return true;
      const prefix = key + "/";
      for (const k of H.files.keys()) if (k.startsWith(prefix)) return true;
      return false;
    }),
    mkdirSync: vi.fn(() => undefined),
    rmSync: vi.fn((p: string) => {
      const key = normPath(p);
      H.files.delete(key);
      const prefix = key + "/";
      for (const k of [...H.files.keys()]) if (k.startsWith(prefix)) H.files.delete(k);
    }),
    renameSync: vi.fn((from: string, to: string) => {
      const f = normPath(from);
      const t = normPath(to);
      if (H.files.has(f)) H.files.set(t, H.files.get(f)!);
      H.files.delete(f);
    }),
    readdirSync: vi.fn(() => []),
  };
});

vi.mock("@/lib/paths", () => ({
  ATLAS_HOME: "/fake",
  CLAUDE_HOME: "/fake/.claude",
  paths: {
    pantheon: "/fake/agents/PANTHEON.md",
    agentRelationships: "/fake/agents/relationships.json",
    modelRouting: "/fake/config/model-routing.json",
  },
}));

import { GET, POST, DELETE } from "./route";
import { VOICES_FILE, PROMPTS_FILE, MANIFEST_FILE, APPROVALS_FILE, AGENT_PERMISSIONS_FILE } from "@/lib/agentForge";

const PANTHEON_FIXTURE = `## Roster
| Agent | Status | Role | Color | Voice | File |
|---|---|---|---|---|---|
| Atlas | coordinator | arbiter / commander | \`#343A40\` | \`bm_daniel\`+bass | (the persona itself) |
| Hephaestus | CORE | builder / coder | \`#E8590C\` | \`am_fenrir\` | \`hephaestus/AGENT.md\` |

> **2 agents.** Voices re-cast to match each deity's character.

## Role boundaries
`;

const REL_FIXTURE = `{
  "version": "1.0",
  "agents": {
    "atlas": { "bonds": ["hestia"], "respects": ["athena"] }
  },
  "pairing_advice": { "recommended": [] }
}
`;

const ROUTING_FIXTURE = `{
  "default": { "provider": "local", "model": "qwen3:8b" },
  "agents": {
    "athena": { "normal": { "provider": "claude", "model": "opus" }, "capped": { "provider": "defer" } }
  }
}
`;

const PERMS_FIXTURE = `{
  "default": { "allow": ["Read"], "deny": [] },
  "agents": {
    "_note": "Per-agent overrides \\u2014 DENY ONLY.",
    "atlas": { "deny": [] }
  },
  "cappedReadOnly": { "default": { "allow": [], "deny": [] }, "agents": {} }
}
`;

function testSpec(over: Record<string, unknown> = {}) {
  return {
    name: "Testbot",
    slug: "testbot",
    role: "test fixture / throwaway",
    status: "active",
    color: "#3366CC",
    voice: "af_bella",
    description: "A throwaway agent used to verify the builder end to end.",
    body: "You are Testbot, the throwaway.",
    characterPrompt: "Speaks in test fixtures.",
    soul: { trait: "synthetic", sound: "flat", secret: "", shadow: "", needs: "", fx: "none", line: "", speed: 1.0 },
    relationships: { bonds: [], respects: [], tense: [], conflict: [], distant: [], secret_influence: "", shadow_trigger: "" },
    model: "sonnet",
    modelCapped: "defer",
    tools: ["Read"],
    denyExtra: [],
    ...over,
  };
}

function req(body: unknown, method = "POST") {
  return new Request("http://x/api/agents/builder", {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

function delReq(name: string) {
  return new Request(`http://x/api/agents/builder?name=${encodeURIComponent(name)}`, { method: "DELETE" });
}

beforeEach(() => {
  files.clear();
  files.set(normPath("/fake/agents/PANTHEON.md"), PANTHEON_FIXTURE);
  files.set(normPath("/fake/agents/relationships.json"), REL_FIXTURE);
  files.set(normPath("/fake/config/model-routing.json"), ROUTING_FIXTURE);
  files.set(normPath(AGENT_PERMISSIONS_FILE), PERMS_FIXTURE);
  files.set(normPath(VOICES_FILE), JSON.stringify({ agents: { athena: { voice: "af_bella" } } }));
  files.set(normPath(PROMPTS_FILE), JSON.stringify({ prompts: {} }));
  files.set(normPath(MANIFEST_FILE), JSON.stringify({ created: [] }));
  files.set(normPath(APPROVALS_FILE), JSON.stringify({ approvals: [] }));
});

async function stage(spec: Record<string, unknown> = testSpec()) {
  const res = await POST(req({ action: "stage", spec }));
  const body = await res.json();
  expect(body.ok).toBe(true);
  expect(body.staged).toBe(true);
  return body.intentId as string;
}

function setIntentStatus(intentId: string, status: "approved" | "denied") {
  const store = JSON.parse(files.get(normPath(APPROVALS_FILE))!);
  const intent = store.approvals.find((a: { id: string }) => a.id === intentId);
  intent.status = status;
  files.set(normPath(APPROVALS_FILE), JSON.stringify(store));
}

describe("GET - exposes the manifest for the delete UI (t-130)", () => {
  it("returns an empty manifest array by default", async () => {
    const body = await (await GET()).json();
    expect(body.manifest).toEqual([]);
  });
});

describe("stage writes nothing to disk", () => {
  it("leaves PANTHEON.md and the manifest untouched after stage", async () => {
    await stage();
    expect(files.get(normPath("/fake/agents/PANTHEON.md"))).toBe(PANTHEON_FIXTURE);
    expect(JSON.parse(files.get(normPath(MANIFEST_FILE))!).created).toEqual([]);
  });
});

describe("deny on a staged create leaves nothing written (t-118)", () => {
  it("execute fails after deny; no artifacts, no manifest entry", async () => {
    const intentId = await stage();
    setIntentStatus(intentId, "denied");

    const res = await POST(req({ action: "execute", intentId }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.ok).toBe(false);

    expect(files.has("/fake/agents/testbot/AGENT.md")).toBe(false);
    expect(JSON.parse(files.get(normPath(MANIFEST_FILE))!).created).toEqual([]);
    expect(files.get(normPath("/fake/agents/PANTHEON.md"))).toBe(PANTHEON_FIXTURE);
  });
});

describe("approve + execute creates every artifact, then DELETE removes them", () => {
  it("round-trips create -> delete cleanly, manifest empty again", async () => {
    const intentId = await stage();
    setIntentStatus(intentId, "approved");

    const execRes = await POST(req({ action: "execute", intentId }));
    const execBody = await execRes.json();
    expect(execBody.ok).toBe(true);
    expect(execBody.created).toBe("Testbot");
    expect(execBody.paths.length).toBeGreaterThan(0);

    // artifacts landed
    expect(files.get(normPath("/fake/agents/testbot/AGENT.md"))).toBeTruthy();
    expect(files.get(normPath("/fake/.claude/agents/testbot.md"))).toBeTruthy();
    expect(files.get(normPath("/fake/agents/PANTHEON.md"))).toContain("Testbot");
    const manifestAfterCreate = JSON.parse(files.get(normPath(MANIFEST_FILE))!);
    expect(manifestAfterCreate.created).toHaveLength(1);
    expect(manifestAfterCreate.created[0].name).toBe("Testbot");

    // GET now lists it for the delete UI
    const getBody = await (await GET()).json();
    expect(getBody.manifest).toHaveLength(1);
    expect(getBody.manifest[0].slug).toBe("testbot");

    // a second execute of the same intent is a no-op (idempotency), not a double-create
    const dupRes = await POST(req({ action: "execute", intentId }));
    expect(dupRes.status).toBe(409);

    // delete removes it
    const delRes = await DELETE(delReq("testbot"));
    const delBody = await delRes.json();
    expect(delBody.ok).toBe(true);
    expect(delBody.deleted).toBe("Testbot");

    expect(files.get(normPath("/fake/agents/PANTHEON.md"))).not.toContain("Testbot");
    expect(files.has("/fake/agents/testbot/AGENT.md")).toBe(false);
    expect(files.has("/fake/.claude/agents/testbot.md")).toBe(false);
    const manifestAfterDelete = JSON.parse(files.get(normPath(MANIFEST_FILE))!);
    expect(manifestAfterDelete.created).toEqual([]);
  });
});

describe("DELETE an unknown agent", () => {
  it("404s and touches nothing", async () => {
    const res = await DELETE(delReq("nobody"));
    expect(res.status).toBe(404);
  });
});
