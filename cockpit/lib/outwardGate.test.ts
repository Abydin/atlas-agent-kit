import { describe, it, expect, vi, beforeEach } from "vitest";

/* In-memory approvals store the mocked agentForge/jsonStore read+write against, so
 * these tests never touch the real data/approvals.json. */
interface Rec {
  id: string;
  status: string;
  kind?: string;
  expiresAt?: string;
  executedAt?: string;
  resolvedAt?: string;
  [k: string]: unknown;
}
let STORE: { approvals: Rec[] } = { approvals: [] };

vi.mock("@/lib/agentForge", async () => ({
  APPROVALS_FILE: "/fake/approvals.json",
  INTENT_TTL_MS: 900000,
  // real-shape per-kind TTL (mapping itself is covered by agentForge.ttl.test.ts)
  intentTtlMs: (kind?: string) => (kind === "post.publish" ? 86400000 : 900000),
  readApprovals: () => STORE,
  // real-shape lazy sweep: pending past expiresAt -> expired
  sweepApprovals: (store: { approvals: Rec[] }) => {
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
  writeJsonAtomic: (_file: string, data: { approvals: Rec[] }) => {
    STORE = data;
  },
}));

/* Track alertOwner calls (fence-refusal -> alert wiring) without touching the
 * real alert channel (curl/ntfy) or logs/alerts.jsonl. */
export const ALERT_CALLS: unknown[][] = [];
vi.mock("@/lib/alerts", () => ({
  alertOwner: (...args: unknown[]) => {
    ALERT_CALLS.push(args);
    return { id: "al-test", delivered: true, deduped: false };
  },
}));

import {
  stagePublishIntent,
  stageMessageIntent,
  stageOutwardIntent,
  assertOutwardIntentApproved,
  markOutwardIntentExecuted,
  claimOutwardIntentForExecution,
  OUTWARD_EXECUTE_WINDOW_MS,
  isOutwardKind,
  OutwardGateError,
  OUTWARD_KINDS,
  type OutwardSpec,
} from "@/lib/outwardGate";

const spec = (over: Partial<OutwardSpec> = {}): OutwardSpec => ({
  agent: "pheme",
  channel: "x",
  target: "@owner",
  content: "ExampleMonorepo launch thread",
  ...over,
});

beforeEach(() => {
  STORE = { approvals: [] };
  ALERT_CALLS.length = 0;
});

describe("outward kinds", () => {
  it("recognizes the two outward kinds and nothing else", () => {
    expect(OUTWARD_KINDS).toEqual(["post.publish", "message.send"]);
    expect(isOutwardKind("post.publish")).toBe(true);
    expect(isOutwardKind("message.send")).toBe(true);
    expect(isOutwardKind("capped.merge-review")).toBe(false);
    expect(isOutwardKind(undefined)).toBe(false);
  });
});

describe("staging outward intents", () => {
  it("stages a pending post.publish intent (tag public, tier 2, TTL set)", () => {
    const { intentId, expiresAt } = stagePublishIntent(spec());
    expect(intentId).toMatch(/^ap-/);
    const rec = STORE.approvals.find((a) => a.id === intentId)!;
    expect(rec.kind).toBe("post.publish");
    expect(rec.status).toBe("pending");
    expect(rec.tag).toBe("public");
    expect(rec.tier).toBe(2);
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());
  });

  it("stages a message.send intent via the wrapper", () => {
    const { intentId } = stageMessageIntent(spec({ channel: "chat", target: "the user" }));
    expect(STORE.approvals.find((a) => a.id === intentId)!.kind).toBe("message.send");
  });

  it("refuses to stage an incomplete spec", () => {
    expect(() => stagePublishIntent(spec({ content: "" }))).toThrow(OutwardGateError);
    expect(() => stagePublishIntent(spec({ target: "" }))).toThrow(/agent, channel, target/);
  });

  it("refuses an unknown kind", () => {
    // @ts-expect-error deliberately bad kind
    expect(() => stageOutwardIntent("post.now", spec())).toThrow(/unknown outward kind/);
  });
});

describe("assertOutwardIntentApproved - the executor gate", () => {
  it("REFUSES a send when the intent is still pending (no approval)", () => {
    const { intentId } = stagePublishIntent(spec());
    expect(() => assertOutwardIntentApproved(intentId)).toThrow(OutwardGateError);
    try {
      assertOutwardIntentApproved(intentId);
    } catch (e) {
      expect((e as OutwardGateError).code).toBe("not-approved");
    }
  });

  it("fires alertOwner (criterion=legal) on a real refusal (autonomy-matrix #3)", () => {
    const { intentId } = stagePublishIntent(spec());
    expect(() => assertOutwardIntentApproved(intentId)).toThrow();
    expect(ALERT_CALLS.length).toBe(1);
    expect(ALERT_CALLS[0][0]).toBe("legal");
  });

  it("does NOT alert on the trivial empty-intentId caller bug", () => {
    expect(() => assertOutwardIntentApproved("")).toThrow();
    expect(ALERT_CALLS.length).toBe(0);
  });

  it("REFUSES a send with no intentId", () => {
    expect(() => assertOutwardIntentApproved("")).toThrow(/no intentId/);
  });

  it("REFUSES a send for a non-existent intent", () => {
    expect(() => assertOutwardIntentApproved("ap-nope")).toThrow(/not found/);
  });

  it("REFUSES a denied intent", () => {
    const { intentId } = stagePublishIntent(spec());
    STORE.approvals[0].status = "denied";
    expect(() => assertOutwardIntentApproved(intentId)).toThrow(/not approved/);
  });

  it("REFUSES an expired intent (TTL lapsed, fail-closed)", () => {
    const { intentId } = stagePublishIntent(spec());
    // shove expiry into the past - the gate's lazy sweep flips it to expired
    STORE.approvals[0].expiresAt = new Date(Date.now() - 1000).toISOString();
    expect(() => assertOutwardIntentApproved(intentId)).toThrow(OutwardGateError);
    expect(STORE.approvals[0].status).toBe("expired");
  });

  it("REFUSES a non-outward intent (e.g. a merge-review) via this gate", () => {
    STORE.approvals.unshift({ id: "ap-merge", status: "approved", kind: "capped.merge-review" });
    expect(() => assertOutwardIntentApproved("ap-merge")).toThrow(/not an outward intent/);
  });

  it("REFUSES on a kind mismatch (post approval cannot authorize a message send)", () => {
    const { intentId } = stagePublishIntent(spec());
    STORE.approvals[0].status = "approved";
    expect(() => assertOutwardIntentApproved(intentId, "message.send")).toThrow(/kind/);
  });

  it("PASSES only once the user has approved the matching intent", () => {
    const { intentId } = stagePublishIntent(spec());
    STORE.approvals[0].status = "approved"; // the user approves
    const intent = assertOutwardIntentApproved(intentId, "post.publish");
    expect(intent.id).toBe(intentId);
  });

  it("REFUSES replay: once executed, the same approval cannot send again", () => {
    const { intentId } = stagePublishIntent(spec());
    STORE.approvals[0].status = "approved";
    assertOutwardIntentApproved(intentId); // ok
    markOutwardIntentExecuted(intentId);
    expect(() => assertOutwardIntentApproved(intentId)).toThrow(/already executed/);
  });
});

describe("per-kind pending TTL (t-223 decision 3)", () => {
  it("stages post.publish with the long (24h) pending window", () => {
    const { expiresAt } = stagePublishIntent(spec());
    const ttl = Date.parse(expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(ttl).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
  });

  it("stages message.send with the short default window", () => {
    const { expiresAt } = stageMessageIntent(spec({ channel: "chat", target: "the user" }));
    const ttl = Date.parse(expiresAt) - Date.now();
    expect(ttl).toBeLessThanOrEqual(15 * 60 * 1000);
  });
});

describe("claimOutwardIntentForExecution - at-most-once claim (t-223)", () => {
  const approve = (intentId: string) => {
    const rec = STORE.approvals.find((a) => a.id === intentId)!;
    rec.status = "approved";
    rec.resolvedAt = new Date().toISOString();
  };

  it("hands the intent to the single winner and stamps executedAt", () => {
    const { intentId } = stagePublishIntent(spec());
    approve(intentId);
    const intent = claimOutwardIntentForExecution(intentId);
    expect(intent.id).toBe(intentId);
    expect(STORE.approvals.find((a) => a.id === intentId)!.executedAt).toBeTruthy();
  });

  it("REFUSES the second claim - a double public post is impossible", () => {
    const { intentId } = stagePublishIntent(spec());
    approve(intentId);
    claimOutwardIntentForExecution(intentId); // winner
    try {
      claimOutwardIntentForExecution(intentId);
      expect.unreachable("second claim must throw");
    } catch (e) {
      expect((e as OutwardGateError).code).toBe("already-executed");
    }
  });

  it("interleaved claims: exactly ONE wins, executedAt is stamped once", () => {
    const { intentId } = stagePublishIntent(spec());
    approve(intentId);
    let wins = 0;
    let losses = 0;
    for (let i = 0; i < 5; i++) {
      try {
        claimOutwardIntentForExecution(intentId);
        wins++;
      } catch {
        losses++;
      }
    }
    expect(wins).toBe(1);
    expect(losses).toBe(4);
  });

  it("REFUSES to claim a pending (unapproved) intent", () => {
    const { intentId } = stagePublishIntent(spec());
    expect(() => claimOutwardIntentForExecution(intentId)).toThrow(OutwardGateError);
    expect(STORE.approvals.find((a) => a.id === intentId)!.executedAt).toBeUndefined();
  });

  it("REFUSES to claim a non-existent or non-outward intent", () => {
    expect(() => claimOutwardIntentForExecution("ap-nope")).toThrow(/not found/);
    STORE.approvals.unshift({ id: "ap-merge2", status: "approved", kind: "capped.merge-review" });
    expect(() => claimOutwardIntentForExecution("ap-merge2")).toThrow(/not an outward intent/);
  });

  it("REFUSES a stale approval - post-approval EXECUTE window stays short", () => {
    const { intentId } = stagePublishIntent(spec());
    const rec = STORE.approvals.find((a) => a.id === intentId)!;
    rec.status = "approved";
    rec.resolvedAt = new Date(Date.now() - OUTWARD_EXECUTE_WINDOW_MS - 1000).toISOString();
    try {
      claimOutwardIntentForExecution(intentId);
      expect.unreachable("stale approval must not claim");
    } catch (e) {
      expect((e as OutwardGateError).code).toBe("execute-window-expired");
    }
    // fail-closed: the stale approval is burnt (expired), never executable later
    expect(rec.status).toBe("expired");
    expect(rec.executedAt).toBeUndefined();
  });

  it("REFUSES an approved intent with NO resolvedAt - the fuse fails CLOSED, not open", () => {
    const { intentId } = stagePublishIntent(spec());
    const rec = STORE.approvals.find((a) => a.id === intentId)!;
    rec.status = "approved";
    delete rec.resolvedAt; // approval record lost its timestamp - window unverifiable
    try {
      claimOutwardIntentForExecution(intentId);
      expect.unreachable("missing resolvedAt must not claim");
    } catch (e) {
      expect((e as OutwardGateError).code).toBe("no-resolved-at");
    }
    expect(rec.executedAt).toBeUndefined();
  });

  it("REFUSES an approved intent with a MALFORMED resolvedAt - NaN never fails open", () => {
    const { intentId } = stagePublishIntent(spec());
    const rec = STORE.approvals.find((a) => a.id === intentId)!;
    rec.status = "approved";
    rec.resolvedAt = "not-a-real-timestamp";
    try {
      claimOutwardIntentForExecution(intentId);
      expect.unreachable("malformed resolvedAt must not claim");
    } catch (e) {
      expect((e as OutwardGateError).code).toBe("bad-resolved-at");
    }
    expect(rec.executedAt).toBeUndefined();
  });

  it("a fresh approval inside the execute window claims fine", () => {
    const { intentId } = stagePublishIntent(spec());
    const rec = STORE.approvals.find((a) => a.id === intentId)!;
    rec.status = "approved";
    rec.resolvedAt = new Date(Date.now() - 60_000).toISOString(); // 1 min ago
    expect(claimOutwardIntentForExecution(intentId).id).toBe(intentId);
  });
});

describe("markOutwardIntentExecuted", () => {
  it("stamps executedAt and is idempotent", () => {
    const { intentId } = stagePublishIntent(spec());
    STORE.approvals[0].status = "approved";
    const first = markOutwardIntentExecuted(intentId).executedAt;
    expect(first).toBeTruthy();
    const second = markOutwardIntentExecuted(intentId).executedAt;
    expect(second).toBe(first); // idempotent - no re-stamp
  });
});
