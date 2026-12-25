/**
 * outwardGate - the approval fence for OUTWARD posting/sending (t-1783072719821,
 * autonomy-matrix build task #1). Nothing leaves the machine - no social post, no
 * email/Slack/chat/DM - except through user-approved intent staged here.
 *
 * Two layers hold the fence, defense-in-depth (LLM-on-LLM review is weak because
 * every agent is the same model):
 *
 *   1. MECHANICAL DENY (cockpit/config/agent-permissions.json default.deny) - the raw
 *      send/post tool paths (chat/slack/gmail send tools, `mcporter call *send*`,
 *      per-platform CLI post/comment/reply verbs) are DENIED for every agent. An agent
 *      cannot reach a raw poster at all. deny > allow, so it holds on every path.
 *   2. INTENT GATE (this file) - the ONLY sanctioned way an outward action executes
 *      is: stage a `post.publish` / `message.send` intent -> the user approves it ->
 *      the executor calls assertOutwardIntentApproved() and refuses without a
 *      matching APPROVED, un-expired, un-executed intent.
 *
 * PREVENTIVE: there is NO posting mechanism wired yet. This gate + the deny exist
 * BEFORE the content pipeline connects, so when a poster is built it MUST route
 * through assertOutwardIntentApproved() (and the raw path stays denied). Mirrors the
 * skill.acquire / agentbuilder.create / capped.merge-review intent pattern exactly
 * (stageIntent + TTL + Tier + executor-is-the-only-writer).
 */
import { writeJsonAtomic } from "@/lib/jsonStore";
import {
  APPROVALS_FILE,
  readApprovals,
  sweepApprovals,
  intentTtlMs,
  type Intent,
} from "@/lib/agentForge";
import { alertOwner } from "@/lib/alerts";

/** The two outward intent kinds. Any future poster gates on exactly these. */
export const OUTWARD_KINDS = ["post.publish", "message.send"] as const;
export type OutwardKind = (typeof OUTWARD_KINDS)[number];

export function isOutwardKind(k: string | undefined): k is OutwardKind {
  return !!k && (OUTWARD_KINDS as readonly string[]).includes(k);
}

/**
 * What the user sees + what the executor re-checks. `target` is the concrete
 * destination (a channel/handle/recipient) so an approval is scoped to ONE place,
 * not a blank cheque. `content` is the exact text/ref to be sent.
 */
export interface OutwardSpec {
  agent: string;            // which agent prepared the outward action
  channel: string;        // e.g. "x", "linkedin", "chat", "slack", "email"
  target: string;         // handle / chat / recipient the post/message goes to
  content: string;        // the exact copy or a durable ref to it
  contentRef?: string;    // optional path/id of the drafted artifact on disk
  /** sha256 of the contentRef artifact, pinned at STAGE time so the executor
   * can detect drift between what the user approved and what's on disk. */
  contentSha256?: string;
}

/** Raised by the executor gate when no matching approved intent backs a send. */
export class OutwardGateError extends Error {
  readonly code: string;
  constructor(message: string, code = "outward-refused") {
    super(message);
    this.name = "OutwardGateError";
    this.code = code;
  }
}

function actionLabel(kind: OutwardKind, spec: OutwardSpec): string {
  const verb = kind === "post.publish" ? "Publish to" : "Send message via";
  return `${verb} ${spec.channel} (${spec.target}) - prepared by ${spec.agent}`;
}

/**
 * Stage a pending outward intent. NO send happens here - this only parks a
 * pending approval in approvals.json with a TTL. `tag: "public"` so it surfaces
 * as an outward-facing gate; `tier: 2` (irreversible once sent). Returns the id
 * the poller/executor polls.
 */
export function stageOutwardIntent(
  kind: OutwardKind,
  spec: OutwardSpec,
  opts: { agentColor?: string; actionLabel?: string } = {},
): { intentId: string; expiresAt: string } {
  if (!isOutwardKind(kind)) {
    throw new OutwardGateError(`unknown outward kind "${kind}"`, "bad-kind");
  }
  if (!spec.agent || !spec.channel || !spec.target || !spec.content) {
    throw new OutwardGateError(
      "outward spec requires agent, channel, target, and content",
      "bad-spec",
    );
  }
  const now = Date.now();
  const id = `ap-${now}-${Math.random().toString(36).slice(2, 8)}`;
  // per-kind PENDING window (t-223): post.publish gets 24h (overnight draft →
  // morning approval); message.send keeps the 15-min default.
  const expiresAt = new Date(now + intentTtlMs(kind)).toISOString();
  const intent: Intent = {
    id,
    agent: spec.agent,
    agentColor: opts.agentColor ?? "var(--accent)",
    action: opts.actionLabel ?? actionLabel(kind, spec),
    tag: "public",
    status: "pending",
    createdAt: new Date(now).toISOString(),
    kind,
    spec,
    plan: [],
    tier: 2, // irreversible: once it leaves the machine it cannot be unsent
    expiresAt,
  };
  const store = readApprovals();
  store.approvals.unshift(intent);
  writeJsonAtomic(APPROVALS_FILE, store);
  return { intentId: id, expiresAt };
}

/** Convenience wrappers so callers name the kind at the call site. */
export function stagePublishIntent(
  spec: OutwardSpec,
  opts?: { agentColor?: string; actionLabel?: string },
) {
  return stageOutwardIntent("post.publish", spec, opts);
}
export function stageMessageIntent(
  spec: OutwardSpec,
  opts?: { agentColor?: string; actionLabel?: string },
) {
  return stageOutwardIntent("message.send", spec, opts);
}

/**
 * THE EXECUTOR GATE. Any outward poster MUST call this and only proceed on the
 * returned intent. Refuses (throws OutwardGateError) unless the referenced intent:
 *   - exists, and its kind is an outward kind matching `expectedKind` (if given),
 *   - is status "approved" (never pending/denied/expired),
 *   - is not past its TTL (lazy-swept to "expired" here - fail-closed, never
 *     auto-approved),
 *   - has not already executed (executedAt unset) - no replay of one approval.
 *
 * Read-only: it does NOT stamp executedAt. Call markOutwardIntentExecuted() AFTER
 * the send actually succeeds, so a mid-send crash leaves the approval reusable
 * rather than a burnt-but-unsent one.
 */
export function assertOutwardIntentApproved(
  intentId: string,
  expectedKind?: OutwardKind,
): Intent {
  // An agent ATTEMPTING an outward send without a matching approval is autonomy-matrix
  // criterion #3 (legal/brand/public-account risk) - alert on every real refusal
  // below (not the trivial empty-intentId caller bug), deduped per intentId+code.
  const refuse = (message: string, code: string): never => {
    if (intentId) {
      alertOwner("legal", "warn", `outward send refused: ${message}`, {
        dedupeKey: `legal:outward:${intentId}:${code}`,
      });
    }
    throw new OutwardGateError(message, code);
  };

  if (!intentId) throw new OutwardGateError("no intentId - outward send refused", "no-intent");
  const store = readApprovals();
  // lazy TTL sweep so an expired-but-still-"pending" intent can never slip through
  if (sweepApprovals(store)) writeJsonAtomic(APPROVALS_FILE, store);

  const intent = store.approvals.find((a) => a.id === intentId);
  if (!intent) return refuse(`intent ${intentId} not found`, "not-found");
  if (!isOutwardKind(intent.kind)) {
    refuse(`intent ${intentId} is not an outward intent (kind: ${intent.kind})`, "bad-kind");
  }
  if (expectedKind && intent.kind !== expectedKind) {
    refuse(`intent ${intentId} kind ${intent.kind} != expected ${expectedKind}`, "kind-mismatch");
  }
  if (intent.executedAt) {
    refuse(`intent ${intentId} already executed at ${intent.executedAt}`, "already-executed");
  }
  if (intent.status !== "approved") {
    refuse(`intent ${intentId} not approved (status: ${intent.status}) - outward send refused`, "not-approved");
  }
  return intent;
}

/**
 * Stamp executedAt on a gated intent (idempotency guard against replay). Call ONLY
 * after the outward send has actually succeeded. Synchronous read->write so the
 * stamp cannot race a concurrent poll. Returns the updated intent.
 */
/**
 * Post-approval EXECUTE window (t-223, Athena decision 3): an approval, once
 * given, must be spent within this window. The PENDING window for post.publish
 * is deliberately long (24h - see intentTtlMs), so this short fuse is what
 * keeps a long-pending post from becoming a long-lived armed approval.
 */
export const OUTWARD_EXECUTE_WINDOW_MS = 15 * 60 * 1000;

/**
 * THE AT-MOST-ONCE CLAIM (t-223). The executor calls this immediately before
 * adapter.publish(): synchronous read → refuse unless approved/fresh/unclaimed
 * → stamp executedAt → write → return the intent to the SINGLE winner. On
 * Node's single-threaded event loop the read→stamp→write sequence has no await
 * point, so two interleaved execute requests cannot both win.
 *
 * Decision baked in (Athena + Atlas): AT-MOST-ONCE. The approval is burnt
 * BEFORE the send - a failed send costs a re-stage + re-approval, because the
 * alternative (stamp after send) makes a double PUBLIC post possible on a
 * mid-send crash. Existing gate functions are untouched; this is additive.
 */
export function claimOutwardIntentForExecution(intentId: string): Intent {
  const refuse = (message: string, code: string): never => {
    if (intentId) {
      alertOwner("legal", "warn", `outward execute claim refused: ${message}`, {
        dedupeKey: `legal:outward-claim:${intentId}:${code}`,
      });
    }
    throw new OutwardGateError(message, code);
  };

  if (!intentId) throw new OutwardGateError("no intentId - claim refused", "no-intent");
  const store = readApprovals();
  if (sweepApprovals(store)) writeJsonAtomic(APPROVALS_FILE, store);

  const intent = store.approvals.find((a) => a.id === intentId);
  if (!intent) return refuse(`intent ${intentId} not found`, "not-found");
  if (!isOutwardKind(intent.kind)) {
    refuse(`intent ${intentId} is not an outward intent (kind: ${intent.kind})`, "bad-kind");
  }
  if (intent.executedAt) {
    refuse(`intent ${intentId} already executed at ${intent.executedAt} - no double post`, "already-executed");
  }
  if (intent.status !== "approved") {
    refuse(`intent ${intentId} not approved (status: ${intent.status}) - claim refused`, "not-approved");
  }
  // short post-approval fuse: fail CLOSED - an approval whose timestamp is
  // missing or unparseable has NO verifiable execute window, so it never claims
  if (!intent.resolvedAt) {
    refuse(`intent ${intentId} approved but has no resolvedAt - execute window unverifiable`, "no-resolved-at");
  }
  const resolvedMs = Date.parse(intent.resolvedAt ?? ""); // "" parses to NaN - still closed
  if (!Number.isFinite(resolvedMs)) {
    refuse(
      `intent ${intentId} has malformed resolvedAt "${intent.resolvedAt}" - execute window unverifiable`,
      "bad-resolved-at",
    );
  }
  // a valid-but-stale approval is burnt (expired), fail-closed
  if (Date.now() - resolvedMs > OUTWARD_EXECUTE_WINDOW_MS) {
    intent.status = "expired";
    writeJsonAtomic(APPROVALS_FILE, store);
    refuse(
      `intent ${intentId} approval is stale (approved ${intent.resolvedAt}, execute window ${OUTWARD_EXECUTE_WINDOW_MS / 60000}min)`,
      "execute-window-expired",
    );
  }

  intent.executedAt = new Date().toISOString();
  writeJsonAtomic(APPROVALS_FILE, store);
  return intent;
}

export function markOutwardIntentExecuted(intentId: string): Intent {
  const store = readApprovals();
  const intent = store.approvals.find((a) => a.id === intentId);
  if (!intent) throw new OutwardGateError(`intent ${intentId} not found`, "not-found");
  if (intent.executedAt) return intent; // idempotent
  intent.executedAt = new Date().toISOString();
  writeJsonAtomic(APPROVALS_FILE, store);
  return intent;
}
