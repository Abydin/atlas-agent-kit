import { describe, it, expect, beforeEach, vi } from "vitest";
import crypto from "node:crypto";

const H = vi.hoisted(() => ({
  STORE: { approvals: [] as Record<string, unknown>[] },
  FILES: new Map<string, string>(),
}));

vi.mock("@/lib/agentForge", () => ({
  APPROVALS_FILE: "/fake/approvals.json",
  INTENT_TTL_MS: 900000,
  intentTtlMs: (kind?: string) => (kind === "post.publish" ? 86400000 : 900000),
  readApprovals: () => H.STORE,
  sweepApprovals: () => false,
}));

vi.mock("@/lib/jsonStore", () => ({
  writeJsonAtomic: (_f: string, data: { approvals: Record<string, unknown>[] }) => {
    H.STORE = data;
  },
}));

vi.mock("@/lib/alerts", () => ({ alertOwner: () => ({ id: "al-test", delivered: true, deduped: false }) }));

vi.mock("node:fs", async (orig) => {
  const real = (await orig()) as typeof import("node:fs");
  const read = (p: string, enc?: unknown) => {
    if (H.FILES.has(p as string)) return H.FILES.get(p as string)!;
    return real.readFileSync(p as string, enc as BufferEncoding);
  };
  return { ...real, default: { ...real, readFileSync: read }, readFileSync: read };
});

import { POST } from "./route";

function req(body: unknown) {
  return new Request("http://x/api/publish/stage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

beforeEach(() => {
  H.STORE = { approvals: [] };
  H.FILES.clear();
});

describe("POST /api/publish/stage", () => {
  it("stages a valid mock post.publish spec, pending, tier 2", async () => {
    const res = await POST(
      req({ agent: "pheme", channel: "mock", target: "test-sink", content: "hello" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.staged).toBe(true);
    const rec = H.STORE.approvals.find((a) => a.id === body.intentId)!;
    expect(rec.status).toBe("pending");
    expect(rec.tier).toBe(2);
    expect(rec.kind).toBe("post.publish");
  });

  it("stages a message.send intent when kind is given", async () => {
    const res = await POST(
      req({ kind: "message.send", agent: "pheme", channel: "mock", target: "test-sink", content: "hi" }),
    );
    const body = await res.json();
    const rec = H.STORE.approvals.find((a) => a.id === body.intentId)!;
    expect(rec.kind).toBe("message.send");
  });

  it("400 on a PRESENT but invalid kind - never silently coerced to post.publish", async () => {
    const res = await POST(
      req({ kind: "post.pubish", agent: "pheme", channel: "mock", target: "t", content: "c" }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/kind/);
    expect(H.STORE.approvals).toHaveLength(0);
  });

  it("normalizes channel to lowercase", async () => {
    const res = await POST(req({ agent: "pheme", channel: "MOCK", target: "t", content: "c" }));
    const body = await res.json();
    const rec = H.STORE.approvals.find((a) => a.id === body.intentId)!;
    expect((rec.spec as { channel: string }).channel).toBe("mock");
  });

  it("refuses an unknown channel, naming the known list, before any intent exists", async () => {
    const res = await POST(req({ agent: "pheme", channel: "x", target: "t", content: "c" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/known/);
    expect(body.knownChannels).toEqual(["mock"]);
    expect(H.STORE.approvals).toHaveLength(0);
  });

  it("runs adapter.validate at STAGE time - oversize spec refused before an approval exists", async () => {
    const res = await POST(
      req({ agent: "pheme", channel: "mock", target: "t", content: "x".repeat(10_001) }),
    );
    expect(res.status).toBe(422);
    expect(H.STORE.approvals).toHaveLength(0);
  });

  it("refuses a spec missing agent/channel/target/content", async () => {
    const res = await POST(req({ agent: "pheme", channel: "mock", target: "", content: "c" }));
    expect(res.status).toBe(400);
    expect(H.STORE.approvals).toHaveLength(0);
  });

  it("pins contentSha256 when contentRef is present", async () => {
    H.FILES.set("/fake/draft.md", "draft body");
    const res = await POST(
      req({ agent: "pheme", channel: "mock", target: "t", content: "c", contentRef: "/fake/draft.md" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const rec = H.STORE.approvals.find((a) => a.id === body.intentId)!;
    expect((rec.spec as { contentSha256: string }).contentSha256).toBe(sha256("draft body"));
  });

  it("400s cleanly when contentRef is unreadable (no intent staged)", async () => {
    const res = await POST(
      req({ agent: "pheme", channel: "mock", target: "t", content: "c", contentRef: "/fake/gone.md" }),
    );
    expect(res.status).toBe(400);
    expect(H.STORE.approvals).toHaveLength(0);
  });

  it("400 on invalid JSON", async () => {
    const res = await POST(new Request("http://x", { method: "POST", body: "{not json" }));
    expect(res.status).toBe(400);
  });
});
