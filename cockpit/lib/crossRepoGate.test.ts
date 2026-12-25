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
  spec?: unknown;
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
  stageCrossRepoIntent,
  assertCrossRepoApproved,
  markCrossRepoIntentExecuted,
  isCrossRepoKind,
  CrossRepoGateError,
  CROSSREPO_KIND,
  type CrossRepoSpec,
} from "@/lib/crossRepoGate";

const PROTECTED_ROOT = "/home/dev/work/client-a";
const PROTECTED_FILE = `${PROTECTED_ROOT}/src/index.ts`;

const spec = (over: Partial<CrossRepoSpec> = {}): CrossRepoSpec => ({
  agent: "hephaestus",
  repo: "client-a",
  targetPath: PROTECTED_ROOT,
  reason: "authorized: fix build script on the user's request",
  ...over,
});

beforeEach(() => {
  STORE = { approvals: [] };
  ALERT_CALLS.length = 0;
});

describe("cross-repo kind", () => {
  it("recognizes only crossrepo.write", () => {
    expect(CROSSREPO_KIND).toBe("crossrepo.write");
    expect(isCrossRepoKind("crossrepo.write")).toBe(true);
    expect(isCrossRepoKind("spend.authorize")).toBe(false);
    expect(isCrossRepoKind(undefined)).toBe(false);
  });
});

describe("staging cross-repo intents", () => {
  it("stages a pending intent (tag destructive, tier 2, TTL, normalised root)", () => {
    const { intentId, expiresAt } = stageCrossRepoIntent(spec({ targetPath: `${PROTECTED_ROOT}/` }));
    const rec = STORE.approvals.find((a) => a.id === intentId)!;
    expect(rec.kind).toBe("crossrepo.write");
    expect(rec.status).toBe("pending");
    expect(rec.tag).toBe("destructive");
    expect(rec.tier).toBe(2);
    expect((rec.spec as CrossRepoSpec).targetPath).toBe(PROTECTED_ROOT); // trailing sep stripped
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());
  });

  it("refuses an incomplete spec", () => {
    expect(() => stageCrossRepoIntent(spec({ reason: "" }))).toThrow(CrossRepoGateError);
    expect(() => stageCrossRepoIntent(spec({ repo: "" }))).toThrow(/agent, repo, targetPath/);
  });

  it("refuses a non-absolute targetPath", () => {
    expect(() => stageCrossRepoIntent(spec({ targetPath: "client-a/src" }))).toThrow(/absolute/);
  });
});

describe("assertCrossRepoApproved - the executor gate", () => {
  it("DENIES an employer-path write with NO approved intent", () => {
    expect(() => assertCrossRepoApproved(PROTECTED_FILE)).toThrow(CrossRepoGateError);
    try {
      assertCrossRepoApproved(PROTECTED_FILE);
    } catch (e) {
      expect((e as CrossRepoGateError).code).toBe("not-approved");
    }
  });

  it("DENIES when the intent is only pending (not yet approved)", () => {
    stageCrossRepoIntent(spec());
    expect(() => assertCrossRepoApproved(PROTECTED_FILE)).toThrow(/no approved cross-repo intent/);
  });

  it("fires alertOwner (criterion=fence-breach) on a real refusal (autonomy-matrix #5)", () => {
    expect(() => assertCrossRepoApproved(PROTECTED_FILE)).toThrow();
    expect(ALERT_CALLS.length).toBe(1);
    expect(ALERT_CALLS[0][0]).toBe("fence-breach");
  });

  it("does NOT alert on the trivial empty-writePath caller bug", () => {
    expect(() => assertCrossRepoApproved("")).toThrow();
    expect(ALERT_CALLS.length).toBe(0);
  });

  it("ALLOWS the write once the user approves an intent whose root covers the path", () => {
    const { intentId } = stageCrossRepoIntent(spec());
    STORE.approvals[0].status = "approved"; // the user approves
    const intent = assertCrossRepoApproved(PROTECTED_FILE);
    expect(intent.id).toBe(intentId);
  });

  it("DENIES a path OUTSIDE the approved root (scope check - one repo only)", () => {
    stageCrossRepoIntent(spec());
    STORE.approvals[0].status = "approved";
    // approved for client-a, but the write targets client-b - must not pass
    expect(() =>
      assertCrossRepoApproved("/home/dev/work/client-b/x.ts"),
    ).toThrow(/outside every approved cross-repo root/);
  });

  it("DENIES a `..` traversal that escapes the approved root", () => {
    stageCrossRepoIntent(spec());
    STORE.approvals[0].status = "approved";
    expect(() => assertCrossRepoApproved(`${PROTECTED_ROOT}/../client-b/x.ts`)).toThrow(
      /outside every approved cross-repo root/,
    );
  });

  it("DENIES a sibling whose name merely prefixes the approved root", () => {
    stageCrossRepoIntent(spec());
    STORE.approvals[0].status = "approved";
    // "/…/client-a-evil" must NOT be covered by an approval for "/…/client-a"
    expect(() => assertCrossRepoApproved(`${PROTECTED_ROOT}-evil/x.ts`)).toThrow(
      /outside every approved cross-repo root/,
    );
  });

  it("DENIES again AFTER the approval has executed (no replay)", () => {
    const { intentId } = stageCrossRepoIntent(spec());
    STORE.approvals[0].status = "approved";
    assertCrossRepoApproved(PROTECTED_FILE); // ok
    markCrossRepoIntentExecuted(intentId);
    // executed intents are filtered out - the write is refused again
    expect(() => assertCrossRepoApproved(PROTECTED_FILE)).toThrow(/no approved cross-repo intent/);
  });

  it("DENIES again AFTER the approval expires (TTL lapsed, fail-closed)", () => {
    stageCrossRepoIntent(spec());
    STORE.approvals[0].status = "approved";
    STORE.approvals[0].expiresAt = new Date(Date.now() - 1000).toISOString();
    // NOTE: the lazy sweep only expires PENDING intents; an approved-but-stale intent
    // is caught here because staging set it pending first. Re-stage to exercise sweep:
    STORE = { approvals: [] };
    stageCrossRepoIntent(spec());
    STORE.approvals[0].expiresAt = new Date(Date.now() - 1000).toISOString();
    // still pending + past TTL -> sweep flips to expired -> not approved -> denied
    expect(() => assertCrossRepoApproved(PROTECTED_FILE)).toThrow(/no approved cross-repo intent/);
    expect(STORE.approvals[0].status).toBe("expired");
  });

  it("refuses with no writePath", () => {
    expect(() => assertCrossRepoApproved("")).toThrow(/no writePath/);
  });
});

describe("markCrossRepoIntentExecuted", () => {
  it("stamps executedAt and is idempotent", () => {
    const { intentId } = stageCrossRepoIntent(spec());
    STORE.approvals[0].status = "approved";
    const first = markCrossRepoIntentExecuted(intentId).executedAt;
    expect(first).toBeTruthy();
    const second = markCrossRepoIntentExecuted(intentId).executedAt;
    expect(second).toBe(first);
  });
});
