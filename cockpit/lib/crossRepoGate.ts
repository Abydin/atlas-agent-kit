/**
 * crossRepoGate - the approval fence for CROSS-REPO / EMPLOYER-CLIENT writes
 * (autonomy-matrix #5). No agent may Edit/Write employer or client code (Client A,
 * Client B, and similar) or push writes onto remote-host
 * except through user-approved, path-scoped intent staged here. An agent editing
 * the user's employer/client repos autonomously is a serious breach.
 *
 * DENY-BY-DEFAULT with an AUTHORIZED-OVERRIDE (not a permanent hard NEVER - the user
 * legitimately works those repos and may dispatch an agent to help). Mirrors
 * outwardGate.ts exactly: a raw MECHANICAL DENY plus an INTENT GATE, defense-in-depth
 * (LLM-on-LLM review is weak because every agent is the same model):
 *
 *   1. MECHANICAL DENY (cockpit/config/agent-permissions.json default.deny) - Edit/Write
 *      to the employer/client path globs (`**\/client-b/**`, `**\/client-a/**`) and ssh/rsync writes to
 *      remote-host are DENIED for every agent. deny > allow, so it holds even though
 *      Edit(./**)/Write(./**) is allowed for the sanctioned atlas-agent-kit workspace. An agent
 *      cannot autonomously/capped touch employer code at all.
 *   2. INTENT GATE (this file) - the ONLY sanctioned way a cross-repo write executes
 *      is: stage a `crossrepo.write` intent SCOPED TO ONE repo/path -> the user
 *      approves it -> the sanctioned write path calls assertCrossRepoApproved(path)
 *      and refuses unless a matching APPROVED, un-expired, un-executed intent whose
 *      approved root COVERS that path backs the write. The approval unlocks exactly
 *      one repo for one authorized task, then expires.
 *
 * PREVENTIVE: no agent write path is wired to call this yet. This gate + the deny exist
 * BEFORE any sanctioned cross-repo helper connects, so when one is built it MUST route
 * through assertCrossRepoApproved() (and the raw path stays denied). Same intent
 * contract as outwardGate / spendGate (stageIntent + TTL + Tier + executor-is-the-
 * only-writer).
 */
import path from "node:path";
import { writeJsonAtomic } from "@/lib/jsonStore";
import { alertOwner } from "@/lib/alerts";
import {
  APPROVALS_FILE,
  readApprovals,
  sweepApprovals,
  INTENT_TTL_MS,
  type Intent,
} from "@/lib/agentForge";

/** The single cross-repo intent kind. Any sanctioned cross-repo writer gates on this. */
export const CROSSREPO_KIND = "crossrepo.write" as const;
export type CrossRepoKind = typeof CROSSREPO_KIND;

export function isCrossRepoKind(k: string | undefined): k is CrossRepoKind {
  return k === CROSSREPO_KIND;
}

/**
 * What the user sees + what the executor re-checks. `targetPath` is the concrete repo
 * root the approval unlocks (an ABSOLUTE directory) so the grant is scoped to ONE
 * place, never a blank cheque - only writes at-or-below this root pass. `repo` is a
 * human label; `reason` is the authorized task.
 */
export interface CrossRepoSpec {
  agent: string;         // which agent is authorized to write
  repo: string;        // human label, e.g. "client-a", "client-b"
  targetPath: string;  // ABSOLUTE repo root the approval unlocks (prefix-scoped)
  reason: string;      // the authorized task this write serves
}

/** Raised by the executor gate when no matching approved intent backs a write. */
export class CrossRepoGateError extends Error {
  readonly code: string;
  constructor(message: string, code = "crossrepo-refused") {
    super(message);
    this.name = "CrossRepoGateError";
    this.code = code;
  }
}

function actionLabel(spec: CrossRepoSpec): string {
  return `Write to ${spec.repo} (${spec.targetPath}) - ${spec.reason} - by ${spec.agent}`;
}

/** Normalise to an absolute, `..`-collapsed path with no trailing separator. */
function normalizeAbs(p: string): string {
  const resolved = path.resolve(p);
  return resolved.length > 1 && resolved.endsWith(path.sep)
    ? resolved.slice(0, -1)
    : resolved;
}

/**
 * True iff `child` is the approved root itself or a descendant of it. Both are
 * normalised+resolved first so `..` traversal cannot smuggle a write outside the
 * granted root (e.g. an approval for /a/b never covers /a/b-evil or /a/b/../c).
 */
function pathCoveredBy(root: string, child: string): boolean {
  const r = normalizeAbs(root);
  const c = normalizeAbs(child);
  return c === r || c.startsWith(r + path.sep);
}

/**
 * Stage a pending cross-repo write intent. NO write happens here - this only parks a
 * pending approval in approvals.json with a TTL. `tag: "destructive"` (breach-class
 * surface); `tier: 2` (highest scrutiny - touching employer code is a serious step).
 * `targetPath` is normalised to an absolute root so the executor's coverage check is
 * unambiguous. Returns the id the poller/executor polls.
 */
export function stageCrossRepoIntent(
  spec: CrossRepoSpec,
  opts: { agentColor?: string; actionLabel?: string } = {},
): { intentId: string; expiresAt: string } {
  if (!spec.agent || !spec.repo || !spec.targetPath || !spec.reason) {
    throw new CrossRepoGateError(
      "cross-repo spec requires agent, repo, targetPath, and reason",
      "bad-spec",
    );
  }
  if (!path.isAbsolute(spec.targetPath)) {
    throw new CrossRepoGateError("targetPath must be an absolute path", "bad-spec");
  }
  const now = Date.now();
  const id = `ap-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const expiresAt = new Date(now + INTENT_TTL_MS).toISOString();
  const normalizedSpec: CrossRepoSpec = { ...spec, targetPath: normalizeAbs(spec.targetPath) };
  const intent: Intent = {
    id,
    agent: spec.agent,
    agentColor: opts.agentColor ?? "var(--accent)",
    action: opts.actionLabel ?? actionLabel(normalizedSpec),
    tag: "destructive",
    status: "pending",
    createdAt: new Date(now).toISOString(),
    kind: CROSSREPO_KIND,
    spec: normalizedSpec,
    plan: [],
    tier: 2, // employer/client code - highest scrutiny
    expiresAt,
  };
  const store = readApprovals();
  store.approvals.unshift(intent);
  writeJsonAtomic(APPROVALS_FILE, store);
  return { intentId: id, expiresAt };
}

/**
 * THE EXECUTOR GATE. Any sanctioned cross-repo write path MUST call this with the
 * concrete file/dir it is about to write, and only proceed on the returned intent.
 * Refuses (throws CrossRepoGateError) unless SOME intent:
 *   - is a crossrepo.write, status "approved" (never pending/denied/expired),
 *   - is not past its TTL (lazy-swept to "expired" here - fail-closed),
 *   - has not already executed (executedAt unset) - no replay of one approval,
 *   - has an approved root (spec.targetPath) that COVERS `writePath` (scope check -
 *     an approval for one repo never authorises a write to another).
 *
 * Read-only: it does NOT stamp executedAt. Call markCrossRepoIntentExecuted() AFTER
 * the write completes, so a mid-write crash leaves the approval reusable rather than
 * a burnt-but-unwritten one.
 */
export function assertCrossRepoApproved(writePath: string): Intent {
  // An agent ATTEMPTING to write employer/client code without a matching approval is
  // autonomy-matrix criterion #5 (fence breach / degraded integrity) - alert on
  // every real refusal below (not the trivial empty-writePath caller bug),
  // deduped per writePath+code.
  const refuse = (message: string, code: string): never => {
    if (writePath) {
      alertOwner("fence-breach", "critical", `cross-repo write refused: ${message}`, {
        dedupeKey: `fence-breach:${writePath}:${code}`,
      });
    }
    throw new CrossRepoGateError(message, code);
  };

  if (!writePath) throw new CrossRepoGateError("no writePath - cross-repo write refused", "no-path");
  const store = readApprovals();
  // lazy TTL sweep so an expired-but-still-"pending" intent can never slip through
  if (sweepApprovals(store)) writeJsonAtomic(APPROVALS_FILE, store);

  const candidates = store.approvals.filter(
    (a) => isCrossRepoKind(a.kind) && a.status === "approved" && !a.executedAt,
  );
  if (candidates.length === 0) {
    refuse(`no approved cross-repo intent authorises a write to ${writePath} - refused`, "not-approved");
  }
  const match = candidates.find((a) => {
    const spec = a.spec as CrossRepoSpec | undefined;
    return !!spec?.targetPath && pathCoveredBy(spec.targetPath, writePath);
  });
  if (!match) {
    refuse(`${writePath} is outside every approved cross-repo root - refused`, "out-of-scope");
  }
  return match!;
}

/**
 * Stamp executedAt on a gated cross-repo intent (idempotency guard against replay).
 * Call ONLY after the write completes. Synchronous read->write so the stamp cannot
 * race a concurrent poll. Returns the updated intent.
 */
export function markCrossRepoIntentExecuted(intentId: string): Intent {
  const store = readApprovals();
  const intent = store.approvals.find((a) => a.id === intentId);
  if (!intent) throw new CrossRepoGateError(`intent ${intentId} not found`, "not-found");
  if (intent.executedAt) return intent; // idempotent
  intent.executedAt = new Date().toISOString();
  writeJsonAtomic(APPROVALS_FILE, store);
  return intent;
}
