import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import os from "node:os";
import path from "node:path";

// node:child_process is spy-wrapped (NOT behavior-replaced) so most tests
// still shell a REAL apply_distill.py - this only lets T1 assert the
// subprocess was never invoked when execute-time re-validation 422s first.
// ESM module namespaces aren't spy-able directly (vi.spyOn on the real
// namespace throws "Module namespace is not configurable"), hence the wrap.
vi.mock("node:child_process", async (orig) => {
  const real = (await orig()) as typeof import("node:child_process");
  return { ...real, execFileSync: vi.fn(real.execFileSync) };
});
import { execFileSync } from "node:child_process";

/**
 * t-073 Step B: stage -> approve -> execute wiring for the /distill memory
 * write-back. Mirrors app/api/agents/builder/route.test.ts's approach - fake
 * node:fs backs the approvals.json store (an in-memory map), so nothing here
 * ever touches the real data/approvals.json. node:child_process is left
 * UNMOCKED on purpose for the final test: it shells a REAL
 * scripts/apply_distill.py, with DISTILL_MEMORY_ROOT pointed at a real
 * tmpdir, so that test proves the actual wiring end to end rather than a
 * mock of it. Never let a test here write real canon.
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
    writeFileSync: vi.fn((p: string, data: string) => {
      H.files.set(normPath(p), data);
    }),
    existsSync: vi.fn((p: string) => H.files.has(normPath(p))),
    mkdirSync: vi.fn(() => undefined),
    renameSync: vi.fn((from: string, to: string) => {
      const f = normPath(from);
      const t = normPath(to);
      if (H.files.has(f)) H.files.set(t, H.files.get(f)!);
      H.files.delete(f);
    }),
  };
});

import { POST } from "./route";

const APPROVALS_FILE = path.join(
  process.env.ATLAS_HOME || path.resolve(process.cwd(), ".."),
  "data",
  "approvals.json",
);

function validAddOp(over: Record<string, unknown> = {}) {
  return {
    op: "ADD",
    name: "test-distill-wiring",
    type: "feedback",
    description: "A test memory proving the distill approvals wiring",
    body: "**Why:** proves stage->approve->execute end to end.\n**How to apply:** none, this is a test fixture.",
    target_folder: "kit",
    originSessionId: "sess-test-1",
    matched_memory: null,
    distance: null,
    ...over,
  };
}

function req(body: unknown) {
  return new Request("http://x/api/memory/distill", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function storeNow() {
  return JSON.parse(files.get(normPath(APPROVALS_FILE)) || '{"approvals":[]}');
}

function setStatus(id: string, status: "approved" | "denied") {
  const store = storeNow();
  const intent = store.approvals.find((a: { id: string }) => a.id === id);
  intent.status = status;
  files.set(normPath(APPROVALS_FILE), JSON.stringify(store));
}

function insertRaw(entry: Record<string, unknown>) {
  const store = storeNow();
  store.approvals.unshift(entry);
  files.set(normPath(APPROVALS_FILE), JSON.stringify(store));
}

beforeEach(() => {
  files.clear();
  files.set(normPath(APPROVALS_FILE), JSON.stringify({ approvals: [] }));
});

afterEach(() => {
  delete process.env.DISTILL_MEMORY_ROOT;
});

async function stage(op: Record<string, unknown> = validAddOp()) {
  const res = await POST(req({ action: "stage", op }));
  const body = await res.json();
  return { res, body };
}

describe("stage", () => {
  it("creates a pending memory.distill approval", async () => {
    const { res, body } = await stage();
    expect(res.status).toBe(201);
    expect(body.ok).toBe(true);
    expect(body.staged).toBe(true);
    expect(body.approval.kind).toBe("memory.distill");
    expect(body.approval.status).toBe("pending");
    expect(body.approval.agent).toBe("Mnemosyne");
    expect(body.approval.spec.name).toBe("test-distill-wiring");
    expect(body.approval.action).toContain("ADD");

    const store = storeNow();
    expect(store.approvals).toHaveLength(1);
    expect(store.approvals[0].id).toBe(body.approval.id);
  });

  it("rejects a NOOP op (400)", async () => {
    const { res, body } = await stage(validAddOp({ op: "NOOP" }));
    expect(res.status).toBe(400);
    expect(body.ok).toBe(false);
    expect(storeNow().approvals).toHaveLength(0);
  });

  it("rejects a bad-shape op - empty body (400)", async () => {
    const { res, body } = await stage(validAddOp({ body: "" }));
    expect(res.status).toBe(400);
    expect(body.ok).toBe(false);
    expect(storeNow().approvals).toHaveLength(0);
  });

  it("rejects an invalid type (400)", async () => {
    const { res, body } = await stage(validAddOp({ type: "bogus" }));
    expect(res.status).toBe(400);
    expect(body.ok).toBe(false);
  });

  // T4
  it("rejects a target_folder outside the whitelist - e.g. a typo (400)", async () => {
    const { res, body } = await stage(validAddOp({ target_folder: "bidino" }));
    expect(res.status).toBe(400);
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/target_folder/);
    expect(storeNow().approvals).toHaveLength(0);
  });

  // T3
  it("accepts a well-formed UPDATE and carries matched_memory + distance into the staged approval", async () => {
    const op = validAddOp({
      op: "UPDATE",
      name: "existing-memory-slug",
      matched_memory: { name: "existing-memory-slug", description: "prior", project: "kit", path: "/fake/existing-memory-slug.md", type: "feedback" },
      distance: 0.31,
    });
    const { res, body } = await stage(op);
    expect(res.status).toBe(201);
    expect(body.ok).toBe(true);
    expect(body.approval.spec.op).toBe("UPDATE");
    expect(body.approval.spec.matched_memory.path).toBe("/fake/existing-memory-slug.md");
    expect(body.approval.spec.distance).toBe(0.31);
    expect(body.approval.action).toContain("UPDATE");
  });

  it("rejects an UPDATE missing matched_memory.path (400)", async () => {
    const { res, body } = await stage(validAddOp({ op: "UPDATE", matched_memory: null }));
    expect(res.status).toBe(400);
    expect(body.error).toMatch(/matched_memory\.path/);
  });
});

describe("execute - fail-closed guards", () => {
  it("409s on a still-pending (non-approved) intent", async () => {
    const { body } = await stage();
    const res = await POST(req({ action: "execute", intentId: body.approval.id }));
    expect(res.status).toBe(409);
    const execBody = await res.json();
    expect(execBody.ok).toBe(false);
    expect(execBody.error).toMatch(/not approved/);
  });

  it("409s on a denied intent", async () => {
    const { body } = await stage();
    setStatus(body.approval.id, "denied");
    const res = await POST(req({ action: "execute", intentId: body.approval.id }));
    expect(res.status).toBe(409);
  });

  it("409s when the intent is not a memory.distill kind", async () => {
    insertRaw({
      id: "ap-other-kind",
      agent: "Hephaestus",
      agentColor: "#E8590C",
      action: "some other intent",
      tag: "destructive",
      status: "approved",
      createdAt: new Date().toISOString(),
      kind: "agentbuilder.create",
      spec: {},
      tier: 1,
    });
    const res = await POST(req({ action: "execute", intentId: "ap-other-kind" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/not a memory.distill/);
  });

  it("404s on an unknown intentId", async () => {
    const res = await POST(req({ action: "execute", intentId: "ap-does-not-exist" }));
    expect(res.status).toBe(404);
  });

  // T1 [MOST IMPORTANT]: execute-time re-validation. A stored spec that has
  // gone bad between stage and execute (or was tampered with) must 422 and
  // never reach the subprocess.
  it("422s and never shells python when the stored spec is garbage", async () => {
    insertRaw({
      id: "ap-garbage-spec",
      agent: "Mnemosyne",
      agentColor: "#7048E8",
      action: "ADD memory garbage",
      tag: "public",
      status: "approved",
      createdAt: new Date().toISOString(),
      kind: "memory.distill",
      spec: { op: "ADD", name: "", type: "bogus-type", description: "", body: "", target_folder: "not-a-real-folder" },
      tier: 1,
    });

    vi.mocked(execFileSync).mockClear();
    const res = await POST(req({ action: "execute", intentId: "ap-garbage-spec" }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(execFileSync).not.toHaveBeenCalled();

    const store = storeNow();
    const intent = store.approvals.find((a: { id: string }) => a.id === "ap-garbage-spec");
    expect(intent.executeError).toMatch(/stored op invalid/);
    expect(intent.executedAt).toBeUndefined();
  });

  // T2: a pending intent past its expiresAt must be swept to expired and
  // fail-closed on execute, not silently treated as approved.
  it("409s and sweeps an expired-but-still-pending intent", async () => {
    insertRaw({
      id: "ap-expired-pending",
      agent: "Mnemosyne",
      agentColor: "#7048E8",
      action: "ADD memory expired-test",
      tag: "public",
      status: "pending",
      createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
      kind: "memory.distill",
      spec: validAddOp({ name: "expired-test" }),
      tier: 1,
      expiresAt: new Date(Date.now() - 1000).toISOString(), // 1s in the past
    });

    const res = await POST(req({ action: "execute", intentId: "ap-expired-pending" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/not approved/);

    const store = storeNow();
    const intent = store.approvals.find((a: { id: string }) => a.id === "ap-expired-pending");
    expect(intent.status).toBe("expired");
  });
});

describe("execute - real apply_distill.py run into a tmpdir (proves the wiring)", () => {
  it("shells the approved op through apply_distill.py via argv+stdin and writes the memory file", async () => {
    const tmp = await import("node:fs").then((fs) =>
      fs.mkdtempSync(path.join(os.tmpdir(), "distill-route-test-")),
    );
    process.env.DISTILL_MEMORY_ROOT = tmp;

    const { body: stageBody } = await stage();
    setStatus(stageBody.approval.id, "approved");

    const res = await POST(req({ action: "execute", intentId: stageBody.approval.id }));
    const execBody = await res.json();

    expect(res.status).toBe(200);
    expect(execBody.ok).toBe(true);
    expect(execBody.name).toBe("test-distill-wiring");

    // real fs (unmocked, imported fresh) - the python subprocess wrote here directly
    const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const memPath = path.join(tmp, "kit", "test-distill-wiring.md");
    expect(realFs.existsSync(memPath)).toBe(true);
    const written = realFs.readFileSync(memPath, "utf-8");
    expect(written).toContain("name: test-distill-wiring");
    expect(written).toContain("type: feedback");
    expect(written).toContain("proves stage->approve->execute end to end");

    const memoryIndex = path.join(tmp, "kit", "MEMORY.md");
    expect(realFs.existsSync(memoryIndex)).toBe(true);
    expect(realFs.readFileSync(memoryIndex, "utf-8")).toContain("test-distill-wiring.md");

    realFs.rmSync(tmp, { recursive: true, force: true });
  }, 20000);

  it("is idempotent - a second execute on the same intent 409s", async () => {
    const tmp = await import("node:fs").then((fs) =>
      fs.mkdtempSync(path.join(os.tmpdir(), "distill-route-test-idem-")),
    );
    process.env.DISTILL_MEMORY_ROOT = tmp;

    const { body: stageBody } = await stage(validAddOp({ name: "test-distill-idempotent" }));
    setStatus(stageBody.approval.id, "approved");

    const first = await POST(req({ action: "execute", intentId: stageBody.approval.id }));
    expect(first.status).toBe(200);

    const second = await POST(req({ action: "execute", intentId: stageBody.approval.id }));
    expect(second.status).toBe(409);
    const secondBody = await second.json();
    expect(secondBody.error).toMatch(/already executed/);

    const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");
    realFs.rmSync(tmp, { recursive: true, force: true });
  }, 20000);
});
