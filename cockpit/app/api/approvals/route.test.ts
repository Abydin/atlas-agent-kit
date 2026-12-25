import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import os from "node:os";
import path from "node:path";

/**
 * M3 [gate]: denied/expired/executed are terminal - PATCH must refuse any
 * transition off a terminal status (e.g. denied -> approved resurrecting a
 * rejected intent). Fakes node:fs so nothing here touches the real
 * data/approvals.json.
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

import { GET, POST, PATCH } from "./route";

const APPROVALS_FILE = path.join(
  process.env.ATLAS_HOME || path.resolve(process.cwd(), ".."),
  "data",
  "approvals.json",
);

function storeNow() {
  return JSON.parse(files.get(normPath(APPROVALS_FILE)) || '{"approvals":[]}');
}

function req(body: unknown, method = "PATCH") {
  return new Request("http://x/api/approvals", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  files.clear();
  files.set(normPath(APPROVALS_FILE), JSON.stringify({ approvals: [] }));
});

async function stagePending(over: Record<string, unknown> = {}) {
  const res = await POST(
    new Request("http://x/api/approvals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "TestAgent", action: "a test action", ...over }),
    }),
  );
  return (await res.json()) as { id: string };
}

describe("PATCH - terminal states (T6)", () => {
  it("409s on denied -> approved (denied is terminal)", async () => {
    const entry = await stagePending();
    const denyRes = await PATCH(req({ id: entry.id, status: "denied" }));
    expect(denyRes.status).toBe(200);

    const res = await PATCH(req({ id: entry.id, status: "approved" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/terminal/);

    // status must still read "denied", never flipped to "approved"
    const store = storeNow();
    expect(store.approvals.find((a: { id: string }) => a.id === entry.id).status).toBe("denied");
  });

  it("409s on an executed intent, even if status were somehow re-set to approved", async () => {
    const entry = await stagePending();
    // simulate: approved + already executed (as an executor would stamp it)
    const store = storeNow();
    const a = store.approvals.find((x: { id: string }) => x.id === entry.id);
    a.status = "approved";
    a.executedAt = new Date().toISOString();
    files.set(normPath(APPROVALS_FILE), JSON.stringify(store));

    const res = await PATCH(req({ id: entry.id, status: "denied" }));
    expect(res.status).toBe(409);
  });

  it("allows the normal pending -> approved transition", async () => {
    const entry = await stagePending();
    const res = await PATCH(req({ id: entry.id, status: "approved" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("approved");
  });
});

describe("PATCH · memory.distill auto-execute (t-341 item 1)", () => {
  afterEach(() => {
    delete process.env.DISTILL_MEMORY_ROOT;
  });

  function insertDistillIntent(id: string, over: Record<string, unknown> = {}) {
    const store = storeNow();
    store.approvals.unshift({
      id,
      agent: "Mnemosyne",
      agentColor: "#7048E8",
      action: 'ADD memory "test-auto-execute" (feedback) -> atlas-agent-kit',
      tag: "public",
      status: "pending",
      createdAt: new Date().toISOString(),
      kind: "memory.distill",
      spec: {
        op: "ADD",
        name: "test-auto-execute",
        type: "feedback",
        description: "t-341 item 1: approving from any surface must execute",
        body: "Approving a memory.distill intent from RightRail must apply it to canon, not just record the approval.",
        target_folder: "kit",
        originSessionId: "sess-t341-1",
        matched_memory: null,
        distance: null,
      },
      tier: 1,
      ...over,
    });
    files.set(normPath(APPROVALS_FILE), JSON.stringify(store));
  }

  // t-341 item 1 [MOST IMPORTANT]: this is the bug itself. RightRail used to
  // PATCH status only and never call execute -- an approval from that
  // surface never applied to canon. The fix moves execute behind THIS
  // shared PATCH handler so every approve surface (RightRail included)
  // inherits it automatically. This test proves the real wiring end to end
  // (a REAL apply_distill.py subprocess, redirected into a tmpdir) rather
  // than a mock of it.
  it("approving a memory.distill intent through the shared PATCH handler actually writes the memory to canon", async () => {
    const tmp = await import("node:fs").then((fs) =>
      fs.mkdtempSync(path.join(os.tmpdir(), "approvals-route-test-")),
    );
    process.env.DISTILL_MEMORY_ROOT = tmp;

    insertDistillIntent("ap-distill-1");
    const res = await PATCH(req({ id: "ap-distill-1", status: "approved" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("approved");
    expect(body.executedAt).toBeTruthy();
    expect(body.executeError).toBeUndefined();

    const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const memPath = path.join(tmp, "kit", "test-auto-execute.md");
    expect(realFs.existsSync(memPath)).toBe(true);
    expect(realFs.readFileSync(memPath, "utf-8")).toContain("must apply it to canon");
    realFs.rmSync(tmp, { recursive: true, force: true });
  }, 20000);

  // Double-execution guard: a second PATCH on the same (now-approved,
  // now-executed) intent must be refused by the M3 terminal-state gate --
  // it never reaches execute a second time. This is the mechanism that
  // makes it safe if two approve surfaces (or a slow double-click) both
  // fire PATCH for the same intent.
  it("a second PATCH on an already-executed intent 409s and never re-executes", async () => {
    const tmp = await import("node:fs").then((fs) =>
      fs.mkdtempSync(path.join(os.tmpdir(), "approvals-route-test-double-")),
    );
    process.env.DISTILL_MEMORY_ROOT = tmp;

    insertDistillIntent("ap-distill-2");
    const first = await PATCH(req({ id: "ap-distill-2", status: "approved" }));
    expect(first.status).toBe(200);

    const second = await PATCH(req({ id: "ap-distill-2", status: "denied" }));
    expect(second.status).toBe(409);
    const secondBody = await second.json();
    expect(secondBody.error).toMatch(/terminal/);

    const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const memPath = path.join(tmp, "kit", "test-auto-execute.md");
    // written exactly once by the first PATCH -- content is the single body,
    // not duplicated by any second execute attempt
    const text = realFs.readFileSync(memPath, "utf-8");
    expect(text.match(/must apply it to canon/g)?.length).toBe(1);
    realFs.rmSync(tmp, { recursive: true, force: true });
  }, 20000);

  // Execute failure must not be silently lost: the approval record itself
  // (status: approved) is real -- the apply failure rides along as
  // executeError on the SAME response, exactly what RightRail/ApprovalsView
  // now read to surface a "apply failed" banner instead of the card just
  // vanishing.
  it("an execute failure surfaces via executeError on the PATCH response, without losing the approval", async () => {
    const tmp = await import("node:fs").then((fs) =>
      fs.mkdtempSync(path.join(os.tmpdir(), "approvals-route-test-fail-")),
    );
    process.env.DISTILL_MEMORY_ROOT = tmp;

    // a garbage stored spec that execute-time re-validation will 422 on
    insertDistillIntent("ap-distill-3", {
      spec: { op: "ADD", name: "", type: "bogus-type", description: "", body: "", target_folder: "not-a-real-folder" },
    });
    const res = await PATCH(req({ id: "ap-distill-3", status: "approved" }));
    // the approval itself succeeds -- 200, not 422/500
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("approved");
    expect(body.executedAt).toBeUndefined();
    expect(body.executeError).toMatch(/stored op invalid/);
  });
});

describe("GET ?include=failed (S1)", () => {
  it("surfaces an approved-but-failed-execute intent alongside pending", async () => {
    const entry = await stagePending();
    await PATCH(req({ id: entry.id, status: "approved" }));

    const store = storeNow();
    const a = store.approvals.find((x: { id: string }) => x.id === entry.id);
    a.executeError = "apply failed: boom";
    files.set(normPath(APPROVALS_FILE), JSON.stringify(store));

    const res = await GET(new Request("http://x/api/approvals?include=failed"));
    const body = await res.json();
    expect(body.failed).toHaveLength(1);
    expect(body.failed[0].id).toBe(entry.id);
  });

  it("omits `failed` entirely without the include param", async () => {
    const res = await GET(new Request("http://x/api/approvals"));
    const body = await res.json();
    expect(body.failed).toBeUndefined();
  });
});

describe("PATCH approver token (optional, off by default)", () => {
  afterEach(() => vi.unstubAllEnvs());

  function patchWith(id: string, headers: Record<string, string> = {}) {
    return PATCH(
      new Request("http://x/api/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ id, status: "approved" }),
      }),
    );
  }

  it("is not enforced when COCKPIT_APPROVER_TOKEN is unset", async () => {
    const id = (await stagePending()).id;
    expect((await patchWith(id)).status).toBe(200);
  });

  it("403s without or with a wrong token when set, and allows the right one", async () => {
    vi.stubEnv("COCKPIT_APPROVER_TOKEN", "s3cret-human-token");
    const id = (await stagePending()).id;
    expect((await patchWith(id)).status).toBe(403);
    expect((await patchWith(id, { "x-approver-token": "wrong" })).status).toBe(403);
    expect(storeNow().approvals[0].status).toBe("pending");
    expect((await patchWith(id, { "x-approver-token": "s3cret-human-token" })).status).toBe(200);
    expect(storeNow().approvals[0].status).toBe("approved");
  });
  it("still 403s without a header after startup capture removed the env var (what next start does)", async () => {
    vi.stubEnv("COCKPIT_APPROVER_TOKEN", "s3cret-human-token");
    const { captureApproverToken } = await import("@/lib/childEnv");
    captureApproverToken();
    expect(process.env.COCKPIT_APPROVER_TOKEN).toBeUndefined();
    const id = (await stagePending()).id;
    expect((await patchWith(id)).status).toBe(403);
    expect((await patchWith(id, { "x-approver-token": "wrong" })).status).toBe(403);
    expect((await patchWith(id, { "x-approver-token": "s3cret-human-token" })).status).toBe(200);
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("atlas.cockpit.approver")];
  });

  it("denies everything when the token file is empty or whitespace-only (misconfiguration)", async () => {
    // node:fs is faked above: write the real file with the real fs for the mode check,
    // and mirror its content into the fake map that readFileSync serves.
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const f = path.join(os.tmpdir(), `apr-empty-${process.pid}`);
    fs.writeFileSync(f, "  \n");
    fs.chmodSync(f, 0o600);
    files.set(f, "  \n");
    vi.stubEnv("COCKPIT_APPROVER_TOKEN_FILE", f);
    const id = (await stagePending()).id;
    expect((await patchWith(id)).status).toBe(403);
    expect((await patchWith(id, { "x-approver-token": "" })).status).toBe(403);
    expect((await patchWith(id, { "x-approver-token": "anything" })).status).toBe(403);
    fs.rmSync(f);
  });
});
