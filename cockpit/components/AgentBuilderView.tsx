"use client";

import { useEffect, useState } from "react";
import { matchesConfirmation } from "@/lib/confirmGate";

/* ── helpers ────────────────────────────────────────────────────────────── */
const inputCls =
  "w-full rounded-lg bg-black/20 border border-[var(--line)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--accent)] transition-colors";

type Verdict = "NEW" | "EXTENSION" | "SKILL" | "REDUNDANT";
type Phase = "idle" | "forging" | "confirming" | "executing" | "done" | "refused" | "error";

interface Constraints {
  model?: string;
  mustHaveTools?: string;
  status?: string;
  name?: string;
}

interface PlanItem {
  label: string;
  path: string;
  action: "create" | "modify";
  zone: string;
}

interface StagedIntent {
  intentId: string;
  name: string;
  slug: string;
  role: string;
  plan: PlanItem[];
}

interface ManifestEntry {
  name: string;
  slug: string;
  createdAt: string;
  paths: string[];
}

/* ── main view ──────────────────────────────────────────────────────────── */
export function AgentBuilderView() {
  const [need, setNeed] = useState("");
  const [constraints, setConstraints] = useState<Constraints>({});
  const [showConstraints, setShowConstraints] = useState(false);

  const [phase, setPhase] = useState<Phase>("idle");
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [rationale, setRationale] = useState<string | null>(null);
  const [recommendation, setRecommendation] = useState<string | null>(null);
  const [createdName, setCreatedName] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // ── inline create-confirm (t-130): a staged intent sits here until the user
  // types the agent's exact name and clicks Confirm. Cancel denies the staged
  // intent - nothing was ever written, so there is nothing to undo (t-118).
  const [staged, setStaged] = useState<StagedIntent | null>(null);
  const [confirmInput, setConfirmInput] = useState("");

  // ── delete (t-130, ask-first/staged): manifest-tracked agents only. Deleting
  // requires typing the exact name - nothing is removed until it matches.
  const [manifest, setManifest] = useState<ManifestEntry[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<ManifestEntry | null>(null);
  const [deleteInput, setDeleteInput] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteMsg, setDeleteMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const busy = phase === "forging" || phase === "confirming" || phase === "executing";

  function loadManifest() {
    fetch("/api/agents/builder")
      .then((r) => r.json())
      .then((d) => setManifest(d.manifest ?? []))
      .catch(() => {});
  }

  useEffect(() => {
    loadManifest();
  }, []);

  function reset() {
    setVerdict(null);
    setRationale(null);
    setRecommendation(null);
    setCreatedName(null);
    setMsg(null);
    setStaged(null);
    setConfirmInput("");
  }

  async function forge() {
    if (!need.trim() || busy) return;
    reset();
    setPhase("forging");
    try {
      const body: Record<string, unknown> = { need };
      const c: Record<string, unknown> = {};
      if (constraints.model) c.model = constraints.model;
      if (constraints.mustHaveTools) c.mustHaveTools = constraints.mustHaveTools.split(",").map((s) => s.trim()).filter(Boolean);
      if (constraints.status) c.status = constraints.status;
      if (constraints.name) c.name = constraints.name;
      if (Object.keys(c).length) body.constraints = c;

      const r = await fetch("/api/agents/forge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json();

      if (!d.ok) {
        setPhase("error");
        setMsg({ kind: "err", text: d.error ?? "forge failed" });
        return;
      }

      setVerdict(d.verdict);
      setRationale(d.rationale ?? null);

      if (d.verdict !== "NEW") {
        // refuse path - Prometheus refused to forge. Stages nothing. Done.
        setRecommendation(d.recommendation ?? "");
        setPhase("refused");
        return;
      }

      // NEW - staged, nothing written. Inline confirm gate replaces the old
      // right-rail approval queue for agent creation (t-130): type the name,
      // confirm, THEN it executes. Cancel denies and leaves nothing behind.
      setStaged({
        intentId: d.intentId,
        name: d.spec?.name ?? "",
        slug: d.spec?.slug ?? "",
        role: d.spec?.role ?? "",
        plan: d.plan ?? [],
      });
      setPhase("confirming");
      setMsg({ kind: "ok", text: `Staged "${d.spec?.name ?? "the new agent"}". Nothing written yet - type the name below to confirm.` });
    } catch (err) {
      setPhase("error");
      setMsg({ kind: "err", text: String(err) });
    }
  }

  async function confirmCreate() {
    if (!staged || !matchesConfirmation(confirmInput, staged.name) || busy) return;
    setPhase("executing");
    try {
      const ar = await fetch("/api/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: staged.intentId, status: "approved" }),
      });
      const ad = await ar.json();
      if (!ar.ok) {
        setPhase("error");
        setMsg({ kind: "err", text: ad.error ?? "approve failed - nothing written" });
        return;
      }

      const er = await fetch("/api/agents/builder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "execute", intentId: staged.intentId }),
      });
      const ed = await er.json();
      if (!ed.ok) {
        setPhase("error");
        setMsg({ kind: "err", text: (ed.errors ?? [ed.error]).join(" · ") });
        return;
      }
      setPhase("done");
      setCreatedName(ed.created);
      setMsg({ kind: "ok", text: `Created ${ed.created} · ${ed.paths.length} artifacts written. It is chattable now.` });
      setStaged(null);
      setConfirmInput("");
      setNeed("");
      loadManifest();
    } catch (err) {
      setPhase("error");
      setMsg({ kind: "err", text: String(err) });
    }
  }

  async function cancelCreate() {
    if (!staged) return;
    const intentId = staged.intentId;
    setStaged(null);
    setConfirmInput("");
    setPhase("idle");
    setMsg({ kind: "ok", text: "Cancelled - nothing was ever written." });
    try {
      await fetch("/api/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: intentId, status: "denied" }),
      });
    } catch {
      // best-effort; the intent will fail-closed to expired on its own TTL either way
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || !matchesConfirmation(deleteInput, deleteTarget.name) || deleting) return;
    setDeleting(true);
    setDeleteMsg(null);
    try {
      const r = await fetch(`/api/agents/builder?name=${encodeURIComponent(deleteTarget.slug)}`, { method: "DELETE" });
      const d = await r.json();
      if (!d.ok) {
        setDeleteMsg({ kind: "err", text: d.error ?? "delete failed" });
        return;
      }
      setDeleteMsg({ kind: "ok", text: `Deleted ${d.deleted} · removed: ${d.removed.join(", ")}` });
      setDeleteTarget(null);
      setDeleteInput("");
      loadManifest();
    } catch (err) {
      setDeleteMsg({ kind: "err", text: String(err) });
    } finally {
      setDeleting(false);
    }
  }

  /* ── render ───────────────────────────────────────────────────────────── */
  return (
    <div className="mx-auto flex h-full max-w-2xl flex-col gap-5 overflow-y-auto p-6 pb-24">
      <div className="section-head mb-1">
        <h2 className="section-title">Agent Builder</h2>
        <span className="readout ml-auto text-[var(--accent)]">Prometheus forges · you confirm</span>
        <span className="rule" />
      </div>

      <div className="glass rounded-xl p-4 flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <span className="text-[0.7rem] uppercase tracking-wide text-[var(--muted)]">State a need</span>
          <span className="text-[0.65rem] text-[var(--muted)]/70">
            Prometheus runs an overlap check first - refusing is a first-class outcome. A NEW verdict designs the full
            birth certificate and stages it; nothing registers until you type the name to confirm below.
          </span>
        </div>
        <textarea
          className={`${inputCls} min-h-[90px]`}
          placeholder="e.g. an agent of database migrations and schema safety"
          value={need}
          onChange={(e) => setNeed(e.target.value)}
          disabled={busy}
        />

        <details
          className="text-[0.7rem]"
          open={showConstraints}
          onToggle={(e) => setShowConstraints((e.target as HTMLDetailsElement).open)}
        >
          <summary className="cursor-pointer uppercase tracking-wide text-[var(--muted)]">
            Optional constraints
          </summary>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-[var(--muted)]">Preferred model tier</span>
              <select
                className={inputCls}
                value={constraints.model ?? ""}
                onChange={(e) => setConstraints((c) => ({ ...c, model: e.target.value || undefined }))}
              >
                <option value="">- let Prometheus decide -</option>
                <option value="opus">opus</option>
                <option value="sonnet">sonnet</option>
                <option value="haiku">haiku</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[var(--muted)]">Status</span>
              <select
                className={inputCls}
                value={constraints.status ?? ""}
                onChange={(e) => setConstraints((c) => ({ ...c, status: e.target.value || undefined }))}
              >
                <option value="">- let Prometheus decide -</option>
                <option value="core">core</option>
                <option value="active">active</option>
                <option value="future">future</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="text-[var(--muted)]">Must-have tools (comma-separated)</span>
              <input
                className={inputCls}
                value={constraints.mustHaveTools ?? ""}
                onChange={(e) => setConstraints((c) => ({ ...c, mustHaveTools: e.target.value }))}
                placeholder="Read, Bash, WebSearch"
              />
            </label>
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="text-[var(--muted)]">Name, if you insist</span>
              <input
                className={inputCls}
                value={constraints.name ?? ""}
                onChange={(e) => setConstraints((c) => ({ ...c, name: e.target.value || undefined }))}
                placeholder="leave blank - Prometheus picks the archetype"
              />
            </label>
          </div>
        </details>

        <button
          onClick={forge}
          disabled={!need.trim() || busy || !!staged}
          className="self-start rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-black disabled:opacity-40"
        >
          {phase === "forging"
            ? "Prometheus is forging…"
            : phase === "executing"
              ? "Executing…"
              : "Forge an agent"}
        </button>
      </div>

      {phase === "forging" && (
        <div className="glass rounded-xl p-4 text-sm text-[var(--muted)]">
          Prometheus is reading the roster, running the overlap check, and - if this is genuinely new - designing the
          birth certificate. This can take a couple of minutes.
        </div>
      )}

      {rationale && (
        <div className="rounded-lg border border-[var(--accent)]/30 bg-[var(--accent-dim)] px-3 py-2 text-sm text-[var(--text)]">
          <span className="text-[var(--accent)]">Prometheus: </span>
          {rationale}
        </div>
      )}

      {phase === "refused" && verdict && (
        <div className="glass rounded-xl p-4 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <span
              className={`rounded px-1.5 py-0.5 text-[0.65rem] uppercase ${
                verdict === "EXTENSION"
                  ? "bg-amber-500/15 text-amber-300"
                  : verdict === "SKILL"
                    ? "bg-sky-500/15 text-sky-300"
                    : "bg-red-500/15 text-red-300"
              }`}
            >
              {verdict}
            </span>
            <span className="text-sm text-[var(--text)]">Prometheus refused to forge - nothing staged.</span>
          </div>
          {recommendation && <p className="text-sm text-[var(--muted)]">{recommendation}</p>}
        </div>
      )}

      {/* ── inline create-confirm (t-130) ─────────────────────────────────── */}
      {staged && (
        <div className="glass rounded-xl p-4 flex flex-col gap-3 border border-emerald-500/30">
          <div className="flex items-center gap-2">
            <span className="rounded px-1.5 py-0.5 text-[0.65rem] uppercase bg-emerald-500/15 text-emerald-300">
              awaiting confirm
            </span>
            <span className="text-sm font-semibold text-[var(--text)]">{staged.name}</span>
            <span className="text-[0.7rem] text-[var(--muted)]">{staged.role}</span>
          </div>

          {staged.plan.length > 0 && (
            <div className="rounded-lg border border-[var(--line)] bg-black/20 p-2 flex flex-col gap-1">
              <span className="font-mono text-[0.6rem] uppercase tracking-wide text-[var(--muted)]">
                {staged.plan.length} artifact{staged.plan.length !== 1 ? "s" : ""} on confirm
              </span>
              {staged.plan.map((p) => (
                <div key={p.path} className="flex items-center gap-1.5 text-[0.65rem]">
                  <span
                    className="rounded px-1 py-[1px] font-mono text-[0.55rem] uppercase shrink-0"
                    style={p.action === "create" ? { background: "#4ade8022", color: "#4ade80" } : { background: "#fbbf2422", color: "#fbbf24" }}
                  >
                    {p.action}
                  </span>
                  <span className="truncate text-[var(--text)]">{p.label}</span>
                </div>
              ))}
            </div>
          )}

          <label className="flex flex-col gap-1">
            <span className="text-[0.65rem] text-[var(--muted)]">
              Type <span className="font-semibold text-[var(--text)]">{staged.name}</span> to confirm creation
            </span>
            <input
              className={inputCls}
              value={confirmInput}
              onChange={(e) => setConfirmInput(e.target.value)}
              placeholder={staged.name}
              disabled={phase === "executing"}
            />
          </label>

          <div className="flex gap-2">
            <button
              onClick={confirmCreate}
              disabled={!matchesConfirmation(confirmInput, staged.name) || phase === "executing"}
              className="flex-1 rounded-lg bg-emerald-500/20 border border-emerald-500/50 px-3 py-2 text-sm font-semibold text-emerald-300 disabled:opacity-40"
            >
              {phase === "executing" ? "Creating…" : `Confirm creation of ${staged.name}`}
            </button>
            <button
              onClick={cancelCreate}
              disabled={phase === "executing"}
              className="rounded-lg border border-[var(--line)] px-3 py-2 text-sm text-[var(--muted)] disabled:opacity-40"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {msg && (
        <div
          className={`rounded-lg px-3 py-2 text-sm ${
            msg.kind === "ok"
              ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              : "border border-red-500/30 bg-red-500/10 text-red-300"
          }`}
        >
          {msg.text}
        </div>
      )}

      {phase === "done" && createdName && (
        <div className="glass rounded-xl p-4 text-sm text-emerald-300">{createdName} is chattable now.</div>
      )}

      {/* ── delete (t-130, ask-first/staged) ──────────────────────────────── */}
      <div className="glass rounded-xl p-4 flex flex-col gap-3">
        <div className="section-head mb-0">
          <h3 className="text-sm font-semibold text-[var(--text)]">Delete a forged agent</h3>
          <span className="rule" />
        </div>
        <span className="text-[0.65rem] text-[var(--muted)]/70">
          Manifest-tracked agents only - the same set Agent Builder created. Nothing is deleted until you type the exact
          name and confirm.
        </span>

        {manifest.length === 0 ? (
          <p className="text-[0.75rem] text-[var(--muted)]">No manifest-tracked agents to delete.</p>
        ) : (
          <div className="flex flex-col gap-1">
            {manifest.map((entry) => (
              <button
                key={entry.slug}
                onClick={() => {
                  setDeleteTarget(entry);
                  setDeleteInput("");
                  setDeleteMsg(null);
                }}
                className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                  deleteTarget?.slug === entry.slug
                    ? "border-red-500/50 bg-red-500/10"
                    : "border-[var(--line)] bg-black/10 hover:bg-black/20"
                }`}
              >
                <span className="text-[var(--text)]">{entry.name}</span>
                <span className="text-[0.65rem] text-[var(--muted)]">{entry.paths.length} artifacts</span>
              </button>
            ))}
          </div>
        )}

        {deleteTarget && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-3 flex flex-col gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[0.65rem] text-[var(--muted)]">
                Type <span className="font-semibold text-[var(--text)]">{deleteTarget.name}</span> to confirm delete
                - this removes all {deleteTarget.paths.length} artifacts.
              </span>
              <input
                className={inputCls}
                value={deleteInput}
                onChange={(e) => setDeleteInput(e.target.value)}
                placeholder={deleteTarget.name}
                disabled={deleting}
              />
            </label>
            <div className="flex gap-2">
              <button
                onClick={confirmDelete}
                disabled={!matchesConfirmation(deleteInput, deleteTarget.name) || deleting}
                className="flex-1 rounded-lg bg-red-500/20 border border-red-500/50 px-3 py-2 text-sm font-semibold text-red-300 disabled:opacity-40"
              >
                {deleting ? "Deleting…" : `Delete ${deleteTarget.name}`}
              </button>
              <button
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteInput("");
                }}
                disabled={deleting}
                className="rounded-lg border border-[var(--line)] px-3 py-2 text-sm text-[var(--muted)] disabled:opacity-40"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {deleteMsg && (
          <div
            className={`rounded-lg px-3 py-2 text-sm ${
              deleteMsg.kind === "ok"
                ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border border-red-500/30 bg-red-500/10 text-red-300"
            }`}
          >
            {deleteMsg.text}
          </div>
        )}
      </div>
    </div>
  );
}
