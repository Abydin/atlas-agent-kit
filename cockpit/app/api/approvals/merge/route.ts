import { execFileSync } from "node:child_process";
import { childEnv } from "@/lib/childEnv";
import path from "node:path";
import { ATLAS_HOME } from "@/lib/paths";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";
import { readRuntime } from "@/lib/model";
import { isClaudeCapped, isProtectedBranch, CAPPED_BRANCH_PREFIX } from "@/lib/cappedBuild";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const APPROVALS_FILE = path.join(ATLAS_HOME, "data", "approvals.json");
const REPO = process.env.AGENT_CWD || ATLAS_HOME;
const GIT = process.env.GIT_BIN || "git";

interface Approval {
  id: string;
  agent: string;
  action: string;
  status: string;
  kind?: string;
  spec?: { branch?: string; base?: string; taskId?: string; testResult?: string };
  executedAt?: string;
  executeError?: string;
  [k: string]: unknown;
}
interface Store { approvals: Approval[] }

/**
 * EXECUTE a capped.merge-review intent - land a capped/<taskId> branch into its base.
 * The THIRD structural reason merge authority never leaves Claude/the user (Athena
 * action-gating design §4): even a fully-approved intent REFUSES to execute while the
 * Claude cap is ON. During an autonomous (unattended) window the cap is ON, so no capped/
 * non-Claude actor can trigger a merge; only once the cap lifts (Claude returns) or
 * The user flips it off can the branch land. Synchronous read=>write (no awaits) so the
 * executedAt idempotency guard can't race a poller. Never pushes - the user pushes.
 */
export async function POST(req: Request) {
  let body: { intentId?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const intentId = body.intentId;
  if (!intentId) return Response.json({ ok: false, error: "intentId required" }, { status: 400 });

  // ── the capped fence: refuse to land ANY capped branch while capped ───────────
  if (isClaudeCapped(readRuntime())) {
    return Response.json(
      {
        ok: false,
        error:
          "refused: merge authority for a capped/* branch is reserved for Claude (uncapped) or the user - the Claude cap is currently ON",
      },
      { status: 403 },
    );
  }

  const store = readJsonStore<Store>(APPROVALS_FILE, { approvals: [] });
  const intent = store.approvals.find((a) => a.id === intentId);
  if (!intent) return Response.json({ ok: false, error: "intent not found" }, { status: 404 });
  if (intent.kind !== "capped.merge-review") {
    return Response.json({ ok: false, error: "intent is not a capped.merge-review intent" }, { status: 400 });
  }
  if (intent.executedAt) {
    return Response.json({ ok: false, error: "intent already executed", executedAt: intent.executedAt }, { status: 409 });
  }
  if (intent.status !== "approved") {
    return Response.json({ ok: false, error: `intent not approved (status: ${intent.status})` }, { status: 409 });
  }

  const branch = intent.spec?.branch;
  const base = intent.spec?.base;
  if (!branch || !branch.startsWith(CAPPED_BRANCH_PREFIX)) {
    return Response.json({ ok: false, error: `refusing: spec.branch "${branch}" is not a capped/* branch` }, { status: 422 });
  }
  if (!base || isProtectedBranch(branch)) {
    return Response.json({ ok: false, error: "refusing: invalid base or protected source branch" }, { status: 422 });
  }

  // Land it: checkout base, merge --no-ff the capped branch. Local only - no push.
  try {
    execFileSync(GIT, ["checkout", base], { cwd: REPO, encoding: "utf8", env: childEnv() });
    execFileSync(GIT, ["merge", "--no-ff", "-m", `Land ${branch} (capped-tier, reviewed)`, branch], {
      cwd: REPO,
      encoding: "utf8",
      env: childEnv(),
    });
  } catch (err) {
    intent.executeError = `merge failed: ${(err as Error).message}`;
    writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: intent.executeError }, { status: 500 });
  }

  intent.executedAt = new Date().toISOString();
  intent.executeError = undefined;
  writeJsonAtomic(APPROVALS_FILE, store);
  return Response.json({ ok: true, merged: branch, into: base, intentId });
}
