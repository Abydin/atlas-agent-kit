"use client";

import { useEffect, useState, useCallback } from "react";
import type { ServiceRow } from "@/app/api/config/services/route";

/* ------------------------------------------------------------------ */
/*  Types                                                               */
/* ------------------------------------------------------------------ */

type RuntimeSettings = {
  free_model_primary?: string | boolean;
  openrouter_model?: string;
  claude_capped?: boolean;
  claude_capped_until?: string | null;
  capped_build_enabled?: boolean;
  [key: string]: unknown;
};

type AtlasVoice = {
  voice: string;
  speed: number;
  fx: string;
  trait: string;
  sound: string;
};

type EnvEntry = { key: string; value: string; editable: false };

type LogOverlay = { open: boolean; name: string; lines: string; loading: boolean };

type UnblockPolicy = {
  allow: string[];
  deny: string[];
  enabled: boolean;
  autoAnswer: boolean;
  plistLoaded: boolean | null;
};

/* ------------------------------------------------------------------ */
/*  Sub-components                                                      */
/* ------------------------------------------------------------------ */

function StatusDot({ running }: { running: boolean }) {
  return (
    <span
      className={`inline-block h-2 w-2 flex-shrink-0 rounded-full ${
        running ? "bg-emerald-400" : "bg-zinc-600"
      }`}
    />
  );
}

function labelFor(label: string): string {
  return label.replace(/^com\.atlas\./, "");
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "-";
  return String(value);
}

/* ------------------------------------------------------------------ */
/*  EditableRuntimeRow                                                  */
/* ------------------------------------------------------------------ */

const BOOLEAN_RUNTIME_KEYS = new Set(["claude_capped", "capped_build_enabled"]);

/** Rows that arm an autonomous write path - get a warning label + amber accent. */
const WARNING_RUNTIME_KEYS = new Set(["capped_build_enabled"]);

function EditableRuntimeRow({
  rowKey,
  value,
  onSaved,
}: {
  rowKey: string;
  value: unknown;
  onSaved: (key: string, newVal: unknown) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(displayValue(value));
  const [boolDraft, setBoolDraft] = useState<boolean>(Boolean(value));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isCheckbox = BOOLEAN_RUNTIME_KEYS.has(rowKey);
  const isWarning = WARNING_RUNTIME_KEYS.has(rowKey);

  const handleEdit = () => {
    setDraft(displayValue(value));
    setBoolDraft(Boolean(value));
    setError(null);
    setEditing(true);
  };

  const handleCancel = () => {
    setEditing(false);
    setError(null);
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);

    let patchValue: unknown = draft;
    if (isCheckbox) {
      patchValue = boolDraft;
    } else if (rowKey === "claude_capped_until" && draft === "") {
      patchValue = null;
    }

    try {
      const res = await fetch("/api/config/runtime", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [rowKey]: patchValue }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Save failed");
      } else {
        onSaved(rowKey, data.settings?.[rowKey] ?? patchValue);
        setEditing(false);
      }
    } catch {
      setError("Network error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <li
      className={`rounded-lg border px-4 py-2.5 ${
        isWarning
          ? "border-amber-500/30 bg-amber-500/[0.04]"
          : "border-[var(--line)] bg-black/20"
      }`}
    >
      <div className="grid grid-cols-[1fr_2fr_auto] items-center gap-3">
        <span className="readout !text-[0.5rem] text-[var(--muted)]">{rowKey}</span>

        {editing ? (
          <div className="flex flex-col gap-1">
            {isCheckbox ? (
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={boolDraft}
                  onChange={(e) => setBoolDraft(e.target.checked)}
                  className={`h-3.5 w-3.5 ${isWarning ? "accent-amber-400" : "accent-[var(--accent)]"}`}
                />
                <span
                  className={`font-mono text-xs ${
                    isWarning && boolDraft ? "text-amber-300" : "text-[var(--text)]"
                  }`}
                >
                  {boolDraft ? "true" : "false"}
                </span>
              </label>
            ) : (
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleSave();
                  if (e.key === "Escape") handleCancel();
                }}
                autoFocus
                className="w-full rounded border border-[var(--line-strong)] bg-black/40 px-2 py-1 font-mono text-xs text-[var(--text)] outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/30"
              />
            )}
            {error && (
              <span className="readout !text-[0.5rem] text-red-400/80">{error}</span>
            )}
          </div>
        ) : (
          <span
            className={`break-all font-mono text-xs ${
              isWarning && Boolean(value) ? "font-semibold text-amber-300" : "text-[var(--text)]"
            }`}
          >
            {isCheckbox ? (Boolean(value) ? "true" : "false") : displayValue(value)}
          </span>
        )}

        {editing ? (
          <div className="flex flex-shrink-0 gap-1.5">
            <button
              onClick={handleSave}
              disabled={saving}
              className="readout !text-[0.5rem] rounded border border-[var(--accent)]/40 bg-[var(--accent)]/20 px-2 py-1 text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/30 disabled:opacity-50"
            >
              {saving ? "saving…" : "save"}
            </button>
            <button
              onClick={handleCancel}
              disabled={saving}
              className="readout !text-[0.5rem] rounded border border-[var(--line)] px-2 py-1 text-[var(--muted)] transition-colors hover:text-[var(--text)]"
            >
              cancel
            </button>
          </div>
        ) : (
          <button
            onClick={handleEdit}
            className="readout !text-[0.5rem] flex-shrink-0 rounded border border-[var(--line)] px-2 py-1 text-[var(--muted)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--accent)]"
          >
            edit
          </button>
        )}
      </div>
      {isWarning && (
        <p className="readout mt-1.5 !text-[0.5rem] text-amber-400/80">
          ⚠ arms the autonomous capped-build path - hephaestus/asclepius/aphrodite may write code
          unattended while claude is capped. flip off the instant anything looks wrong.
        </p>
      )}
    </li>
  );
}

/* ------------------------------------------------------------------ */
/*  ConfigView                                                          */
/* ------------------------------------------------------------------ */

const SAFE_RUNTIME_KEYS = [
  "free_model_primary",
  "openrouter_model",
  "claude_capped",
  "claude_capped_until",
  "capped_build_enabled",
] as const;

const LOG_NAMES = ["wakeword", "stt", "tts", "cockpit"] as const;

export function ConfigView() {
  const [services, setServices] = useState<ServiceRow[]>([]);
  const [servicesErr, setServicesErr] = useState(false);
  const [serviceAction, setServiceAction] = useState<Record<string, boolean>>({});
  const [runtime, setRuntime] = useState<RuntimeSettings | null>(null);
  const [runtimeErr, setRuntimeErr] = useState(false);
  const [atlasVoice, setAtlasVoice] = useState<AtlasVoice | null>(null);
  const [voiceErr, setVoiceErr] = useState(false);
  const [envEntries, setEnvEntries] = useState<EnvEntry[]>([]);
  const [unblockPolicy, setUnblockPolicy] = useState<UnblockPolicy | null>(null);
  const [unblockErr, setUnblockErr] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartMsg, setRestartMsg] = useState<string | null>(null);
  const [log, setLog] = useState<LogOverlay>({
    open: false,
    name: "",
    lines: "",
    loading: false,
  });

  /* --- fetch services every 6 s ------------------------------------ */
  const fetchServices = useCallback(async () => {
    try {
      const r = await fetch("/api/config/services");
      const d = await r.json();
      setServices(d.services ?? []);
      setServicesErr(false);
    } catch {
      setServicesErr(true);
    }
  }, []);

  useEffect(() => {
    fetchServices();
    const id = setInterval(fetchServices, 6000);
    return () => clearInterval(id);
  }, [fetchServices]);

  /* --- fetch runtime.json ----------------------------------------- */
  const fetchRuntime = useCallback(async () => {
    try {
      const r = await fetch("/api/config/runtime");
      const d = await r.json();
      setRuntime(d.settings ?? null);
      setRuntimeErr(false);
    } catch {
      setRuntimeErr(true);
    }
  }, []);

  useEffect(() => {
    fetchRuntime();
  }, [fetchRuntime]);

  /* --- fetch voice ------------------------------------------------- */
  useEffect(() => {
    fetch("/api/config/voice")
      .then((r) => r.json())
      .then((d) => {
        setAtlasVoice(d.atlas ?? null);
        setVoiceErr(false);
      })
      .catch(() => setVoiceErr(true));
  }, []);

  /* --- fetch safe env --------------------------------------------- */
  useEffect(() => {
    fetch("/api/config/env")
      .then((r) => r.json())
      .then((d) => setEnvEntries(d.env ?? []))
      .catch(() => {});
  }, []);

  /* --- fetch unblock policy (read-only) ---------------------------- */
  useEffect(() => {
    fetch("/api/unblock/policy")
      .then((r) => r.json())
      .then((d) => {
        setUnblockPolicy({
          allow: d.allow ?? [],
          deny: d.deny ?? [],
          enabled: Boolean(d.enabled),
          autoAnswer: Boolean(d.autoAnswer),
          plistLoaded: d.plistLoaded ?? null,
        });
        setUnblockErr(false);
      })
      .catch(() => setUnblockErr(true));
  }, []);

  /* --- runtime field saved ---------------------------------------- */
  const handleRuntimeSaved = (key: string, newVal: unknown) => {
    setRuntime((prev) => (prev ? { ...prev, [key]: newVal } : prev));
  };

  /* --- service action --------------------------------------------- */
  const handleServiceAction = async (label: string, action: "start" | "stop") => {
    setServiceAction((p) => ({ ...p, [label]: true }));
    try {
      await fetch("/api/config/services", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, action }),
      });
      // Give launchctl a beat before re-polling
      setTimeout(fetchServices, 1200);
    } finally {
      setServiceAction((p) => ({ ...p, [label]: false }));
    }
  };

  /* --- restart cockpit --------------------------------------------- */
  const handleRestart = async () => {
    if (restarting) return;
    setRestarting(true);
    setRestartMsg(null);
    try {
      await fetch("/api/config/restart", { method: "POST" });
      setRestartMsg("Restarting… connection will drop briefly.");
    } catch {
      setRestartMsg("Request sent - cockpit should restart momentarily.");
    } finally {
      setRestarting(false);
    }
  };

  /* --- log overlay ------------------------------------------------- */
  const openLog = async (name: string) => {
    setLog({ open: true, name, lines: "", loading: true });
    try {
      const r = await fetch(`/api/config/log?name=${name}`);
      const d = await r.json();
      setLog({ open: true, name, lines: d.lines ?? "", loading: false });
    } catch {
      setLog({ open: true, name, lines: "(failed to load log)", loading: false });
    }
  };

  const closeLog = () => setLog((prev) => ({ ...prev, open: false }));

  /* ------------------------------------------------------------------ */
  /*  Render                                                              */
  /* ------------------------------------------------------------------ */

  const runtimeEditableKeys = runtime
    ? SAFE_RUNTIME_KEYS.filter((k) => k in runtime)
    : [];

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-6 pb-20">

      {/* ── SERVICES ───────────────────────────────────────────── */}
      <section className="glass rounded-xl p-5">
        <header className="mb-4 flex items-center justify-between">
          <h2
            className="font-display tracking-wide text-[var(--text)]"
            style={{ fontSize: "var(--t-section)" }}
          >
            Services
          </h2>
          <button
            onClick={fetchServices}
            className="readout !text-[0.5rem] text-[var(--muted)] transition-colors hover:text-[var(--accent)]"
          >
            refresh
          </button>
        </header>

        {servicesErr ? (
          <p className="readout text-[0.55rem] text-red-400/70">launchctl unavailable</p>
        ) : services.length === 0 ? (
          <p className="readout animate-pulse text-[0.55rem] text-[var(--muted)]">loading…</p>
        ) : (
          <ul className="space-y-2">
            {services.map((svc) => {
              const isCockpit = svc.label === "com.atlas.cockpit";
              const inFlight = serviceAction[svc.label] ?? false;
              return (
                <li
                  key={svc.label}
                  className="flex items-center gap-3 rounded-lg border border-[var(--line)] bg-black/20 px-4 py-2.5"
                >
                  <StatusDot running={svc.running} />
                  <span className="flex-1 font-mono text-xs text-[var(--text)]">
                    {labelFor(svc.label)}
                  </span>
                  {svc.pid !== null ? (
                    <span className="readout !text-[0.5rem] text-[var(--muted)]">
                      PID {svc.pid}
                    </span>
                  ) : (
                    <span className="readout !text-[0.5rem] text-zinc-600">stopped</span>
                  )}
                  {isCockpit ? (
                    <button
                      onClick={handleRestart}
                      disabled={restarting}
                      className="readout !text-[0.5rem] rounded border border-red-500/40 px-2 py-1 text-red-300 transition-colors hover:bg-red-500/10 disabled:opacity-50"
                    >
                      {restarting ? "…" : "restart"}
                    </button>
                  ) : (
                    <button
                      onClick={() =>
                        handleServiceAction(svc.label, svc.running ? "stop" : "start")
                      }
                      disabled={inFlight}
                      className={`readout !text-[0.5rem] rounded border px-2 py-1 transition-colors disabled:opacity-50 ${
                        svc.running
                          ? "border-amber-500/40 text-amber-300 hover:bg-amber-500/10"
                          : "border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
                      }`}
                    >
                      {inFlight ? "…" : svc.running ? "stop" : "start"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {restartMsg && (
          <p className="readout mt-3 !text-[0.55rem] text-amber-400/80">{restartMsg}</p>
        )}
      </section>

      {/* ── RUNTIME SETTINGS (EDITABLE) ────────────────────────── */}
      <section className="glass rounded-xl p-5">
        <header className="mb-4 flex items-center justify-between">
          <h2
            className="font-display tracking-wide text-[var(--text)]"
            style={{ fontSize: "var(--t-section)" }}
          >
            Runtime Settings
          </h2>
          <span className="readout !text-[0.5rem] text-[var(--muted)]">
            click edit to change
          </span>
        </header>

        {runtimeErr ? (
          <p className="readout text-[0.55rem] text-red-400/70">Could not load runtime.json</p>
        ) : runtime === null ? (
          <p className="readout animate-pulse text-[0.55rem] text-[var(--muted)]">loading…</p>
        ) : (
          <ul className="space-y-2">
            {runtimeEditableKeys.map((key) => (
              <EditableRuntimeRow
                key={key}
                rowKey={key}
                value={runtime[key]}
                onSaved={handleRuntimeSaved}
              />
            ))}
          </ul>
        )}
      </section>

      {/* ── ESCALATION POLICY (AGENT UNBLOCK, READ-ONLY) ─────────── */}
      <section className="glass rounded-xl p-5">
        <header className="mb-4 flex items-center justify-between">
          <h2
            className="font-display tracking-wide text-[var(--text)]"
            style={{ fontSize: "var(--t-section)" }}
          >
            Escalation policy (agent unblock)
          </h2>
          <span className="readout !text-[0.5rem] rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-500">
            read-only · view before arming
          </span>
        </header>

        {unblockErr ? (
          <p className="readout text-[0.55rem] text-red-400/70">
            Could not load unblock_policy.json
          </p>
        ) : unblockPolicy === null ? (
          <p className="readout animate-pulse text-[0.55rem] text-[var(--muted)]">loading…</p>
        ) : (
          <div className="flex flex-col gap-4">
            <p className="readout !text-[0.55rem] leading-relaxed text-[var(--muted)]">
              When an agent is blocked on a permission prompt, Atlas auto-answers only
              ALLOW-matched (safe, reversible) prompts; DENY and anything unmatched escalate to
              you.
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`readout !text-[0.5rem] rounded border px-2 py-1 ${
                  !unblockPolicy.enabled
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : unblockPolicy.autoAnswer
                      ? "border-red-500/50 bg-red-500/15 text-red-300"
                      : "border-sky-500/40 bg-sky-500/10 text-sky-300"
                }`}
              >
                {!unblockPolicy.enabled
                  ? "NOT ARMED (safe)"
                  : unblockPolicy.autoAnswer
                    ? "ARMED · AUTO-ANSWER ON"
                    : "ARMED · escalate-only (never auto-answers)"}
              </span>
              {unblockPolicy.plistLoaded === null ? (
                <span className="readout !text-[0.5rem] text-[var(--muted)]">
                  launchd load state unavailable - enabled flag above is authoritative
                </span>
              ) : (
                <span className="readout !text-[0.5rem] text-[var(--muted)]">
                  com.atlas.unblock.plist:{" "}
                  {unblockPolicy.plistLoaded ? "loaded" : "not loaded"}
                </span>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <h3 className="readout mb-2 !text-[0.55rem] text-emerald-300">
                  ALLOW · may auto-answer ({unblockPolicy.allow.length})
                </h3>
                <ul className="space-y-1.5">
                  {unblockPolicy.allow.map((pattern, i) => (
                    <li
                      key={i}
                      className="rounded-lg border border-emerald-500/20 bg-emerald-500/[0.04] px-3 py-1.5"
                    >
                      <code className="break-all font-mono text-[0.65rem] text-[var(--text)]">
                        {pattern}
                      </code>
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <h3 className="readout mb-2 !text-[0.55rem] text-red-300">
                  DENY · always escalates ({unblockPolicy.deny.length})
                </h3>
                <ul className="space-y-1.5">
                  {unblockPolicy.deny.map((pattern, i) => (
                    <li
                      key={i}
                      className="rounded-lg border border-red-500/20 bg-red-500/[0.04] px-3 py-1.5"
                    >
                      <code className="break-all font-mono text-[0.65rem] text-[var(--text)]">
                        {pattern}
                      </code>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <p className="readout !text-[0.5rem] text-[var(--muted)]">
              Patterns shown are Python regex match-patterns (case-insensitive substring match
              against the pane tail + question + options text), not exact commands. Editing the
              policy is a file/CLI action, not available here.
            </p>
          </div>
        )}
      </section>

      {/* ── SAFE ENV CONFIG ────────────────────────────────────── */}
      <section className="glass rounded-xl p-5">
        <header className="mb-4 flex items-center gap-2">
          <h2
            className="font-display tracking-wide text-[var(--text)]"
            style={{ fontSize: "var(--t-section)" }}
          >
            Environment Config
          </h2>
          <span className="readout !text-[0.5rem] rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-500">
            safe keys only · API keys not shown
          </span>
        </header>

        {envEntries.length === 0 ? (
          <p className="readout text-[0.55rem] text-[var(--muted)]">
            No safe env config found.
          </p>
        ) : (
          <ul className="space-y-2">
            {envEntries.map(({ key, value }) => (
              <li
                key={key}
                className="grid grid-cols-[1fr_2fr] items-baseline gap-3 rounded-lg border border-[var(--line)] bg-black/20 px-4 py-2.5"
              >
                <span className="readout !text-[0.5rem] text-[var(--muted)]">{key}</span>
                <span className="break-all font-mono text-xs text-[var(--text)]">{value}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── VOICE · ATLAS (read-only) ──────────────────────────── */}
      <section className="glass rounded-xl p-5">
        <h2
          className="mb-4 font-display tracking-wide text-[var(--text)]"
          style={{ fontSize: "var(--t-section)" }}
        >
          Voice · Atlas
        </h2>

        {voiceErr ? (
          <p className="readout text-[0.55rem] text-red-400/70">Could not load voices.json</p>
        ) : atlasVoice === null ? (
          <p className="readout animate-pulse text-[0.55rem] text-[var(--muted)]">loading…</p>
        ) : (
          <ul className="space-y-2">
            {(
              [
                ["voice", atlasVoice.voice],
                ["speed", String(atlasVoice.speed)],
                ["fx", atlasVoice.fx],
                ["trait", atlasVoice.trait],
              ] as [string, string][]
            ).map(([key, value]) => (
              <li
                key={key}
                className="grid grid-cols-[5rem_1fr] items-baseline gap-3 rounded-lg border border-[var(--line)] bg-black/20 px-4 py-2.5"
              >
                <span className="readout !text-[0.5rem] text-[var(--muted)]">{key}</span>
                <span className="break-words font-mono text-xs text-[var(--text)]">{value}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── LOGS ───────────────────────────────────────────────── */}
      <section className="glass rounded-xl p-5">
        <h2
          className="mb-4 font-display tracking-wide text-[var(--text)]"
          style={{ fontSize: "var(--t-section)" }}
        >
          Logs
        </h2>
        <div className="flex flex-wrap gap-2">
          {LOG_NAMES.map((name) => (
            <button
              key={name}
              onClick={() => openLog(name)}
              className="rounded-lg border border-[var(--line)] bg-black/20 px-4 py-2 text-xs text-[var(--muted)] transition-colors hover:border-[var(--line-strong)] hover:text-[var(--text)]"
            >
              {name}.log
            </button>
          ))}
        </div>
      </section>

      {/* ── LOG OVERLAY ────────────────────────────────────────── */}
      {log.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm">
          <div className="glass flex w-full max-w-2xl flex-col gap-3 rounded-xl p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3
                className="font-display tracking-wide text-[var(--text)]"
                style={{ fontSize: "var(--t-section)" }}
              >
                {log.name}.log
              </h3>
              <button
                onClick={closeLog}
                className="readout !text-[0.5rem] text-[var(--muted)] transition-colors hover:text-[var(--text)]"
              >
                close
              </button>
            </div>
            {log.loading ? (
              <p className="readout animate-pulse text-[0.55rem] text-[var(--muted)]">
                loading…
              </p>
            ) : (
              <pre className="max-h-96 overflow-y-auto rounded-lg bg-black/40 p-3 font-mono text-[0.65rem] leading-relaxed text-zinc-300 whitespace-pre-wrap break-all">
                {log.lines || "(log is empty)"}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
