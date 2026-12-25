"use client";

import { useState, useEffect, useCallback } from "react";

/* ---- types ---------------------------------------------------------------- */

type Tag = "irreversible" | "spends" | "public" | "destructive" | "queued-write";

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
  status: "pending" | "approved" | "denied" | "expired";
  createdAt: string;
  kind?: string;
  tier?: 0 | 1 | 2;
  plan?: PlanItem[];
  /** S1: set when an approved intent's execute failed (executedAt never stamped) */
  executeError?: string;
  /** t-254: fallback.write-intent payload written by bin/queue-intent, OR
   * t-073 Step B: a memory.distill op (distill_session.py's propose_op() shape) */
  spec?: {
    summary?: string;
    proposed_action?: string;
    target_path?: string;
    body?: string;
    cycle_id?: string;
    taskId?: string;
    // memory.distill fields
    op?: "ADD" | "UPDATE" | "NOOP";
    name?: string;
    type?: string;
    description?: string;
    target_folder?: string;
    matched_memory?: { name?: string; description?: string; project?: string; type?: string; path?: string } | null;
    distance?: number | null;
  };
}

/* tier label - what blocks + whether it's reversible */
const TIER_META: Record<number, { label: string; color: string }> = {
  0: { label: "Tier 0 · record-only", color: "var(--muted)" },
  1: { label: "Tier 1 · reversible", color: "#4ade80" },
  2: { label: "Tier 2 · irreversible", color: "#f87171" },
};

/* ---- helpers -------------------------------------------------------------- */

const AGENT_COLORS: Record<string, string> = {
  atlas:      "#22d3ee",
  zeus:       "#f59e0b",
  hephaestus: "#fb923c",
  athena:     "#818cf8",
  hermes:     "#fbbf24",
  aphrodite:  "#f472b6",
  apollo:     "#38bdf8",
  hestia:     "#4ade80",
  mnemosyne:  "#a78bfa",
  phobos:     "#f87171",
  ares:       "#ef4444",
  pheme:      "#e879f9",
  asclepius:  "#34d399",
  calliope:   "#c084fc",
  auxesis:    "#6ee7b7",
  plutus:     "#facc15",
};

function colorOf(name?: string): string {
  return AGENT_COLORS[(name ?? "").toLowerCase()] ?? "var(--accent)";
}

function initial(name?: string): string {
  return (name?.[0] ?? "?").toUpperCase();
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// t-321 bug 3: this already ran, but jumped straight from "Xh ago" to a bare
// locale date at the 24h mark - an approval sitting pending for ~2 days (the
// reported symptom) rendered as e.g. "7/12/2026" with no sense of HOW old
// that is at a glance. Add a day-granularity tier ("2d ago") up to a week,
// matching the 7-day expiresAt window these intents already carry.
function relativeTime(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (diff < 60)  return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

/* ---- tag severity --------------------------------------------------------- */

const TAG_META: Record<Tag, { label: string; color: string; bg: string }> = {
  irreversible: { label: "irreversible", color: "#f87171", bg: "#ef444420" },
  destructive:  { label: "destructive",  color: "#f87171", bg: "#ef444420" },
  spends:       { label: "spends",       color: "#fbbf24", bg: "#f59e0b20" },
  public:       { label: "public",       color: "#38bdf8", bg: "#0ea5e920" },
  "queued-write": { label: "queued write", color: "#22d3ee", bg: "#22d3ee20" },
};

/* ---- polling hook --------------------------------------------------------- */

interface ExecError {
  id: string;
  message: string;
}

/** S1: which route owns `execute` for a given intent kind - a failed-apply
 * retry card has to hit the SAME executor the auto-execute-on-approve path
 * used, not a hardcoded one. */
const EXECUTE_ENDPOINT: Record<string, string> = {
  "memory.distill": "/api/memory/distill",
  "agentbuilder.create": "/api/agents/builder",
};

function useApprovals(intervalMs: number) {
  const [list, setList] = useState<Approval[]>([]);
  const [failed, setFailed] = useState<Approval[]>([]);
  const [loading, setLoading] = useState(true);
  const [execErrors, setExecErrors] = useState<ExecError[]>([]);

  const load = useCallback(async () => {
    try {
      // S1: ?include=failed also returns approved-but-executeError intents
      // (executedAt never stamped) so a failed apply stays visible + retryable
      // instead of vanishing once its optimistic-remove has happened.
      const r = await fetch("/api/approvals?include=failed");
      if (r.ok) {
        const d = await r.json();
        setList(d.approvals ?? []);
        setFailed(d.failed ?? []);
      }
    } catch {
      // offline - keep stale list
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, intervalMs);
    return () => clearInterval(id);
  }, [load, intervalMs]);

  const resolve = useCallback(
    async (id: string, status: "approved" | "denied") => {
      // optimistic remove
      setList((prev) => prev.filter((a) => a.id !== id));
      // t-341 item 1: auto-execute for memory.distill now lives behind the
      // shared PATCH handler (app/api/approvals/route.ts), every approve
      // surface inherits it from one place, so this view no longer fires a
      // second, duplicate execute POST. Callers may still pass a third
      // `kind` arg (ApprovalRow does) -- harmless, this function just
      // doesn't need it anymore.
      try {
        const r = await fetch("/api/approvals", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, status }),
        });
        if (r.ok) {
          const updated = (await r.json()) as { executeError?: string };
          if (updated.executeError) {
            setExecErrors((prev) => [...prev, { id, message: updated.executeError! }]);
          }
        }
      } catch {
        // silent, optimistic state stands; next poll will reconcile
      }
    },
    [],
  );

  const dismissExecError = useCallback((id: string) => {
    setExecErrors((prev) => prev.filter((e) => e.id !== id));
  }, []);


  /** S1: retry a failed apply - re-POSTs execute to the SAME kind's executor.
   * Returns whether it succeeded, so the row can reset its own "retrying"
   * state only on failure (success unmounts the row via the filtered list). */
  const retryExecute = useCallback(async (id: string, kind: string | undefined): Promise<boolean> => {
    const endpoint = EXECUTE_ENDPOINT[kind ?? ""];
    if (!endpoint) return false;
    try {
      const r = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "execute", intentId: id }),
      });
      if (r.ok) {
        // succeeded - drop it from the local failed list; next poll reconciles fully
        setFailed((prev) => prev.filter((a) => a.id !== id));
        return true;
      }
      const d = await r.json().catch(() => ({}) as { error?: string });
      setExecErrors((prev) => [...prev, { id, message: d.error || `retry failed (HTTP ${r.status})` }]);
      return false;
    } catch {
      setExecErrors((prev) => [...prev, { id, message: "retry request failed (network)" }]);
      return false;
    }
  }, []);

  return { list, failed, loading, resolve, execErrors, dismissExecError, retryExecute };
}

/* ---- existing-body panel (t-341 item 6) ------------------------------------ */

/** Fetches the TARGET memory's current on-disk body for a pending UPDATE, so
 * the approver sees what's already there, not just the incoming diff.
 * apply_update APPENDS rather than replaces, so this is rendered as
 * "existing content, unchanged" + "this will be appended" -- never a
 * red/green replace-diff, which would misrepresent what approve actually does. */
function ExistingBodyPanel({ path }: { path: string }) {
  const [state, setState] = useState<
    { status: "loading" } | { status: "ok"; body: string } | { status: "error"; message: string }
  >({ status: "loading" });

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    fetch(`/api/memory/body?path=${encodeURIComponent(path)}`)
      .then(async (r) => {
        const d = await r.json().catch(() => ({}) as { error?: string });
        if (!alive) return;
        if (r.ok && d.ok) setState({ status: "ok", body: d.body ?? "" });
        else setState({ status: "error", message: d.error || `failed to load (HTTP ${r.status})` });
      })
      .catch(() => {
        if (alive) setState({ status: "error", message: "network error" });
      });
    return () => {
      alive = false;
    };
  }, [path]);

  return (
    <div className="rounded-lg border border-[var(--line)] bg-black/20 p-2.5 flex flex-col gap-2">
      <span className="font-mono text-[9px] uppercase tracking-wide" style={{ color: "var(--muted)" }}>
        existing content, unchanged · this block will be appended below it
      </span>
      {state.status === "loading" && (
        <p className="font-mono text-[10px]" style={{ color: "var(--muted)" }}>loading…</p>
      )}
      {state.status === "error" && (
        <p className="font-mono text-[10px]" style={{ color: "#f87171" }}>{state.message}</p>
      )}
      {state.status === "ok" && (
        <pre
          className="rounded bg-black/30 p-2 font-mono text-[10px] leading-relaxed whitespace-pre-wrap break-words max-h-56 overflow-y-auto"
          style={{ color: "var(--text)" }}
        >
          {state.body}
        </pre>
      )}
    </div>
  );
}

/* ---- approval row --------------------------------------------------------- */

function ApprovalRow({
  ap,
  resolve,
}: {
  ap: Approval;
  resolve: (id: string, status: "approved" | "denied", kind?: string) => void;
}) {
  const color = ap.agentColor || colorOf(ap.agent);
  const tag = TAG_META[ap.tag] ?? TAG_META.public;
  // N1: guard against re-entry - a double-click (or a slow network + a second
  // click) must not double-fire resolve/execute for the same intent.
  const [acting, setActing] = useState(false);
  const act = (status: "approved" | "denied") => {
    if (acting) return;
    setActing(true);
    resolve(ap.id, status, ap.kind);
  };

  return (
    <div
      className="glass rounded-xl p-4 flex flex-col gap-3"
      style={{ borderLeft: `3px solid ${color}` }}
    >
      {/* header: badge + name + tag pill + timestamp */}
      <div className="flex items-center gap-3">
        <span
          className="grid place-items-center rounded-full text-[0.6rem] font-bold shrink-0 select-none"
          style={{
            width: 34,
            height: 34,
            background: `${color}22`,
            border: `1.5px solid ${color}`,
            color,
          }}
        >
          {initial(ap.agent)}
        </span>

        <div className="min-w-0 flex-1">
          <p
            className="text-[13px] font-semibold leading-tight capitalize"
            style={{ color }}
          >
            {capitalize(ap.agent)}
          </p>
          <p
            className="font-mono mt-0.5"
            style={{ fontSize: "9px", color: "var(--muted)", letterSpacing: "0.04em" }}
            title={new Date(ap.createdAt).toLocaleString()}
          >
            {relativeTime(ap.createdAt)}
          </p>
        </div>

        <span
          className="shrink-0 rounded px-2 py-[3px] font-mono text-[9px] font-semibold"
          style={{
            background: tag.bg,
            color: tag.color,
            border: `1px solid ${tag.color}44`,
          }}
        >
          {tag.label}
        </span>
      </div>

      {/* action text */}
      <p className="text-[12.5px] leading-snug" style={{ color: "var(--muted)" }}>
        {ap.action}
      </p>

      {/* tier + plan: what will happen, BEFORE it happens */}
      {ap.tier !== undefined && (
        <span
          className="self-start rounded px-2 py-[3px] font-mono text-[9px] font-semibold"
          style={{
            color: TIER_META[ap.tier]?.color ?? "var(--muted)",
            border: `1px solid ${TIER_META[ap.tier]?.color ?? "var(--muted)"}44`,
          }}
        >
          {TIER_META[ap.tier]?.label ?? `Tier ${ap.tier}`}
        </span>
      )}
      {ap.plan && ap.plan.length > 0 && (
        <div className="rounded-lg border border-[var(--line)] bg-black/20 p-2.5 flex flex-col gap-1">
          <span className="font-mono text-[9px] uppercase tracking-wide" style={{ color: "var(--muted)" }}>
            {ap.plan.length} file{ap.plan.length !== 1 ? "s" : ""} on approval
          </span>
          {ap.plan.map((p) => (
            <div key={p.path} className="flex items-center gap-2 text-[10.5px]">
              <span
                className="rounded px-1 py-[1px] font-mono text-[8px] uppercase shrink-0"
                style={
                  p.action === "create"
                    ? { background: "#4ade8022", color: "#4ade80" }
                    : { background: "#fbbf2422", color: "#fbbf24" }
                }
              >
                {p.action}
              </span>
              <span style={{ color: "var(--text)" }}>{p.label}</span>
              {p.zone === "harness" && (
                <span className="rounded bg-purple-500/15 px-1 py-[1px] text-[8px] uppercase text-purple-300">harness</span>
              )}
            </div>
          ))}
        </div>
      )}

      {/* t-254: fallback.write-intent - a write the fenced fallback Atlas
          QUEUED while Claude was capped. v1 deliberately has NO executor for
          this kind: approving records the review; the change is applied by
          hand (or handed to the returned full-trust Claude Atlas). */}
      {ap.kind === "fallback.write-intent" && ap.spec && (
        <div className="rounded-lg border border-[var(--line)] bg-black/20 p-2.5 flex flex-col gap-2">
          <span className="font-mono text-[9px] uppercase tracking-wide" style={{ color: "#22d3ee" }}>
            queued by fallback Atlas{ap.spec.cycle_id ? ` · cycle ${ap.spec.cycle_id}` : ""}
            {ap.spec.taskId ? ` · ${ap.spec.taskId}` : ""}
          </span>
          {ap.spec.proposed_action && (
            <p className="text-[11.5px] leading-snug whitespace-pre-wrap" style={{ color: "var(--text)" }}>
              {ap.spec.proposed_action}
            </p>
          )}
          {ap.spec.body && (
            <pre
              className="rounded bg-black/30 p-2 font-mono text-[10px] leading-relaxed whitespace-pre-wrap break-all max-h-48 overflow-y-auto"
              style={{ color: "var(--muted)" }}
            >
              {ap.spec.body}
            </pre>
          )}
          <p className="font-mono text-[9px] leading-snug" style={{ color: "var(--muted)" }}>
            no auto-apply in v1 - approve marks it reviewed; apply manually or via
            Claude Atlas once the cap lifts
          </p>
        </div>
      )}

      {/* t-073 Step B: memory.distill - a distilled memory proposal awaiting
          approval before it lands in canon (ADD/UPDATE only; NOOPs are never
          staged). Approving executes it via /api/memory/distill immediately. */}
      {ap.kind === "memory.distill" && ap.spec && (
        <div className="rounded-lg border border-[var(--line)] bg-black/20 p-2.5 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <span
              className="rounded px-1.5 py-[2px] font-mono text-[9px] uppercase font-bold shrink-0"
              style={
                ap.spec.op === "ADD"
                  ? { background: "#4ade8022", color: "#4ade80" }
                  : { background: "#fbbf2422", color: "#fbbf24" }
              }
            >
              {ap.spec.op}
            </span>
            {/* t-341 item 4: this is always the AUTHORED name -- never
                overwritten by the target's name. For UPDATE it is distinct
                from the target shown below. */}
            <span className="text-[11.5px] font-semibold" style={{ color: "var(--text)" }}>
              {ap.spec.name}
            </span>
            <span className="font-mono text-[9px]" style={{ color: "var(--muted)" }}>
              {ap.spec.type} → {ap.spec.target_folder}
            </span>
          </div>

          {/* t-341 item 4: authored name (above) and TARGET name (here) are
              rendered side by side, never conflated -- this is what a
              clobber used to hide (the rail showed only the target's name). */}
          {ap.spec.op === "UPDATE" && ap.spec.matched_memory && (
            <p className="font-mono text-[9.5px] leading-snug" style={{ color: "var(--muted)" }}>
              appends to: <strong style={{ color: "var(--text)" }}>{ap.spec.matched_memory.name}</strong>
              {ap.spec.matched_memory.project ? ` (${ap.spec.matched_memory.project})` : ""}
              {typeof ap.spec.distance === "number" ? ` · distance ${ap.spec.distance.toFixed(3)}` : ""}
            </p>
          )}

          {/* t-341 item 3: ADD's matched_memory/distance are now advisory
              ONLY -- a nearest-neighbour duplicate warning, never a control
              input. Rendered distinctly from the UPDATE target line above so
              the two meanings are never confused. */}
          {ap.spec.op === "ADD" && ap.spec.matched_memory && (
            <p className="font-mono text-[9.5px] leading-snug" style={{ color: "#fbbf24" }}>
              duplicate warning (advisory): nearest is {ap.spec.matched_memory.name}
              {typeof ap.spec.distance === "number" ? ` · distance ${ap.spec.distance.toFixed(3)}` : ""}
            </p>
          )}

          {/* t-341 item 6: the target's CURRENT body, so the approver sees
              what's already there -- apply_update APPENDS, so this is never
              rendered as a replace-diff. */}
          {ap.spec.op === "UPDATE" && ap.spec.matched_memory?.path && (
            <ExistingBodyPanel path={ap.spec.matched_memory.path} />
          )}

          {ap.spec.description && (
            <p className="text-[11px] italic" style={{ color: "var(--muted)" }}>
              {ap.spec.description}
            </p>
          )}

          {ap.spec.body && (
            <pre
              className="rounded bg-black/30 p-2 font-mono text-[10px] leading-relaxed whitespace-pre-wrap break-words max-h-64 overflow-y-auto"
              style={{ color: "var(--text)" }}
            >
              {ap.spec.body}
            </pre>
          )}
        </div>
      )}

      {/* approve / deny */}
      <div className="flex gap-2">
        <button
          disabled={acting}
          className="flex-1 rounded-lg py-2 text-[11px] font-semibold font-mono transition-opacity hover:opacity-80 active:opacity-60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4ade8066] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          style={{
            background: "#4ade8022",
            border: "1px solid #4ade8066",
            color: "#4ade80",
          }}
          onClick={() => act("approved")}
        >
          approve
        </button>
        <button
          disabled={acting}
          className="flex-1 rounded-lg py-2 text-[11px] font-semibold font-mono transition-opacity hover:opacity-80 active:opacity-60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#f8717166] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          style={{
            background: "#f8717122",
            border: "1px solid #f8717166",
            color: "#f87171",
          }}
          onClick={() => act("denied")}
        >
          deny
        </button>
      </div>
    </div>
  );
}

/* ---- failed-apply retry card (S1) ------------------------------------------ */

function FailedApplyRow({
  ap,
  retryExecute,
}: {
  ap: Approval;
  retryExecute: (id: string, kind: string | undefined) => Promise<boolean>;
}) {
  const [retrying, setRetrying] = useState(false);
  const color = ap.agentColor || colorOf(ap.agent);

  return (
    <div
      className="glass rounded-xl p-4 flex flex-col gap-2"
      style={{ borderLeft: "3px solid #f87171" }}
    >
      <div className="flex items-center gap-3">
        <span
          className="grid place-items-center rounded-full text-[0.6rem] font-bold shrink-0 select-none"
          style={{ width: 34, height: 34, background: `${color}22`, border: `1.5px solid ${color}`, color }}
        >
          {initial(ap.agent)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold leading-tight capitalize" style={{ color }}>
            {capitalize(ap.agent)}
          </p>
          <p className="text-[11px] leading-snug" style={{ color: "var(--muted)" }}>{ap.action}</p>
        </div>
        <span
          className="shrink-0 rounded px-2 py-[3px] font-mono text-[9px] font-semibold"
          style={{ background: "#f8717120", color: "#f87171", border: "1px solid #f8717144" }}
        >
          apply failed
        </span>
      </div>
      {ap.executeError && (
        <p className="font-mono text-[10px] leading-snug" style={{ color: "#f87171" }}>
          {ap.executeError}
        </p>
      )}
      <button
        disabled={retrying}
        className="self-start rounded-lg px-3 py-1.5 text-[11px] font-semibold font-mono transition-opacity hover:opacity-80 active:opacity-60 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        style={{ background: "#38bdf822", border: "1px solid #38bdf866", color: "#38bdf8" }}
        onClick={async () => {
          setRetrying(true);
          const ok = await retryExecute(ap.id, ap.kind);
          if (!ok) setRetrying(false);
        }}
      >
        {retrying ? "retrying…" : "retry apply"}
      </button>
    </div>
  );
}

/* ---- main view ------------------------------------------------------------ */

/* ---- bulk accept ----------------------------------------------------------
 * Deliberately NOT "approve everything pending". Roughly a fifth of what
 * reaches this rail gets denied, so a blanket accept is the wrong default.
 * Only the ordinary, internal, reversible kind is eligible:
 *
 *   memory.distill + tier 1 -> writes a markdown file into a memory folder,
 *                              deletable afterwards, nothing outward
 *
 * Everything else stays one-at-a-time on purpose: post.publish is outward
 * facing, godbuilder.create registers a new agent, capped.merge-review is a
 * code merge, and tier 2 is the elevated tier whatever its kind. Those want
 * you to actually read the payload. */
const BULK_KIND = "memory.distill";
const BULK_TIER = 1;
const isBulkSafe = (a: Approval) => a.kind === BULK_KIND && a.tier === BULK_TIER;

export function ApprovalsView() {
  const { list, failed, loading, resolve, execErrors, dismissExecError, retryExecute } = useApprovals(5000);

  const bulkEligible = list.filter(isBulkSafe);
  const bulkExcluded = list.length - bulkEligible.length;
  const [bulkBusy, setBulkBusy] = useState(false);

  /* Arming stores the exact set of ids that was on screen, not a boolean.
   * The rail polls every 5s, so between arming and confirming the queue can
   * gain or lose an intent. Comparing the signature means the confirm bar
   * disarms itself the moment the set changes, and it catches a swap that
   * leaves the COUNT identical, which a length check would miss. Derived
   * during render, so there is no setState-in-effect. */
  const [armedSig, setArmedSig] = useState<string | null>(null);
  const bulkSig = bulkEligible.map((a) => a.id).join("|");
  const bulkArmed = armedSig !== null && armedSig === bulkSig;

  /* Runs SEQUENTIALLY through the same single-item `resolve`, so every intent
   * keeps the server's terminal-state guard plus its own execute and
   * executeError surfacing. A batch endpoint would have had to reimplement
   * both, and could half-apply silently. */
  const acceptAll = useCallback(async () => {
    setBulkBusy(true);
    try {
      // Snapshot first: `resolve` removes from `list` optimistically, so
      // iterating the live array would skip every other item.
      const batch = list.filter(isBulkSafe);
      for (const ap of batch) {
        await resolve(ap.id, "approved");
      }
    } finally {
      setBulkBusy(false);
      setArmedSig(null);
    }
  }, [list, resolve]);

  return (
    <div className="p-6">
      <div className="max-w-3xl mx-auto">
        {/* t-073 Step B: non-fatal apply errors from an approved memory.distill
            intent - the approval itself already went through, this is just
            surfacing that the follow-on apply to canon failed. */}
        {execErrors.length > 0 && (
          <div className="mb-4 flex flex-col gap-2">
            {execErrors.map((e) => (
              <div
                key={e.id}
                className="rounded-lg px-3 py-2 flex items-center justify-between gap-3 text-[11px] font-mono"
                style={{ background: "#f8717118", border: "1px solid #f8717155", color: "#f87171" }}
              >
                <span>apply failed for {e.id}: {e.message}</span>
                <button
                  className="shrink-0 opacity-70 hover:opacity-100 cursor-pointer"
                  onClick={() => dismissExecError(e.id)}
                >
                  dismiss
                </button>
              </div>
            ))}
          </div>
        )}

        {/* S1: approved-but-failed applies - surfaced + retryable, never silently dropped */}
        {failed.length > 0 && (
          <div className="mb-4 flex flex-col gap-3">
            {failed.map((ap) => (
              <FailedApplyRow key={ap.id} ap={ap} retryExecute={retryExecute} />
            ))}
          </div>
        )}

        {/* page header */}
        <div className="mb-6 flex items-end justify-between gap-4">
          <div>
            <h1 className="font-display tracking-wider text-[var(--text)] mb-0.5" style={{ fontSize: "var(--t-page)" }}>
              APPROVAL GATE
            </h1>
            <p className="readout">
              {loading
                ? "loading…"
                : list.length === 0
                ? "all clear - no pending gates"
                : `${list.length} request${list.length !== 1 ? "s" : ""} waiting · approve or deny to unblock the agents`}
            </p>
          </div>

          {list.length > 0 && (
            <span
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-mono font-bold animate-pulse shrink-0"
              style={{
                background: "rgba(251,191,36,0.12)",
                color: "#fbbf24",
                border: "1px solid rgba(251,191,36,0.25)",
              }}
            >
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-current" />
              {list.length} PENDING
            </span>
          )}
        </div>

        {/* bulk accept: arms a confirm bar rather than firing on one click */}
        {bulkEligible.length > 1 && (
          <div className="mb-4">
            {!bulkArmed ? (
              <button
                className="rounded-lg px-3 py-1.5 text-[11px] font-mono cursor-pointer border border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)] hover:border-[var(--line-strong)] transition-colors"
                onClick={() => setArmedSig(bulkSig)}
                disabled={bulkBusy}
              >
                Accept all {bulkEligible.length} memory writes
                {bulkExcluded > 0 && ` · ${bulkExcluded} need review`}
              </button>
            ) : (
              <div
                className="rounded-lg px-3 py-2.5 flex flex-col gap-2 text-[11px] font-mono"
                style={{ background: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.25)" }}
              >
                <div style={{ color: "#fbbf24" }}>
                  Approve {bulkEligible.length} {BULK_KIND} intent
                  {bulkEligible.length !== 1 ? "s" : ""}? Each writes a file to canon.
                </div>
                <ul className="flex flex-col gap-0.5 text-[10.5px] text-[var(--muted)]">
                  {bulkEligible.map((a) => (
                    <li key={a.id} className="truncate">
                      · {a.spec?.name ?? a.action}
                      {a.spec?.target_folder ? ` to ${a.spec.target_folder}` : ""}
                    </li>
                  ))}
                </ul>
                {bulkExcluded > 0 && (
                  <div className="text-[10.5px] text-[var(--muted)]">
                    {bulkExcluded} other request{bulkExcluded !== 1 ? "s" : ""} excluded (not {BULK_KIND}, or tier 2) · resolve individually
                  </div>
                )}
                <div className="flex gap-2 pt-0.5">
                  <button
                    className="rounded-md px-2.5 py-1 cursor-pointer disabled:opacity-50"
                    style={{ background: "rgba(251,191,36,0.18)", color: "#fbbf24", border: "1px solid rgba(251,191,36,0.35)" }}
                    onClick={acceptAll}
                    disabled={bulkBusy}
                  >
                    {bulkBusy ? "approving..." : `Yes, approve ${bulkEligible.length}`}
                  </button>
                  <button
                    className="rounded-md px-2.5 py-1 cursor-pointer border border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-50"
                    onClick={() => setArmedSig(null)}
                    disabled={bulkBusy}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* queue or empty state */}
        {!loading && list.length === 0 ? (
          <div className="grid place-items-center pt-12">
            <div className="rise glass max-w-sm rounded-2xl px-7 py-9 text-center">
              <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-full border border-[var(--line-strong)]">
                <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]/60" />
              </div>
              <h2 className="readout mb-2">All clear</h2>
              <p className="text-sm leading-relaxed text-[var(--muted)]">
                No pending approval gates. Requests surface here when an agent hits a
                guarded action - the queue resolves in order.
              </p>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {list.map((ap) => (
              <ApprovalRow key={ap.id} ap={ap} resolve={resolve} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
