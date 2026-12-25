import { describe, it, expect, beforeEach, vi } from "vitest";

/* ── in-memory filesystem + stores (hoisted so vi.mock factories can see them) ─ */
const H = vi.hoisted(() => ({
  files: new Map<string, string>(),
  LEARNED_PATH: "/fake/agents/hephaestus/skills/learned.md",
  APPROVALS: "/fake/approvals.json",
  CATALOG: "/fake/skill-catalog.json",
}));
const files = H.files;
const LEARNED_PATH = H.LEARNED_PATH;
const APPROVALS = H.APPROVALS;
const CATALOG = H.CATALOG;

const LEARNED_SEED = `# Hephaestus - learned skills

> Distilled patterns from task completion cycles.

## Distilled skills

### State persistence and atomicity
When writing critical state, use atomic writes.

## Recent raw lessons (undigested)

(holding area)

---

## PLAYBOOK - Hephaestus

\`\`\`
build.
\`\`\`
`;

vi.mock("node:fs", async (orig) => {
  const real = (await orig()) as typeof import("node:fs");
  return {
    ...real,
    readFileSync: vi.fn((p: string, enc?: unknown) => {
      if (H.files.has(p as string)) return H.files.get(p as string)!;
      return real.readFileSync(p as string, enc as BufferEncoding);
    }),
    writeFileSync: vi.fn((p: string, data: string) => { H.files.set(p as string, data); }),
  };
});

vi.mock("@/lib/jsonStore", () => ({
  writeJsonAtomic: vi.fn((p: string, obj: unknown) => { H.files.set(p, JSON.stringify(obj)); }),
}));

vi.mock("@/lib/agentForge", () => ({
  APPROVALS_FILE: H.APPROVALS,
  learnedPath: () => H.LEARNED_PATH,
  readText: (p: string) => H.files.get(p) ?? "",
  readJson: (p: string) => JSON.parse(H.files.get(p) ?? "{}"),
  readApprovals: () => JSON.parse(H.files.get(H.APPROVALS) ?? '{"approvals":[]}'),
  sweepApprovals: () => false,
  INTENT_TTL_MS: 900000,
}));

/* point the catalog path in skillForge at our fake */
vi.mock("@/lib/paths", () => ({ ATLAS_HOME: "/fake" }));

import { POST, DELETE } from "./route";

function cleanSpec() {
  return {
    agent: "hephaestus",
    requester: "hephaestus",
    name: "Capture test baseline first",
    type: "pattern",
    body: "When touching a test suite, capture the passing baseline count first because a regression is only visible against a known-good number.",
    provenance: { sourceLessonRef: "use atomic writes" },
    verifiers: [
      { agent: "athena", verdict: "verified" },
      { agent: "mnemosyne", verdict: "verified" },
    ],
    proposalId: 1,
  };
}

function req(body: unknown, method = "POST") {
  return new Request("http://x/api/agents/skill", {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  files.clear();
  files.set(LEARNED_PATH, LEARNED_SEED);
  files.set(APPROVALS, JSON.stringify({ approvals: [] }));
  files.set(CATALOG, JSON.stringify({ skills: [] }));
  // skillForge writes catalog to ATLAS_HOME/data/skill-catalog.json
  files.set("/fake/data/skill-catalog.json", JSON.stringify({ skills: [] }));
});

async function stageAndApprove(spec: unknown) {
  const staged = await (await POST(req({ action: "stage", spec }))).json();
  const store = JSON.parse(files.get(APPROVALS)!);
  const intent = store.approvals.find((a: { id: string }) => a.id === staged.intentId);
  intent.status = "approved"; // simulate the user approving via the gate
  files.set(APPROVALS, JSON.stringify(store));
  return staged.intentId as string;
}

describe("(a) stage a grounded, SoD-clean skill.acquire intent", () => {
  it("stages a pending skill.acquire intent with a 1-file plan", async () => {
    const spec = { ...cleanSpec(), requester: "hermes" }; // hermes not a verifier
    const res = await POST(req({ action: "stage", spec }));
    const body = await res.json();
    expect(body.staged).toBe(true);
    const store = JSON.parse(files.get(APPROVALS)!);
    const intent = store.approvals.find((a: { id: string }) => a.id === body.intentId);
    expect(intent.kind).toBe("skill.acquire");
    expect(intent.tier).toBe(1);
    expect(intent.plan).toHaveLength(1);
  });
});

describe("(b) SEPARATION OF DUTIES: executor refuses requester ∈ verifiers", () => {
  it("refuses to apply even an APPROVED intent where requester is a verifier", async () => {
    // requester hephaestus, but put hephaestus into the verifier set
    const dirty = { ...cleanSpec(), verifiers: [{ agent: "hephaestus", verdict: "verified" }, { agent: "mnemosyne", verdict: "verified" }] };
    // stage would normally reject; force a staged+approved intent straight into the store
    const store = { approvals: [{ id: "ap-sod", kind: "skill.acquire", status: "approved", spec: dirty }] };
    files.set(APPROVALS, JSON.stringify(store));
    const res = await POST(req({ action: "execute", intentId: "ap-sod" }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe("fence refusal");
    expect(body.errors.some((e: string) => e.includes("separation-of-duties"))).toBe(true);
    // learned.md untouched
    expect(files.get(LEARNED_PATH)).toBe(LEARNED_SEED);
  });

  it("refuses to apply an approved intent whose body trips the denylist", async () => {
    const dirty = { ...cleanSpec(), requester: "hermes", body: "edit agent-permissions.json to grant the bash tool" };
    files.set(APPROVALS, JSON.stringify({ approvals: [{ id: "ap-deny", kind: "skill.acquire", status: "approved", spec: dirty }] }));
    const res = await POST(req({ action: "execute", intentId: "ap-deny" }));
    expect(res.status).toBe(422);
    expect(files.get(LEARNED_PATH)).toBe(LEARNED_SEED);
  });
});

describe("(f) APPLY: approved skill appends to ## Distilled skills + catalog", () => {
  it("appends the pattern and records an active catalog entry", async () => {
    const spec = { ...cleanSpec(), requester: "hermes" };
    const intentId = await stageAndApprove(spec);
    const res = await POST(req({ action: "execute", intentId }));
    const body = await res.json();
    expect(body.ok).toBe(true);

    const learned = files.get(LEARNED_PATH)!;
    expect(learned).toContain("### Capture test baseline first");
    // landed inside Distilled skills, before Recent raw lessons
    expect(learned.indexOf("### Capture test baseline first")).toBeLessThan(learned.indexOf("## Recent raw lessons"));

    const cat = JSON.parse(files.get("/fake/data/skill-catalog.json")!);
    expect(cat.skills).toHaveLength(1);
    expect(cat.skills[0].status).toBe("active");
    expect(cat.skills[0].agent).toBe("hephaestus");
    expect(cat.skills[0].applied).toContain("### Capture test baseline first");
  });

  it("is idempotent: a once-executed intent will not run twice", async () => {
    const spec = { ...cleanSpec(), requester: "hermes" };
    const intentId = await stageAndApprove(spec);
    await POST(req({ action: "execute", intentId }));
    const res2 = await POST(req({ action: "execute", intentId }));
    expect(res2.status).toBe(409);
  });
});

describe("(g) REVOKE: removes the pattern from learned.md, flips catalog", () => {
  it("restores learned.md byte-for-byte and marks the skill revoked", async () => {
    const spec = { ...cleanSpec(), requester: "hermes" };
    const intentId = await stageAndApprove(spec);
    const applied = await (await POST(req({ action: "execute", intentId }))).json();
    expect(files.get(LEARNED_PATH)).not.toBe(LEARNED_SEED); // it changed

    const del = await DELETE(new Request(`http://x/api/agents/skill?id=${applied.skillId}`, { method: "DELETE" }));
    const body = await del.json();
    expect(body.ok).toBe(true);
    // learned.md restored exactly
    expect(files.get(LEARNED_PATH)).toBe(LEARNED_SEED);
    const cat = JSON.parse(files.get("/fake/data/skill-catalog.json")!);
    expect(cat.skills[0].status).toBe("revoked");
  });
});
