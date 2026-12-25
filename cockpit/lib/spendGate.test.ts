import { describe, it, expect, beforeEach, vi } from "vitest";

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
  readApprovals: () => STORE,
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
  stageSpendIntent,
  assertSpendApproved,
  markSpendIntentExecuted,
  isSpendKind,
  SpendGateError,
  SPEND_KIND,
  type SpendSpec,
} from "@/lib/spendGate";

const spec = (over: Partial<SpendSpec> = {}): SpendSpec => ({
  agent: "hephaestus",
  vendor: "eas",
  action: "eas build --platform ios",
  estimatedCost: "1 EAS build credit (~$1)",
  ...over,
});

beforeEach(() => {
  STORE = { approvals: [] };
  ALERT_CALLS.length = 0;
});

describe("spend kind", () => {
  it("recognizes only spend.authorize", () => {
    expect(SPEND_KIND).toBe("spend.authorize");
    expect(isSpendKind("spend.authorize")).toBe(true);
    expect(isSpendKind("post.publish")).toBe(false);
    expect(isSpendKind(undefined)).toBe(false);
  });
});

describe("staging spend intents", () => {
  it("stages a pending spend intent (tag spends, tier 2, TTL set)", () => {
    const { intentId, expiresAt } = stageSpendIntent(spec());
    expect(intentId).toMatch(/^ap-/);
    const rec = STORE.approvals.find((a) => a.id === intentId)!;
    expect(rec.kind).toBe("spend.authorize");
    expect(rec.status).toBe("pending");
    expect(rec.tag).toBe("spends");
    expect(rec.tier).toBe(2);
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());
  });

  it("refuses to stage an incomplete spec", () => {
    expect(() => stageSpendIntent(spec({ estimatedCost: "" }))).toThrow(SpendGateError);
    expect(() => stageSpendIntent(spec({ vendor: "" }))).toThrow(/agent, vendor, action/);
  });
});

describe("assertSpendApproved - the executor gate", () => {
  it("REFUSES a spend when the intent is still pending (no approval)", () => {
    const { intentId } = stageSpendIntent(spec());
    expect(() => assertSpendApproved(intentId)).toThrow(SpendGateError);
    try {
      assertSpendApproved(intentId);
    } catch (e) {
      expect((e as SpendGateError).code).toBe("not-approved");
    }
  });

  it("REFUSES a spend with no intentId", () => {
    expect(() => assertSpendApproved("")).toThrow(/no intentId/);
  });

  it("fires alertOwner (criterion=spend) on a real refusal (autonomy-matrix #2)", () => {
    const { intentId } = stageSpendIntent(spec());
    expect(() => assertSpendApproved(intentId)).toThrow();
    expect(ALERT_CALLS.length).toBe(1);
    expect(ALERT_CALLS[0][0]).toBe("spend");
  });

  it("does NOT alert on the trivial empty-intentId caller bug", () => {
    expect(() => assertSpendApproved("")).toThrow();
    expect(ALERT_CALLS.length).toBe(0);
  });

  it("REFUSES a spend for a non-existent intent", () => {
    expect(() => assertSpendApproved("ap-nope")).toThrow(/not found/);
  });

  it("REFUSES a denied intent", () => {
    const { intentId } = stageSpendIntent(spec());
    STORE.approvals[0].status = "denied";
    expect(() => assertSpendApproved(intentId)).toThrow(/not approved/);
  });

  it("REFUSES an expired intent (TTL lapsed, fail-closed)", () => {
    const { intentId } = stageSpendIntent(spec());
    STORE.approvals[0].expiresAt = new Date(Date.now() - 1000).toISOString();
    expect(() => assertSpendApproved(intentId)).toThrow(SpendGateError);
    expect(STORE.approvals[0].status).toBe("expired");
  });

  it("REFUSES a non-spend intent (e.g. an outward post) via this gate", () => {
    STORE.approvals.unshift({ id: "ap-post", status: "approved", kind: "post.publish" });
    expect(() => assertSpendApproved("ap-post")).toThrow(/not a spend intent/);
  });

  it("PASSES only once the user has approved the matching intent", () => {
    const { intentId } = stageSpendIntent(spec());
    STORE.approvals[0].status = "approved"; // the user approves
    const intent = assertSpendApproved(intentId);
    expect(intent.id).toBe(intentId);
  });

  it("REFUSES replay: once executed, the same approval cannot spend again", () => {
    const { intentId } = stageSpendIntent(spec());
    STORE.approvals[0].status = "approved";
    assertSpendApproved(intentId); // ok
    markSpendIntentExecuted(intentId);
    expect(() => assertSpendApproved(intentId)).toThrow(/already executed/);
  });
});

describe("markSpendIntentExecuted", () => {
  it("stamps executedAt and is idempotent", () => {
    const { intentId } = stageSpendIntent(spec());
    STORE.approvals[0].status = "approved";
    const first = markSpendIntentExecuted(intentId).executedAt;
    expect(first).toBeTruthy();
    const second = markSpendIntentExecuted(intentId).executedAt;
    expect(second).toBe(first); // idempotent - no re-stamp
  });
});
