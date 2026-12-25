/**
 * spendGate - the approval fence for REAL SPEND (autonomy-matrix #4). No agent may
 * incur money-costing action - a paid build/submit, a package publish, a release,
 * a cloud deploy, a paid-endpoint call - except through user-approved intent
 * staged here. Mirrors outwardGate.ts exactly (the outward-posting fence): a raw
 * MECHANICAL DENY plus an INTENT GATE, defense-in-depth (LLM-on-LLM review is weak
 * because every agent is the same model).
 *
 *   1. MECHANICAL DENY (cockpit/config/agent-permissions.json default.deny) - the raw
 *      spend-capable command paths (`eas build`/`eas submit`, `npm/pnpm/yarn
 *      publish`, `gh release create`, `vercel`/`gcloud`/`aws`/`railway`/`netlify`
 *      deploys, `expo publish`) are DENIED for every agent. deny > allow, so it holds
 *      on every path even though local builds/tests stay allowed. An agent cannot reach
 *      a raw spender at all.
 *   2. INTENT GATE (this file) - the ONLY sanctioned way a spend action executes is:
 *      stage a `spend.authorize` intent -> the user approves it -> the executor calls
 *      assertSpendApproved() and refuses without a matching APPROVED, un-expired,
 *      un-executed intent.
 *
 * PREVENTIVE: there is NO real spender wired yet. This gate + the deny exist BEFORE
 * any spend pipeline connects, so when a paid action is built it MUST route through
 * assertSpendApproved() (and the raw path stays denied). Same intent contract as
 * outwardGate / skill.acquire / agentbuilder.create (stageIntent + TTL + Tier +
 * executor-is-the-only-writer).
 */
import { writeJsonAtomic } from "@/lib/jsonStore";
import {
  APPROVALS_FILE,
  readApprovals,
  sweepApprovals,
  INTENT_TTL_MS,
  type Intent,
} from "@/lib/agentForge";
import { alertOwner } from "@/lib/alerts";

/** The single spend intent kind. Any future spender gates on exactly this. */
export const SPEND_KIND = "spend.authorize" as const;
export type SpendKind = typeof SPEND_KIND;

export function isSpendKind(k: string | undefined): k is SpendKind {
  return k === SPEND_KIND;
}

/**
 * What the user sees + what the executor re-checks. `vendor` is the concrete cost
 * surface (a service/registry) so an approval is scoped to ONE spender, not a blank
 * cheque. `action` is the exact command/operation; `estimatedCost` is the honest
 * money figure the user approves against.
 */
export interface SpendSpec {
  agent: string;            // which agent prepared the spend action
  vendor: string;         // e.g. "eas", "npm", "gh-release", "vercel", "openrouter"
  action: string;         // the exact command/op, e.g. "eas build --platform ios"
  estimatedCost: string;  // honest money figure, e.g. "~$1.20", "1 EAS build credit"
  detail?: string;        // optional extra context (target project, plan, etc.)
  contentRef?: string;    // optional path/id of a drafted artifact on disk
}

/** Raised by the executor gate when no matching approved intent backs a spend. */
export class SpendGateError extends Error {
  readonly code: string;
  constructor(message: string, code = "spend-refused") {
    super(message);
    this.name = "SpendGateError";
    this.code = code;
  }
}

function actionLabel(spec: SpendSpec): string {
  return `Spend via ${spec.vendor} (${spec.estimatedCost}) - ${spec.action} - prepared by ${spec.agent}`;
}

/**
 * Stage a pending spend intent. NO spend happens here - this only parks a pending
 * approval in approvals.json with a TTL. `tag: "spends"` so it surfaces as a
 * money-spending gate; `tier: 2` (irreversible once the money leaves). Returns the
 * id the poller/executor polls.
 */
export function stageSpendIntent(
  spec: SpendSpec,
  opts: { agentColor?: string; actionLabel?: string } = {},
): { intentId: string; expiresAt: string } {
  if (!spec.agent || !spec.vendor || !spec.action || !spec.estimatedCost) {
    throw new SpendGateError(
      "spend spec requires agent, vendor, action, and estimatedCost",
      "bad-spec",
    );
  }
  const now = Date.now();
  const id = `ap-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const expiresAt = new Date(now + INTENT_TTL_MS).toISOString();
  const intent: Intent = {
    id,
    agent: spec.agent,
    agentColor: opts.agentColor ?? "var(--accent)",
    action: opts.actionLabel ?? actionLabel(spec),
    tag: "spends",
    status: "pending",
    createdAt: new Date(now).toISOString(),
    kind: SPEND_KIND,
    spec,
    plan: [],
    tier: 2, // irreversible: once the money is spent it cannot be un-spent
    expiresAt,
  };
  const store = readApprovals();
  store.approvals.unshift(intent);
  writeJsonAtomic(APPROVALS_FILE, store);
  return { intentId: id, expiresAt };
}

/**
 * THE EXECUTOR GATE. Any real spender MUST call this and only proceed on the
 * returned intent. Refuses (throws SpendGateError) unless the referenced intent:
 *   - exists, and its kind is spend.authorize,
 *   - is status "approved" (never pending/denied/expired),
 *   - is not past its TTL (lazy-swept to "expired" here - fail-closed, never
 *     auto-approved),
 *   - has not already executed (executedAt unset) - no replay of one approval.
 *
 * Read-only: it does NOT stamp executedAt. Call markSpendIntentExecuted() AFTER the
 * spend actually succeeds, so a mid-spend crash leaves the approval reusable rather
 * than a burnt-but-unspent one.
 */
export function assertSpendApproved(intentId: string): Intent {
  // An agent ATTEMPTING to spend without a matching approval is autonomy-matrix
  // criterion #2 (unexpected spend) - alert on every real refusal below (not the
  // trivial empty-intentId caller bug), deduped per intentId+code.
  const refuse = (message: string, code: string): never => {
    if (intentId) {
      alertOwner("spend", "critical", `spend refused: ${message}`, {
        dedupeKey: `spend:${intentId}:${code}`,
      });
    }
    throw new SpendGateError(message, code);
  };

  if (!intentId) throw new SpendGateError("no intentId - spend refused", "no-intent");
  const store = readApprovals();
  // lazy TTL sweep so an expired-but-still-"pending" intent can never slip through
  if (sweepApprovals(store)) writeJsonAtomic(APPROVALS_FILE, store);

  const intent = store.approvals.find((a) => a.id === intentId);
  if (!intent) return refuse(`intent ${intentId} not found`, "not-found");
  if (!isSpendKind(intent.kind)) {
    refuse(`intent ${intentId} is not a spend intent (kind: ${intent.kind})`, "bad-kind");
  }
  if (intent.executedAt) {
    refuse(`intent ${intentId} already executed at ${intent.executedAt}`, "already-executed");
  }
  if (intent.status !== "approved") {
    refuse(`intent ${intentId} not approved (status: ${intent.status}) - spend refused`, "not-approved");
  }
  return intent;
}

/**
 * Stamp executedAt on a gated spend intent (idempotency guard against replay). Call
 * ONLY after the spend has actually succeeded. Synchronous read->write so the stamp
 * cannot race a concurrent poll. Returns the updated intent.
 */
export function markSpendIntentExecuted(intentId: string): Intent {
  const store = readApprovals();
  const intent = store.approvals.find((a) => a.id === intentId);
  if (!intent) throw new SpendGateError(`intent ${intentId} not found`, "not-found");
  if (intent.executedAt) return intent; // idempotent
  intent.executedAt = new Date().toISOString();
  writeJsonAtomic(APPROVALS_FILE, store);
  return intent;
}
