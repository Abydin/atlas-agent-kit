import { timingSafeEqual } from "node:crypto";
import { getApproverState } from "@/lib/childEnv";
import path from "node:path";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";
import { executeDistillIntent } from "@/app/api/memory/distill/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ATLAS_HOME = process.env.ATLAS_HOME || path.resolve(process.cwd(), "..");
const DATA_DIR = path.join(ATLAS_HOME, "data");
const FILE = path.join(DATA_DIR, "approvals.json");

type Tag = "irreversible" | "spends" | "public" | "destructive";
type Status = "pending" | "approved" | "denied" | "expired";

/** display-only snapshot of a planned file op, shown to the approver */
interface PlanItem {
  label: string;
  path: string;
  action: "create" | "modify";
  zone: string;
}

interface Approval {
  id: string;
  agent: string;
  agentColor: string;
  action: string;
  tag: Tag;
  status: Status;
  createdAt: string;
  resolvedAt?: string;

  // --- intent fields, all optional. Absence => legacy Tier 0 record-only. ---
  kind?: string;            // executor key, e.g. "agentbuilder.create"
  spec?: unknown;           // input the executor re-plans from at execute time
  plan?: PlanItem[];        // display-only snapshot of the diff
  rationale?: string;       // why (overlap verdict / archetype / tool choices) - forge intents only
  tier?: 0 | 1 | 2;         // resolved risk tier
  expiresAt?: string;       // TTL; past this while still pending => expired
  executedAt?: string;      // idempotency stamp; set once execute succeeds
  executeError?: string;    // last execute failure, surfaced to the approver
}

interface Store { approvals: Approval[] }

function read(): Store {
  return readJsonStore<Store>(FILE, { approvals: [] });
}

/** atomic write: temp file + rename, so a crash mid-write can't corrupt the store */
function write(store: Store) {
  writeJsonAtomic(FILE, store);
}

/**
 * Lazy TTL sweep: any *pending* intent past its expiresAt is fail-closed to
 * "expired" (never auto-approved). Mutates store in place; returns whether
 * anything changed so the caller can persist. No background job - $0.
 */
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

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  try {
    const store = read();
    if (sweep(store)) write(store);

    // single-record lookup: the requester polls its own intent by id, regardless
    // of status, so it can see pending => approved/denied/expired transitions.
    if (id) {
      const found = store.approvals.find((a) => a.id === id);
      if (!found) return Response.json({ error: "not found" }, { status: 404 });
      return Response.json({ approval: found });
    }

    // list shape is unchanged (pending only) - navBadges/RightRail/ApprovalsView
    // depend on it. New optional fields ride along on each object.
    const pending = store.approvals.filter((a) => a.status === "pending");

    // S1 [surface]: ?include=failed additionally returns approved-but-failed
    // executes (executeError set, executedAt NOT set) - an approve that was
    // optimistically removed from the pending list but whose execute failed
    // must stay visible + retryable, not vanish silently.
    const include = new URL(req.url).searchParams.get("include");
    if (include === "failed") {
      const failed = store.approvals.filter(
        (a) => a.status === "approved" && a.executeError && !a.executedAt,
      );
      return Response.json({ approvals: pending, failed, total: store.approvals.length });
    }

    // t-321: ?include=all was called (expecting every record regardless of
    // status) but silently fell through to the default branch below, which
    // returns ONLY pending in `approvals` - an empty array once a batch of
    // pending intents resolves, even though `total` still counts everything.
    // A caller reading `approvals.length` (not `total`) off that response
    // would misread a fully-resolved batch as "the store is empty" - this
    // is the most likely explanation for the "0 total" observation raised
    // against this route (store.approvals.length was NOT actually 0 in any
    // on-disk snapshot checked; see t-321 investigation). Give `all` its own
    // real semantics instead of silently aliasing to the pending-only default.
    if (include === "all") {
      return Response.json({ approvals: store.approvals, total: store.approvals.length });
    }

    return Response.json({ approvals: pending, total: store.approvals.length });
  } catch (err) {
    console.error("[api/approvals] GET failed:", err);
    return Response.json({ error: "approvals store is corrupted" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  let body: Partial<Approval>;
  try { body = await req.json(); }
  catch { return Response.json({ error: "invalid JSON" }, { status: 400 }); }

  if (!body.agent || !body.action) {
    return Response.json({ error: "agent and action required" }, { status: 400 });
  }

  try {
    const store = read();
    const entry: Approval = {
      id: `ap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      agent: body.agent,
      agentColor: body.agentColor ?? "var(--accent)",
      action: body.action,
      tag: body.tag ?? "public",
      status: "pending",
      createdAt: new Date().toISOString(),
      // additive intent fields pass through when present (else legacy Tier 0)
      ...(body.kind ? { kind: body.kind } : {}),
      ...(body.spec !== undefined ? { spec: body.spec } : {}),
      ...(body.plan ? { plan: body.plan } : {}),
      ...(body.rationale ? { rationale: body.rationale } : {}),
      ...(body.tier !== undefined ? { tier: body.tier } : {}),
      ...(body.expiresAt ? { expiresAt: body.expiresAt } : {}),
    };
    store.approvals.unshift(entry);
    write(store);
    return Response.json(entry, { status: 201 });
  } catch (err) {
    console.error("[api/approvals] POST failed:", err);
    return Response.json({ error: "approvals store is corrupted" }, { status: 500 });
  }
}

/**
 * Optional human-only approver check. Off unless COCKPIT_APPROVER_TOKEN is set.
 * When set, PATCH must carry the same value in the x-approver-token header.
 * The token comes from COCKPIT_APPROVER_TOKEN_FILE (a 0600 file, preferred) or
 * COCKPIT_APPROVER_TOKEN; the server removes it from its own environment at
 * startup and from every child environment. Same-user file reads are not blocked; the bundled browser UI does not
 * send it yet, so with this on, approve through curl or add the header yourself.
 */
function approverAllowed(req: Request): boolean {
  const state = getApproverState();
  if (!state.enabled) return true;
  // Configured but no usable token (empty, unreadable, file too open): deny everything.
  if (!state.token) return false;
  const expected = state.token;
  const got = req.headers.get("x-approver-token") ?? "";
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function PATCH(req: Request) {
  if (!approverAllowed(req)) {
    return Response.json({ error: "approver token required" }, { status: 403 });
  }
  let body: { id: string; status: "approved" | "denied" };
  try { body = await req.json(); }
  catch { return Response.json({ error: "invalid JSON" }, { status: 400 }); }

  if (!body.id || !body.status) {
    return Response.json({ error: "id and status required" }, { status: 400 });
  }

  try {
    const store = read();
    if (sweep(store)) {
      // an expired intent can no longer be resolved
      const swept = store.approvals.find((a) => a.id === body.id);
      if (swept && swept.status === "expired") {
        write(store);
        return Response.json({ error: "intent expired" }, { status: 409 });
      }
    }
    const idx = store.approvals.findIndex((a) => a.id === body.id);
    if (idx === -1) return Response.json({ error: "not found" }, { status: 404 });

    // M3 [gate]: denied/expired/executed are terminal. Without this, a
    // denied -> approved transition could resurrect an intent an executor
    // would then treat as freshly approved (e.g. re-running a memory write
    // The user explicitly rejected). Only pending -> approved|denied is legal.
    const current = store.approvals[idx];
    if (current.status === "denied" || current.status === "expired" || current.executedAt) {
      return Response.json(
        { error: `intent is terminal (status: ${current.status}${current.executedAt ? ", executed" : ""})` },
        { status: 409 },
      );
    }

    const kind = current.kind;
    store.approvals[idx] = {
      ...store.approvals[idx],
      status: body.status,
      resolvedAt: new Date().toISOString(),
    };
    write(store);

    // t-341 item 1: auto-execute lives HERE, in the one shared PATCH handler
    // every approve surface calls (RightRail, ApprovalsView, any future
    // one), never duplicated per-surface. RightRail used to PATCH status
    // only and never execute, so approving from it silently never applied
    // the memory to canon. Moving execute behind the shared endpoint means
    // no approve surface can forget it again.
    //
    // Double-execution: executeDistillIntent's OWN read=>write window is the
    // single choke point (see its executedAt check), even if two requests
    // land here concurrently for the same intent, whichever's read=>write
    // completes first stamps executedAt and every other caller 409s instead
    // of re-applying. This call site adds no separate guard because none is
    // needed; the guard already lives where the write happens.
    //
    // Execute failure: NOT re-thrown as a PATCH failure, the approval
    // itself succeeded (it's recorded, visible, real). The apply failure is
    // surfaced via executeError riding along on the returned record (GET
    // ?include=failed also picks it up so it's never silently lost), same
    // contract ApprovalsView's own manual-execute path already established.
    if (body.status === "approved" && kind === "memory.distill") {
      executeDistillIntent(body.id);
      const fresh = read();
      const updated = fresh.approvals.find((a) => a.id === body.id);
      return Response.json(updated ?? store.approvals[idx]);
    }

    return Response.json(store.approvals[idx]);
  } catch (err) {
    console.error("[api/approvals] PATCH failed:", err);
    return Response.json({ error: "approvals store is corrupted" }, { status: 500 });
  }
}
