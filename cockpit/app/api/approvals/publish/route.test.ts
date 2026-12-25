import { describe, it, expect, beforeEach, vi } from "vitest";
import crypto from "node:crypto";

/* ── hoisted in-memory world: approvals store, keys.env, fs, alert log ──────── */
const H = vi.hoisted(() => ({
  STORE: { approvals: [] as Record<string, unknown>[] },
  ENV: {} as Record<string, string>,
  ALERTS: [] as unknown[][],
  FILES: new Map<string, string>(),
  vaulted: { publishCalls: 0, failWith: null as Error | null },
}));

vi.mock("@/lib/agentForge", () => ({
  APPROVALS_FILE: "/fake/approvals.json",
  INTENT_TTL_MS: 900000,
  intentTtlMs: (kind?: string) => (kind === "post.publish" ? 86400000 : 900000),
  readApprovals: () => H.STORE,
  sweepApprovals: (store: { approvals: { status: string; expiresAt?: string; resolvedAt?: string }[] }) => {
    const now = Date.now();
    let changed = false;
    for (const a of store.approvals) {
      if (a.status === "pending" && a.expiresAt && Date.parse(a.expiresAt) < now) {
        a.status = "expired";
        a.resolvedAt = new Date().toISOString();
        changed = true;
      }
    }
    return changed;
  },
}));

vi.mock("@/lib/jsonStore", () => ({
  writeJsonAtomic: (_f: string, data: { approvals: Record<string, unknown>[] }) => {
    H.STORE = data;
  },
}));

vi.mock("@/lib/alerts", () => ({
  alertOwner: (...args: unknown[]) => {
    H.ALERTS.push(args);
    return { id: "al-test", delivered: true, deduped: false };
  },
}));

/* creds come only from the mocked keys.env reader - never the real file */
vi.mock("@/lib/keysEnv", () => ({
  readKeysEnv: (names: string[]) =>
    Object.fromEntries(names.filter((n) => H.ENV[n]).map((n) => [n, H.ENV[n]])),
}));

/* fs only for contentRef re-hashing - serve from the in-memory FILES map */
vi.mock("node:fs", async (orig) => {
  const real = (await orig()) as typeof import("node:fs");
  const read = (p: string, enc?: unknown) => {
    if (H.FILES.has(p as string)) return H.FILES.get(p as string)!;
    return real.readFileSync(p as string, enc as BufferEncoding);
  };
  return { ...real, default: { ...real, readFileSync: read }, readFileSync: read };
});

/* registry: the REAL mock adapter + a cred-requiring "vaulted" test adapter so
 * the needs-setup / sanitizer paths are exercisable (mock itself needs no creds) */
vi.mock("@/lib/publishers/registry", async () => {
  const { mockAdapter } = await import("@/lib/publishers/mock");
  const { PublishValidationError } = await import("@/lib/publishers/types");
  const vaulted = {
    channel: "vaulted",
    displayName: "Vaulted (test double)",
    requiredEnv: ["PUBLISH_VAULTED_TOKEN"],
    validate(spec: { content: string }) {
      if (!spec.content) throw new PublishValidationError("vaulted: content required");
    },
    async publish() {
      H.vaulted.publishCalls++;
      if (H.vaulted.failWith) throw H.vaulted.failWith;
      // sloppy-adapter shape: echoes a raw platform response (incl. an auth
      // header) - the route's whitelist must strip everything but id + url
      return {
        platformPostId: "vault-1",
        url: "https://vault.example/1",
        rawResponse: { headers: { authorization: "Bearer fake-echoed-auth-header-JUNK" } },
      } as { platformPostId: string; url: string };
    },
  };
  const map: Record<string, unknown> = { mock: mockAdapter, vaulted };
  return {
    getPublisher: (ch: string) => map[(ch || "").toLowerCase()],
    listChannels: () => Object.keys(map),
  };
});

import { POST } from "./route";
import { stagePublishIntent, type OutwardSpec } from "@/lib/outwardGate";
import { mockSink } from "@/lib/publishers/mock";

const SECRET = "fake-vaulted-SUPER-SECRET-VALUE";

const spec = (over: Partial<OutwardSpec> = {}): OutwardSpec => ({
  agent: "pheme",
  channel: "mock",
  target: "test-sink",
  content: "the exact approved copy",
  ...over,
});

function req(body: unknown) {
  return new Request("http://x/api/approvals/publish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function stageApproved(s: OutwardSpec): string {
  const { intentId } = stagePublishIntent(s);
  const rec = H.STORE.approvals.find((a) => a.id === intentId)!;
  rec.status = "approved";
  rec.resolvedAt = new Date().toISOString(); // fresh - inside the execute window
  return intentId;
}

const findIntent = (id: string) => H.STORE.approvals.find((a) => a.id === id)!;
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

beforeEach(() => {
  H.STORE = { approvals: [] };
  H.ENV = {};
  H.ALERTS.length = 0;
  H.FILES.clear();
  H.vaulted.publishCalls = 0;
  H.vaulted.failWith = null;
  mockSink.reset();
});

/* ── request shape ──────────────────────────────────────────────────────────── */
describe("request shape", () => {
  it("400 on missing intentId and on an unknown mode", async () => {
    expect((await POST(req({}))).status).toBe(400);
    const id = stageApproved(spec());
    expect((await POST(req({ intentId: id, mode: "yolo" }))).status).toBe(400);
    expect(mockSink.posts).toHaveLength(0);
  });
});

/* ── gate integration (unchanged contract) ──────────────────────────────────── */
describe("gate integration - the executor refuses without a live approval", () => {
  it("403 not-approved while pending, nothing sent, no stamp", async () => {
    const { intentId } = stagePublishIntent(spec());
    const res = await POST(req({ intentId, mode: "live" }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("not-approved");
    expect(mockSink.posts).toHaveLength(0);
    expect(findIntent(intentId).executedAt).toBeUndefined();
  });

  it("403 on denied and on expired intents", async () => {
    const { intentId: denied } = stagePublishIntent(spec());
    findIntent(denied).status = "denied";
    expect((await POST(req({ intentId: denied, mode: "live" }))).status).toBe(403);

    const { intentId: stale } = stagePublishIntent(spec());
    findIntent(stale).expiresAt = new Date(Date.now() - 1000).toISOString();
    const res = await POST(req({ intentId: stale, mode: "live" }));
    expect(res.status).toBe(403);
    expect(findIntent(stale).status).toBe("expired");
    expect(mockSink.posts).toHaveLength(0);
  });

  it("403 already-executed on a replayed approval", async () => {
    const id = stageApproved(spec());
    findIntent(id).executedAt = new Date().toISOString();
    const res = await POST(req({ intentId: id, mode: "live" }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("already-executed");
  });
});

/* ── registry dispatch ──────────────────────────────────────────────────────── */
describe("registry dispatch", () => {
  it("403 unknown-channel for an approved intent on a channel with no adapter - alert, NO stamp", async () => {
    const id = stageApproved(spec({ channel: "x" }));
    const res = await POST(req({ intentId: id, mode: "live" }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("unknown-channel");
    expect(findIntent(id).executedAt).toBeUndefined(); // approval NOT burnt
    expect(H.ALERTS.length).toBeGreaterThan(0);
  });
});

/* ── creds fail-closed ──────────────────────────────────────────────────────── */
describe("creds fail-closed", () => {
  it("403 needs-setup naming the missing KEY NAMES only; publish() never called; no stamp", async () => {
    const id = stageApproved(spec({ channel: "vaulted" }));
    const res = await POST(req({ intentId: id, mode: "live" }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("needs-setup");
    expect(body.missing).toEqual(["PUBLISH_VAULTED_TOKEN"]);
    expect(H.vaulted.publishCalls).toBe(0);
    expect(findIntent(id).executedAt).toBeUndefined();
    expect(H.ALERTS.length).toBeGreaterThan(0);
  });
});

/* ── anti-swap: send-truth is intent.spec, never the request body ───────────── */
describe("anti-swap - body content/channel/target are IGNORED", () => {
  it("mock receives exactly intent.spec content even when the body tries to swap it", async () => {
    const id = stageApproved(spec());
    const res = await POST(
      req({
        intentId: id,
        mode: "live",
        content: "EVIL swapped copy",
        channel: "x",
        target: "@attacker",
      }),
    );
    expect(res.status).toBe(200);
    expect(mockSink.posts).toHaveLength(1);
    expect(mockSink.posts[0].content).toBe("the exact approved copy");
    expect(mockSink.posts[0].target).toBe("test-sink");
  });
});

/* ── content pinning ────────────────────────────────────────────────────────── */
describe("content pinning (contentRef + contentSha256)", () => {
  it("403 content-drift when the artifact changed after staging - no publish, no stamp burnt for nothing", async () => {
    H.FILES.set("/fake/draft.md", "draft v2 - MUTATED after approval");
    const id = stageApproved(
      spec({ contentRef: "/fake/draft.md", contentSha256: sha256("draft v1 - approved") }),
    );
    const res = await POST(req({ intentId: id, mode: "live" }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("content-drift");
    expect(mockSink.posts).toHaveLength(0);
    expect(findIntent(id).executedAt).toBeUndefined();
  });

  it("403 content-drift when the contentRef artifact is unreadable or unpinned", async () => {
    const id = stageApproved(spec({ contentRef: "/fake/gone.md", contentSha256: sha256("x") }));
    expect((await POST(req({ intentId: id, mode: "live" }))).status).toBe(403);

    const id2 = stageApproved(spec({ contentRef: "/fake/draft.md" })); // no pinned hash
    H.FILES.set("/fake/draft.md", "whatever");
    expect((await POST(req({ intentId: id2, mode: "live" }))).status).toBe(403);
    expect(mockSink.posts).toHaveLength(0);
  });

  it("publishes when the artifact hash still matches the pin", async () => {
    H.FILES.set("/fake/draft.md", "draft v1 - approved");
    const id = stageApproved(
      spec({ contentRef: "/fake/draft.md", contentSha256: sha256("draft v1 - approved") }),
    );
    expect((await POST(req({ intentId: id, mode: "live" }))).status).toBe(200);
    expect(mockSink.posts).toHaveLength(1);
  });
});

/* ── dry-run ────────────────────────────────────────────────────────────────── */
describe("dry-run mode (the preventive behavior, kept as a permanent mode)", () => {
  it("returns the would-send payload, publishes NOTHING, stamps NOTHING - then live succeeds", async () => {
    const id = stageApproved(spec());
    const dry = await POST(req({ intentId: id, mode: "dry-run" }));
    expect(dry.status).toBe(200);
    const body = await dry.json();
    expect(body.dryRun).toBe(true);
    expect(body.wouldSend.content).toBe("the exact approved copy");
    expect(mockSink.posts).toHaveLength(0);
    expect(findIntent(id).executedAt).toBeUndefined();

    const live = await POST(req({ intentId: id, mode: "live" }));
    expect(live.status).toBe(200);
    expect(mockSink.posts).toHaveLength(1);
  });

  it("defaults to dry-run when mode is omitted (fail-safe)", async () => {
    const id = stageApproved(spec());
    const res = await POST(req({ intentId: id }));
    expect((await res.json()).dryRun).toBe(true);
    expect(mockSink.posts).toHaveLength(0);
  });
});

/* ── live send + at-most-once ───────────────────────────────────────────────── */
describe("live send - happy path and no-double-post", () => {
  it("200 with the PublishResult persisted onto the intent", async () => {
    const id = stageApproved(spec());
    const res = await POST(req({ intentId: id, mode: "live" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.result.platformPostId).toMatch(/^mock-/);
    const rec = findIntent(id);
    expect(rec.executedAt).toBeTruthy();
    expect((rec.publishResult as { url?: string }).url).toContain("mock://");
  });

  it("a second live execute is refused and the sink still holds EXACTLY one post", async () => {
    const id = stageApproved(spec());
    expect((await POST(req({ intentId: id, mode: "live" }))).status).toBe(200);
    const second = await POST(req({ intentId: id, mode: "live" }));
    expect(second.status).toBe(403);
    expect((await second.json()).code).toBe("already-executed");
    expect(mockSink.posts).toHaveLength(1);
  });
});

/* ── failure path + sanitizer + secrets hygiene ─────────────────────────────── */
describe("failure path - at-most-once burn + sanitized executeError", () => {
  it("502 on adapter failure; approval burnt; executeError persisted WITHOUT the cred value; alert fired", async () => {
    H.ENV.PUBLISH_VAULTED_TOKEN = SECRET;
    H.vaulted.failWith = new Error(`platform rejected token ${SECRET} (401)`);
    const id = stageApproved(spec({ channel: "vaulted" }));

    const res = await POST(req({ intentId: id, mode: "live" }));
    expect(res.status).toBe(502);
    const bodyText = JSON.stringify(await res.json());
    expect(bodyText).not.toContain(SECRET);

    const rec = findIntent(id);
    expect(rec.executedAt).toBeTruthy(); // burnt - re-stage to retry
    expect(String(rec.executeError)).toContain("platform rejected token");
    expect(String(rec.executeError)).not.toContain(SECRET);
    expect(JSON.stringify(H.STORE)).not.toContain(SECRET);
    expect(H.ALERTS.length).toBeGreaterThan(0);
    expect(JSON.stringify(H.ALERTS)).not.toContain(SECRET);

    // burnt approval cannot be retried
    const retry = await POST(req({ intentId: id, mode: "live" }));
    expect(retry.status).toBe(403);
    expect(H.vaulted.publishCalls).toBe(1);
  });

  it("publishResult is whitelist-copied - adapter junk (raw platform response) never persists", async () => {
    H.ENV.PUBLISH_VAULTED_TOKEN = SECRET;
    const id = stageApproved(spec({ channel: "vaulted" }));
    const res = await POST(req({ intentId: id, mode: "live" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body.result).sort()).toEqual(["platformPostId", "url"]);
    const rec = findIntent(id);
    expect(Object.keys(rec.publishResult as object).sort()).toEqual(["platformPostId", "url"]);
    expect(JSON.stringify(H.STORE)).not.toContain("fake-echoed-auth-header-JUNK");
  });

  it("secrets hygiene on SUCCESS too: no cred value in response or persisted intent", async () => {
    H.ENV.PUBLISH_VAULTED_TOKEN = SECRET;
    const id = stageApproved(spec({ channel: "vaulted" }));
    const res = await POST(req({ intentId: id, mode: "live" }));
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).not.toContain(SECRET);
    expect(JSON.stringify(H.STORE)).not.toContain(SECRET);
  });
});
