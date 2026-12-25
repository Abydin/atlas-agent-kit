import path from "node:path";
import { existsSync } from "node:fs";
import { childEnv } from "@/lib/childEnv";
import { execFileSync } from "node:child_process";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";
import { DEFAULT_MEMORY_FOLDERS } from "@/lib/memoryRoots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/* ── shared file/store wiring - same FILE + helpers as app/api/approvals/route.ts ── */

const ATLAS_HOME = process.env.ATLAS_HOME || path.resolve(process.cwd(), "..");
const DATA_DIR = path.join(ATLAS_HOME, "data");
const FILE = path.join(DATA_DIR, "approvals.json");

// ATLAS_PYTHON wins; else the optional memory venv if present; else python3 on PATH.
const VENV_PYTHON = path.join(ATLAS_HOME, ".venv-memory", "bin", "python");
const PYTHON_BIN = process.env.ATLAS_PYTHON || (existsSync(VENV_PYTHON) ? VENV_PYTHON : "python3");
const APPLY_SCRIPT = path.join(ATLAS_HOME, "scripts", "apply_distill.py");

/** a staged memory-write proposal, shaped exactly like distill_session.py's propose_op() output */
interface DistillOp {
  op: "ADD" | "UPDATE" | "NOOP";
  name: string;
  type: string;
  description: string;
  body: string;
  target_folder: string;
  originSessionId?: string;
  matched_memory?: unknown;
  distance?: number | null;
}

type Tag = "irreversible" | "spends" | "public" | "destructive";
type Status = "pending" | "approved" | "denied" | "expired";

interface Approval {
  id: string;
  agent: string;
  agentColor: string;
  action: string;
  tag: Tag;
  status: Status;
  createdAt: string;
  resolvedAt?: string;
  kind?: string;
  spec?: unknown;
  tier?: 0 | 1 | 2;
  expiresAt?: string;
  executedAt?: string;
  executeError?: string;
}

interface Store {
  approvals: Approval[];
}

function read(): Store {
  return readJsonStore<Store>(FILE, { approvals: [] });
}

function write(store: Store) {
  writeJsonAtomic(FILE, store);
}

/** lazy TTL sweep - mirrors app/api/approvals/route.ts's sweep(): any pending
 * intent past expiresAt is fail-closed to "expired", never auto-approved. */
function sweep(store: Store): boolean {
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
}

/* ── op validation (stage-time AND execute-time re-validation) ────────────── */

const VALID_OP_KINDS = ["ADD", "UPDATE"] as const;
const VALID_TYPES = ["feedback", "project", "user", "reference"] as const;
// M2: the folder keys come from the same memory config scripts/apply_distill.py
// reads (see lib/memoryRoots.ts). A typo must 400, not silently miswrite
// to "home" (apply_distill.py's own fallback for an unrecognized key).
const VALID_TARGET_FOLDERS = Object.keys(DEFAULT_MEMORY_FOLDERS);
const MAX_BODY_LEN = 20_000;

function validateOp(raw: unknown): { ok: true; op: DistillOp } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "op must be an object" };
  const o = raw as Record<string, unknown>;

  if (typeof o.op !== "string" || !VALID_OP_KINDS.includes(o.op as (typeof VALID_OP_KINDS)[number])) {
    return { ok: false, error: `op.op must be one of ${VALID_OP_KINDS.join("|")} (NOOP is never staged)` };
  }
  if (typeof o.type !== "string" || !VALID_TYPES.includes(o.type as (typeof VALID_TYPES)[number])) {
    return { ok: false, error: `op.type must be one of ${VALID_TYPES.join("|")}` };
  }
  for (const field of ["name", "description", "body"] as const) {
    if (typeof o[field] !== "string" || (o[field] as string).trim() === "") {
      return { ok: false, error: `op.${field} must be a non-empty string` };
    }
  }
  // N2: cap body length - a runaway/malicious body must 400, not silently write.
  if ((o.body as string).length > MAX_BODY_LEN) {
    return { ok: false, error: `op.body exceeds ${MAX_BODY_LEN} chars` };
  }
  if (
    typeof o.target_folder !== "string" ||
    !VALID_TARGET_FOLDERS.includes(o.target_folder as string)
  ) {
    return { ok: false, error: `op.target_folder must be one of ${VALID_TARGET_FOLDERS.join("|")}` };
  }
  // N3: an UPDATE without a real matched_memory.path silently degrades to an
  // ADD in apply_distill.py while the approvals card said "merge" - reject
  // that mismatch at stage time instead of letting it quietly do something
  // other than what was shown to the user.
  if (o.op === "UPDATE") {
    const mm = o.matched_memory as Record<string, unknown> | null | undefined;
    if (!mm || typeof mm.path !== "string" || mm.path.trim() === "") {
      return { ok: false, error: "op.matched_memory.path is required (non-empty string) for UPDATE" };
    }
  }

  return {
    ok: true,
    op: {
      op: o.op as "ADD" | "UPDATE",
      name: o.name as string,
      type: o.type as string,
      description: o.description as string,
      body: o.body as string,
      target_folder: o.target_folder as string,
      originSessionId: typeof o.originSessionId === "string" ? o.originSessionId : undefined,
      matched_memory: o.matched_memory ?? null,
      distance: typeof o.distance === "number" ? o.distance : null,
    },
  };
}

/** proposals sit in the approvals rail until the user reviews them - give them
 * room to survive a quiet week rather than the tight 15-min forge-intent TTL. */
const DISTILL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** t-341 item 2: the compact rail (RightRail) renders ONLY this string,
 * it never renders op.spec, so a dangerous UPDATE must say what it lands on
 * right here, not just its own authored name. `op.name` is always the
 * AUTHORED name (t-341 item 4: never overwritten by the target's name); for
 * UPDATE, matched_memory.name is the file it actually appends to, the two
 * are distinct and both shown. Distance is included only when present
 * (t-341 item 3: an explicit `updates` UPDATE has no distance, it isn't
 * proximity-driven, so this must degrade gracefully, never print "null"). */
function buildActionSummary(op: DistillOp): string {
  if (op.op === "UPDATE") {
    const mm = op.matched_memory as { name?: string } | null | undefined;
    const target = mm?.name || "?";
    const distSuffix = typeof op.distance === "number" ? `, distance ${op.distance.toFixed(3)}` : "";
    return `UPDATE memory "${op.name}" (${op.type}) → ${op.target_folder} · appends to ${target}${distSuffix}`;
  }
  return `${op.op} memory "${op.name}" (${op.type}) → ${op.target_folder}`;
}

function handleStage(rawOp: unknown): Response {
  const v = validateOp(rawOp);
  if (!v.ok) return Response.json({ ok: false, error: v.error }, { status: 400 });
  const op = v.op;

  const now = Date.now();
  const id = `ap-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const expiresAt = new Date(now + DISTILL_TTL_MS).toISOString();
  const action = buildActionSummary(op);

  const approval: Approval = {
    id,
    agent: "Mnemosyne",
    agentColor: "#7048E8",
    action,
    // reversible atlas-agent-kit-tier markdown writes (a new/updated memory .md +
    // MEMORY.md pointer line) - not destructive, not a spend, not irreversible.
    tag: "public",
    status: "pending",
    createdAt: new Date(now).toISOString(),
    kind: "memory.distill",
    spec: op,
    tier: 1,
    expiresAt,
  };

  const store = read();
  store.approvals.unshift(approval);
  write(store);

  return Response.json({ ok: true, staged: true, approval }, { status: 201 });
}

/** Plain-object result of an execute attempt, shared by the POST
 * `action: "execute"` path here AND the auto-execute-on-approve path in
 * app/api/approvals/route.ts's PATCH handler (t-341 item 1), so there is
 * exactly ONE place that shells apply_distill.py and stamps executedAt. */
interface ExecuteResult {
  status: number;
  body: Record<string, unknown>;
}

/**
 * EXECUTE (core), apply a single approved memory.distill intent. Fail-closed
 * at every guard, synchronous read => write window (no awaits) so the
 * executedAt idempotency stamp can't race a poller. Mirrors
 * app/api/agents/builder/route.ts's handleExecute.
 *
 * Exported so app/api/approvals/route.ts's PATCH handler can call the SAME
 * executor directly on approve, the only way to guarantee no approve
 * surface can forget to execute, and the ONLY place executedAt gets
 * stamped, so two surfaces firing at once can never double-apply (the
 * executedAt check below is the single choke point every caller passes
 * through).
 */
export function executeDistillIntent(intentId: string | undefined): ExecuteResult {
  if (!intentId) return { status: 400, body: { ok: false, error: "intentId required" } };

  const store = read();
  const sweptChanged = sweep(store);
  const intent = store.approvals.find((a) => a.id === intentId);

  if (!intent) {
    if (sweptChanged) write(store);
    return { status: 404, body: { ok: false, error: "intent not found" } };
  }
  if (intent.kind !== "memory.distill") {
    if (sweptChanged) write(store);
    return { status: 409, body: { ok: false, error: "intent is not a memory.distill intent" } };
  }
  // idempotency: a once-executed intent never runs again. This is the ONE
  // guard that makes concurrent execute calls (e.g. two approve surfaces
  // firing PATCH around the same time) safe, whichever call's read=>write
  // window lands first stamps executedAt; every other caller re-reads the
  // store, sees it set, and refuses with 409 rather than re-applying.
  if (intent.executedAt) {
    if (sweptChanged) write(store);
    return {
      status: 409,
      body: { ok: false, error: "intent already executed", executedAt: intent.executedAt },
    };
  }
  // fail-closed: expired (incl. just-swept), denied, or still-pending never execute
  if (intent.status !== "approved") {
    if (sweptChanged) write(store);
    return { status: 409, body: { ok: false, error: `intent not approved (status: ${intent.status})` } };
  }

  const v = validateOp(intent.spec);
  if (!v.ok) {
    intent.executeError = `stored op invalid: ${v.error}`;
    write(store);
    return { status: 422, body: { ok: false, error: intent.executeError } };
  }
  const op = v.op;

  // M4: build the child env explicitly. We never SET DISTILL_MEMORY_ROOT
  // ourselves, but in production we must not even leak an inherited one -
  // that's the test seam, and a stray prod env var pointing at it would
  // silently redirect every real write into a tmpdir. Non-prod (tests, dev)
  // keeps it, so a test can still set it before calling execute to redirect
  // a REAL apply_distill.py run into a tmpdir and prove the wiring.
  const execEnv = childEnv();
  if (process.env.NODE_ENV === "production") {
    delete execEnv.DISTILL_MEMORY_ROOT;
  }

  let stdout: string;
  try {
    // CRITICAL: argv array (never a shell string) + the op reaches the script
    // ONLY via stdin - never string-interpolated into a command.
    stdout = execFileSync(PYTHON_BIN, [APPLY_SCRIPT], {
      input: JSON.stringify([op]),
      encoding: "utf-8",
      env: execEnv,
    });
  } catch (err) {
    const e = err as { message?: string; stderr?: string };
    const msg = (e.stderr && e.stderr.trim()) || e.message || String(err);
    // executedAt is deliberately NOT stamped here, a failed apply must stay
    // retryable (GET ?include=failed surfaces it), never look "approved and
    // done" while nothing actually landed on disk.
    intent.executeError = `apply failed: ${msg}`;
    write(store);
    return { status: 500, body: { ok: false, error: intent.executeError } };
  }

  intent.executedAt = new Date().toISOString();
  intent.executeError = undefined;
  write(store);

  return {
    status: 200,
    body: { ok: true, intentId, name: op.name, target_folder: op.target_folder, result: stdout.trim() },
  };
}

function handleExecute(intentId: string | undefined): Response {
  const r = executeDistillIntent(intentId);
  return Response.json(r.body, { status: r.status });
}

/* ── POST: stage | execute ───────────────────────────────────────────────── */
export async function POST(req: Request) {
  let body: { action?: string; op?: unknown; intentId?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }

  if (body.action === "stage") return handleStage(body.op);
  if (body.action === "execute") return handleExecute(body.intentId);

  return Response.json({ ok: false, error: "action must be 'stage' or 'execute'" }, { status: 400 });
}
