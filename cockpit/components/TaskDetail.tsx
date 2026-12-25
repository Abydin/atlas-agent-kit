"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { subtaskProgress } from "../lib/subtaskProgress";
import { AskPanel } from "./AskPanel";

/* ── Types ─────────────────────────────────────────────────────────────────── */
type ColId = "todo" | "in-progress" | "done" | "blocked" | "cancelled";

interface Subtask {
  n: number;
  desc: string;
  agent: string;
  done: boolean;
}

interface TaskMeta {
  verifier?: string;
  effort?: string;
  source?: string;
}

export interface TaskFull {
  id: string;
  agent: string;
  agentColor: string;
  project: string;
  desc: string;
  col: ColId;
  progress: number;
  priority?: string;
  rank?: number;
  tags?: string[];
  notes?: string;
  subtasks?: Subtask[];
  goalCriteria?: string[];
  createdAt?: string;
  updatedAt?: string;
  meta?: TaskMeta;
}

/* ── Helpers ────────────────────────────────────────────────────────────────── */
const AGENT_COLORS: Record<string, string> = {
  atlas: "#52cdec", hephaestus: "#fb923c", hermes: "#fbbf24",
  athena: "#818cf8", aphrodite: "#f472b6", apollo: "#38bdf8",
  hestia: "#4ade80", mnemosyne: "#a78bfa", phobos: "#f87171",
  ares: "#ef4444", pheme: "#e879f9", plutus: "#facc15",
  auxesis: "#34d399", calliope: "#c084fc",
};

function initials(name: string): string {
  return name.slice(0, 2).toUpperCase();
}

function agentColor(agent: string): string {
  return AGENT_COLORS[agent.toLowerCase()] ?? "#888";
}

function fmtDate(iso?: string): string {
  if (!iso) return "-";
  try {
    return new Date(iso).toLocaleDateString("en-GB", {
      day: "2-digit", month: "short", year: "numeric",
    });
  } catch {
    return iso;
  }
}

const COL_COLOR: Record<ColId, string> = {
  "todo":        "var(--muted)",
  "in-progress": "#22d3ee",
  "done":        "#4ade80",
  "blocked":     "#fbbf24",
  "cancelled":   "#6b7280",
};
const COL_LABEL: Record<ColId, string> = {
  "todo":        "To Do",
  "in-progress": "In Progress",
  "done":        "Done",
  "blocked":     "Blocked",
  "cancelled":   "Cancelled",
};

// Cycle order for the status control. Cancelled is included but rendered
// visually secondary (dimmer) since it's a rare/terminal choice.
const STATUS_OPTIONS: ColId[] = ["todo", "in-progress", "done", "blocked", "cancelled"];

const PRIORITY_COLOR: Record<string, string> = {
  P0: "#f87171", P1: "#fbbf24", P2: "#60a5fa", P3: "var(--muted)",
};

const EFFORT_LABEL: Record<string, string> = {
  XS: "XS · tiny", S: "S · small", M: "M · medium", L: "L · large", XL: "XL · epic",
};

/* ── Parse notes into timeline entries ─────────────────────────────────────── */
function parseNotes(raw: string): string[] {
  if (!raw?.trim()) return [];
  // Split on " | " with flexible spacing
  const parts = raw.split(/\s*\|\s*/);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/* ── PaneDrawer (reused inline - same implementation as InFlightView) ───────── */
function PaneDrawer({
  task,
  projectLabel,
  onClose,
}: {
  task: TaskFull;
  projectLabel: string;
  onClose: () => void;
}) {
  const [lines, setLines] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [alive, setAlive] = useState<boolean | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const fetchPane = useCallback(async () => {
    try {
      const r = await fetch(`/api/agents/${task.agent}/pane`);
      if (!r.ok) return;
      const d = await r.json();
      setAlive(d.alive);
      setBusy(d.busy);
      setLines(d.lines ?? []);
    } catch { /* silent */ }
  }, [task.agent]);

  useEffect(() => {
    fetchPane();
    const id = setInterval(fetchPane, 2500);
    return () => clearInterval(id);
  }, [fetchPane]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [lines]);

  const color = task.agentColor;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
      <div
        className="relative z-10 flex flex-col border-l border-t border-[var(--line)] bg-[var(--bg)] rounded-tl-2xl"
        style={{ width: "min(640px, 100vw)", height: "80vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* header */}
        <div className="flex items-center gap-3 px-4 py-3 border-b border-[var(--line)] shrink-0">
          <span
            className="grid place-items-center rounded-full text-[0.55rem] font-bold shrink-0"
            style={{ width: 30, height: 30, background: `${color}22`, border: `1.5px solid ${color}`, color }}
          >
            {initials(task.agent)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold capitalize text-[var(--text)] leading-tight">{task.agent}</p>
            <p className="font-mono text-[10px] text-[var(--accent)]">{projectLabel}</p>
          </div>
          {alive === null ? (
            <span className="text-[10px] text-[var(--muted)]">checking…</span>
          ) : alive ? (
            <span className="flex items-center gap-1.5">
              {busy && <span className="inline-block rounded-full animate-pulse" style={{ width: 7, height: 7, background: "#22d3ee" }} />}
              <span className="text-[10px] font-mono font-bold" style={{ color: busy ? "#22d3ee" : "#4ade80" }}>
                {busy ? "WORKING" : "IDLE"}
              </span>
            </span>
          ) : (
            <span className="text-[10px] font-mono text-[var(--muted)]">SESSION OFFLINE</span>
          )}
          <button onClick={onClose} className="text-[var(--muted)] hover:text-[var(--text)] text-lg leading-none ml-2 transition-colors">✕</button>
        </div>

        {/* task context */}
        <div className="px-4 py-2.5 border-b border-[var(--line)] shrink-0 bg-white/[0.02]">
          <p className="text-[11.5px] text-[var(--muted)] leading-snug">{task.desc}</p>
        </div>

        {/* pane output */}
        <div className="flex-1 overflow-y-auto px-4 py-3 font-mono text-[11px] text-zinc-400 leading-relaxed">
          {alive === false ? (
            <div className="flex flex-col items-center justify-center h-full gap-3 text-center">
              <span className="text-3xl">⚡</span>
              <p className="text-[var(--muted)] text-xs">{task.agent}&apos;s session is not running.</p>
              <p className="text-zinc-600 text-[10.5px]">Start with: <code className="text-[var(--accent)]">tmux new -s agent-{task.agent}</code></p>
            </div>
          ) : lines.length === 0 ? (
            <p className="text-zinc-600">Waiting for pane output…</p>
          ) : (
            <>
              {lines.map((line, i) => {
                const t = line.trim();
                const isUser = t.startsWith("❯");
                const isAtlas = t.startsWith("⏺");
                const isSpinner = t.startsWith("✻") || t.startsWith("·");
                return (
                  <div key={i} className="whitespace-pre-wrap break-all"
                    style={{ color: isUser ? "#22d3ee" : isAtlas ? "var(--text)" : isSpinner ? "var(--muted)" : "rgb(113 113 122)", opacity: isSpinner ? 0.5 : 1 }}>
                    {line}
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </>
          )}
        </div>

        <div className="px-4 py-2 border-t border-[var(--line)] shrink-0 flex items-center justify-between">
          <span className="text-[10px] text-[var(--muted)]">{lines.length} lines · refreshes every 2.5s</span>
          <button onClick={fetchPane} className="text-[10px] text-[var(--accent)] hover:opacity-70 transition-opacity">↻ refresh</button>
        </div>
      </div>
    </div>
  );
}

/* ── Panel wrapper (consistent with AgentDetail / ProjectProfile) ─────────────── */
function Panel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ padding: "18px 20px", background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14 }}>
      <div style={{ fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--muted)", marginBottom: 14 }}>
        {label}
      </div>
      {children}
    </div>
  );
}

/* ── Agent avatar chip ─────────────────────────────────────────────────────────── */
function AgentChip({ agent, size = 28 }: { agent: string; size?: number }) {
  const color = agentColor(agent);
  return (
    <span
      title={agent}
      style={{
        display: "inline-grid", placeItems: "center", borderRadius: "50%",
        width: size, height: size, flexShrink: 0,
        background: `${color}22`, border: `1.5px solid ${color}`, color,
        fontFamily: "var(--font-mono)", fontWeight: 700,
        fontSize: size < 24 ? "7px" : "8.5px",
      }}
    >
      {initials(agent)}
    </span>
  );
}

/* ── Status control (pill + dropdown, cycles the real ColId values) ─────────── */
function StatusControl({
  col,
  onChange,
}: {
  col: ColId;
  onChange: (col: ColId) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const statusColor = COL_COLOR[col] ?? "var(--muted)";

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    window.addEventListener("mousedown", handleClick);
    return () => window.removeEventListener("mousedown", handleClick);
  }, [open]);

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        onClick={() => setOpen((v) => !v)}
        style={{
          display: "inline-flex", alignItems: "center", gap: 5,
          fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 9.5,
          letterSpacing: "0.05em",
          color: statusColor,
          padding: "3px 9px",
          background: `${statusColor}18`,
          border: `1px solid ${statusColor}44`,
          borderRadius: 20,
          cursor: "pointer",
        }}
      >
        <span style={{ width: 5, height: 5, borderRadius: "50%", background: statusColor, display: "inline-block" }} />
        {COL_LABEL[col]}
        <span style={{ fontSize: 8, opacity: 0.6, marginLeft: 1 }}>▾</span>
      </button>

      {open && (
        <div
          style={{
            position: "absolute", top: "calc(100% + 6px)", left: 0, zIndex: 30,
            display: "flex", flexDirection: "column", gap: 2,
            padding: 5, minWidth: 130,
            background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 10,
            boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
          }}
        >
          {STATUS_OPTIONS.map((opt) => {
            const optColor = COL_COLOR[opt];
            const secondary = opt === "cancelled";
            return (
              <button
                key={opt}
                onClick={() => { onChange(opt); setOpen(false); }}
                style={{
                  display: "flex", alignItems: "center", gap: 7,
                  fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 10,
                  letterSpacing: "0.03em",
                  color: opt === col ? optColor : "var(--text)",
                  opacity: secondary ? 0.55 : 1,
                  padding: "6px 8px",
                  background: opt === col ? `${optColor}14` : "transparent",
                  border: "none", borderRadius: 6, cursor: "pointer",
                  textAlign: "left",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = `${optColor}14`)}
                onMouseLeave={(e) => (e.currentTarget.style.background = opt === col ? `${optColor}14` : "transparent")}
              >
                <span style={{ width: 5, height: 5, borderRadius: "50%", background: optColor, flexShrink: 0 }} />
                {COL_LABEL[opt]}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ── Main TaskDetail view ───────────────────────────────────────────────────── */
export function TaskDetail({
  task,
  projectLabel,
  onClose,
}: {
  task: TaskFull;
  projectLabel: string;
  onClose: () => void;
}) {
  const [watchOpen, setWatchOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  // local status mirror - matches how InFlightView's drag-drop updates state
  // optimistically before/alongside the PATCH to /api/tasks
  const [col, setCol] = useState<ColId>(task.col);

  useEffect(() => {
    setCol(task.col);
  }, [task.id, task.col]);

  const isInProgress = col === "in-progress";
  const isDone = col === "done";
  const subtasks = task.subtasks ?? [];
  const pct = isDone ? 100 : subtaskProgress(task.progress, task.subtasks);
  const doneCount = subtasks.filter((s) => s.done).length;
  const color = task.agentColor;
  const accentBg = `${color}12`;

  const statusColor = COL_COLOR[col] ?? "var(--muted)";
  const noteEntries = parseNotes(task.notes ?? "");
  const goalCriteria = task.goalCriteria ?? [];
  const tags = task.tags ?? [];

  const updateStatus = useCallback((next: ColId) => {
    setCol((prev) => (prev === next ? prev : next));
    fetch("/api/tasks", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: task.id,
        col: next,
        progress: next === "done" ? 100 : undefined,
      }),
    }).catch(() => {
      // silent, matches InFlightView's fire-and-forget PATCH pattern
    });
  }, [task.id]);

  // Cmd/Ctrl+Enter marks the task done while this view is open, unless the
  // user is typing in an input/textarea/contenteditable (e.g. the Ask panel).
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key !== "Enter") return;
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || el?.isContentEditable) return;
      e.preventDefault();
      updateStatus("done");
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [updateStatus]);

  return (
    <>
      <div
        className="view-enter min-h-full w-full"
        style={{ padding: "22px 26px 48px", display: "flex", flexDirection: "column", gap: 18 }}
      >
        {/* ── Back nav ──────────────────────────────────────────────────── */}
        <button
          onClick={onClose}
          style={{
            display: "inline-flex", alignItems: "center", gap: 7,
            fontFamily: "var(--font-mono)", fontWeight: 500, fontSize: 11,
            color: "var(--muted)", cursor: "pointer",
            background: "none", border: "none", padding: 0,
            width: "fit-content", letterSpacing: "0.02em",
          }}
        >
          ← back to tasks
        </button>

        {/* ── Hero header card ──────────────────────────────────────────── */}
        <div
          style={{
            display: "flex", alignItems: "flex-start", gap: 18,
            padding: 22,
            background: `linear-gradient(135deg, ${accentBg}, #0e1014)`,
            border: "1px solid var(--line)",
            borderLeft: `3px solid ${color}`,
            borderRadius: 16,
          }}
        >
          {/* Agent avatar */}
          <div
            style={{
              width: 56, height: 56, borderRadius: 14, background: "#0c0e12",
              border: `1.5px solid ${color}`,
              display: "flex", alignItems: "center", justifyContent: "center",
              fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: 18,
              color, boxShadow: `0 0 22px ${accentBg}`, flexShrink: 0,
            }}
          >
            {initials(task.agent)}
          </div>

          {/* Identity block */}
          <div style={{ flex: 1, minWidth: 0 }}>
            {/* ID + chips row */}
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)", letterSpacing: "0.04em" }}>
                {task.id}
              </span>

              {/* Status control */}
              <StatusControl col={col} onChange={updateStatus} />

              {/* Priority chip */}
              {task.priority && (
                <span
                  style={{
                    fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: 9.5,
                    letterSpacing: "0.05em",
                    color: PRIORITY_COLOR[task.priority] ?? "var(--muted)",
                    padding: "3px 9px",
                    background: `${PRIORITY_COLOR[task.priority] ?? "#888"}18`,
                    border: `1px solid ${PRIORITY_COLOR[task.priority] ?? "#888"}44`,
                    borderRadius: 20,
                  }}
                >
                  {task.priority}
                </span>
              )}

              {/* Effort chip */}
              {task.meta?.effort && (
                <span
                  style={{
                    fontFamily: "var(--font-mono)", fontWeight: 500, fontSize: 9.5,
                    color: "var(--muted)",
                    padding: "3px 9px",
                    border: "1px solid var(--line)",
                    borderRadius: 20,
                  }}
                >
                  {EFFORT_LABEL[task.meta.effort] ?? task.meta.effort}
                </span>
              )}
            </div>

            {/* Task description */}
            <div
              style={{
                fontFamily: "var(--font-display)", fontWeight: 600, fontSize: 18,
                color: "var(--text)", lineHeight: 1.35, marginBottom: 12,
              }}
            >
              {task.desc}
            </div>

            {/* Progress bar */}
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
              <div style={{ flex: 1, height: 5, borderRadius: 3, background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
                <div
                  style={{
                    height: "100%", width: `${pct}%`, borderRadius: 3,
                    background: pct === 100 ? "#4ade80" : col === "blocked" ? "#fbbf24" : color,
                    transition: "width 0.6s ease",
                  }}
                />
              </div>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 600, color }}>{pct}%</span>
            </div>

            {/* Meta row */}
            <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
              <div>
                <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500, fontSize: 10, color: "var(--muted)" }}>AGENT </span>
                <span style={{ fontFamily: "var(--font-display)", fontWeight: 600, fontSize: 12, color, textTransform: "capitalize" }}>
                  {task.agent}
                </span>
              </div>
              <div>
                <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500, fontSize: 10, color: "var(--muted)" }}>PROJECT </span>
                <span style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: 12, color: "var(--text)" }}>
                  {projectLabel}
                </span>
              </div>
              {task.meta?.verifier && (
                <div>
                  <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500, fontSize: 10, color: "var(--muted)" }}>VERIFIER </span>
                  <span style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: 12, color: "var(--text)", textTransform: "capitalize" }}>
                    {task.meta.verifier}
                  </span>
                </div>
              )}
              {task.rank !== undefined && (
                <div>
                  <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500, fontSize: 10, color: "var(--muted)" }}>RANK </span>
                  <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 12, color: "var(--text)" }}>#{task.rank}</span>
                </div>
              )}
            </div>

            {/* Tags */}
            {tags.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 12 }}>
                {tags.map((tag) => (
                  <span
                    key={tag}
                    style={{
                      fontFamily: "var(--font-mono)", fontSize: 10, fontWeight: 500,
                      color: "#c3c8d0",
                      padding: "3px 8px",
                      background: "rgba(255,255,255,0.04)",
                      border: "1px solid var(--line)",
                      borderRadius: 6,
                    }}
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Action buttons column */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8, flexShrink: 0 }}>
            {isInProgress && (
              <button
                onClick={() => setWatchOpen(true)}
                style={{
                  fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: 10,
                  letterSpacing: "0.06em",
                  color: "#22d3ee",
                  padding: "7px 13px",
                  background: "rgba(34,211,238,0.1)",
                  border: "1px solid rgba(34,211,238,0.35)",
                  borderRadius: 8, cursor: "pointer",
                  display: "flex", alignItems: "center", gap: 5,
                  transition: "opacity 0.15s",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
                onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
              >
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
                LIVE
              </button>
            )}
            <button
              onClick={() => setAskOpen(true)}
              style={{
                fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: 10,
                letterSpacing: "0.06em",
                color: color,
                padding: "7px 13px",
                background: accentBg,
                border: `1px solid ${color}44`,
                borderRadius: 8, cursor: "pointer",
                transition: "opacity 0.15s",
              }}
              onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
              onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
            >
              ASK
            </button>
            {!isDone && (
              <button
                onClick={() => updateStatus("done")}
                title="Mark done (⌘/Ctrl + Enter)"
                style={{
                  fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: 10,
                  letterSpacing: "0.06em",
                  color: "#4ade80",
                  padding: "7px 13px",
                  background: "rgba(74,222,128,0.1)",
                  border: "1px solid rgba(74,222,128,0.35)",
                  borderRadius: 8, cursor: "pointer",
                  display: "flex", alignItems: "center", gap: 5,
                  transition: "opacity 0.15s",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.75")}
                onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
              >
                ✓ MARK DONE
              </button>
            )}
          </div>
        </div>

        {/* ── Two-column body - stacks to a single column below lg ────────── */}
        <div className="grid grid-cols-1 lg:[grid-template-columns:1.4fr_1fr]" style={{ gap: 16, alignItems: "start" }}>

          {/* LEFT COLUMN */}
          <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>

            {/* Subtasks */}
            {subtasks.length > 0 && (
              <Panel label={`Subtasks · ${doneCount}/${subtasks.length} done`}>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {subtasks.map((s) => {
                    const sc = agentColor(s.agent);
                    return (
                      <div key={s.n} style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                        {/* Step number */}
                        <span
                          style={{
                            fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 9.5,
                            color: "var(--muted)", minWidth: 18, textAlign: "right",
                            paddingTop: 2, flexShrink: 0,
                          }}
                        >
                          {s.n}.
                        </span>
                        {/* Agent avatar */}
                        <AgentChip agent={s.agent} size={22} />
                        {/* Description */}
                        <p
                          style={{
                            flex: 1, fontFamily: "var(--font-display)", fontWeight: 400,
                            fontSize: 13, lineHeight: 1.5,
                            color: s.done ? "var(--muted)" : "#d4d8e0",
                            textDecoration: s.done ? "line-through" : "none",
                            opacity: s.done ? 0.6 : 1,
                          }}
                        >
                          {s.desc}
                        </p>
                        {/* done dot */}
                        <span
                          style={{
                            display: "inline-block", width: 7, height: 7, borderRadius: "50%",
                            background: s.done ? "#4ade80" : "var(--muted)",
                            marginTop: 6, flexShrink: 0,
                          }}
                        />
                      </div>
                    );
                  })}
                </div>

                {/* mini subtask progress bar */}
                <div style={{ marginTop: 14, display: "flex", alignItems: "center", gap: 8 }}>
                  <div style={{ flex: 1, height: 3, borderRadius: 2, background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
                    <div
                      style={{
                        height: "100%",
                        width: `${subtasks.length ? (doneCount / subtasks.length) * 100 : 0}%`,
                        background: "#4ade80", borderRadius: 2, transition: "width 0.5s ease",
                      }}
                    />
                  </div>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--muted)" }}>
                    {doneCount}/{subtasks.length}
                  </span>
                </div>
              </Panel>
            )}

            {subtasks.length === 0 && (
              <Panel label="Subtasks">
                <p style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)", opacity: 0.5 }}>
                  No subtasks defined.
                </p>
              </Panel>
            )}

            {/* Goal criteria */}
            {goalCriteria.length > 0 && (
              <Panel label="Goal criteria">
                <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                  {goalCriteria.map((criterion, i) => (
                    <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                      <span
                        style={{
                          display: "inline-block", width: 6, height: 6, borderRadius: "50%",
                          background: color, flexShrink: 0, marginTop: 5,
                        }}
                      />
                      <p
                        style={{
                          fontFamily: "var(--font-display)", fontWeight: 400,
                          fontSize: 13, lineHeight: 1.5, color: "#d4d8e0",
                        }}
                      >
                        {criterion}
                      </p>
                    </div>
                  ))}
                </div>
              </Panel>
            )}

            {/* Notes / history timeline */}
            {noteEntries.length > 0 ? (
              <Panel label="Notes · history">
                <div style={{ display: "flex", flexDirection: "column", gap: 0 }}>
                  {noteEntries.map((entry, i) => {
                    const isLast = i === noteEntries.length - 1;
                    // Extract leading date/keyword prefix for visual emphasis
                    const prefixMatch = entry.match(/^([A-Z][A-Z\s]+\d{4}-\d{2}-\d{2}[^:]*|[A-Z][A-Z\s]+\d{4}-\d{2}-\d{2}|[A-Z ]{4,}\s+\d{4}-\d{2}-\d{2}[^:]*|[A-Z]{2,}[^:-]{0,24}(?=[:\s]|$))/);
                    const prefix = prefixMatch ? prefixMatch[0] : null;
                    const body = prefix ? entry.slice(prefix.length).replace(/^[:\s]+/, "") : entry;

                    return (
                      <div key={i} style={{ display: "flex", gap: 14, position: "relative" }}>
                        {/* timeline rail */}
                        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", flexShrink: 0, width: 16 }}>
                          <div
                            style={{
                              width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
                              background: i === 0 ? color : "var(--muted)",
                              border: i === 0 ? `1.5px solid ${color}` : "1.5px solid var(--muted)",
                              marginTop: 3, zIndex: 1,
                            }}
                          />
                          {!isLast && (
                            <div style={{ width: 1, flex: 1, background: "var(--line)", minHeight: 16, marginTop: 3 }} />
                          )}
                        </div>

                        {/* content */}
                        <div style={{ flex: 1, paddingBottom: isLast ? 0 : 16, minWidth: 0 }}>
                          {prefix && (
                            <div
                              style={{
                                fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 9.5,
                                letterSpacing: "0.05em",
                                color: i === 0 ? color : "#fbbf24",
                                marginBottom: 4,
                                textTransform: "uppercase",
                              }}
                            >
                              {prefix.trim()}
                            </div>
                          )}
                          <p
                            style={{
                              fontFamily: "var(--font-display)", fontWeight: 400,
                              fontSize: 13, lineHeight: 1.55, color: "#c9ced6",
                            }}
                          >
                            {body || entry}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Panel>
            ) : (
              <Panel label="Notes · history">
                <p style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)", opacity: 0.5 }}>
                  No notes recorded.
                </p>
              </Panel>
            )}
          </div>

          {/* RIGHT COLUMN */}
          <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>

            {/* Timestamps + source */}
            <Panel label="Provenance">
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div>
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, color: "var(--muted)", marginBottom: 2, letterSpacing: "0.04em" }}>CREATED</div>
                  <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "#c9ced6" }}>{fmtDate(task.createdAt)}</div>
                </div>
                <div style={{ height: 1, background: "var(--line)" }} />
                <div>
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, color: "var(--muted)", marginBottom: 2, letterSpacing: "0.04em" }}>LAST UPDATED</div>
                  <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "#c9ced6" }}>{fmtDate(task.updatedAt)}</div>
                </div>
                {task.meta?.source && (
                  <>
                    <div style={{ height: 1, background: "var(--line)" }} />
                    <div>
                      <div style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, color: "var(--muted)", marginBottom: 2, letterSpacing: "0.04em" }}>SOURCE</div>
                      <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "#c9ced6" }}>{task.meta.source}</div>
                    </div>
                  </>
                )}
              </div>
            </Panel>

            {/* Agent assignment */}
            <Panel label="Assigned agent">
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <div
                  style={{
                    width: 44, height: 44, borderRadius: 12,
                    background: `${color}18`, border: `1.5px solid ${color}`,
                    display: "flex", alignItems: "center", justifyContent: "center",
                    fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: 14, color,
                  }}
                >
                  {initials(task.agent)}
                </div>
                <div>
                  <div style={{ fontFamily: "var(--font-display)", fontWeight: 600, fontSize: 15, color: "var(--text)", textTransform: "capitalize", marginBottom: 2 }}>
                    {task.agent}
                  </div>
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--muted)", letterSpacing: "0.04em" }}>
                    {projectLabel}
                  </div>
                </div>
              </div>

              {/* session status live indicator */}
              {isInProgress && (
                <div
                  style={{
                    marginTop: 12, padding: "8px 12px",
                    background: "rgba(34,211,238,0.06)",
                    border: "1px solid rgba(34,211,238,0.2)",
                    borderRadius: 10,
                    display: "flex", alignItems: "center", gap: 8,
                  }}
                >
                  <span className="inline-block w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: "#22d3ee" }} />
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, fontWeight: 600, color: "#22d3ee", letterSpacing: "0.04em" }}>
                    IN PROGRESS
                  </span>
                  <button
                    onClick={() => setWatchOpen(true)}
                    style={{
                      marginLeft: "auto", fontFamily: "var(--font-mono)", fontSize: 9.5,
                      color: "#22d3ee", opacity: 0.7, cursor: "pointer",
                      background: "none", border: "none", padding: 0,
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                    onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.7")}
                  >
                    watch →
                  </button>
                </div>
              )}
            </Panel>

            {/* Verifier */}
            {task.meta?.verifier && (
              <Panel label="Verifier">
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <AgentChip agent={task.meta.verifier.replace("atlas-browser-vs-reference", "atlas")} size={32} />
                  <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "#c9ced6", textTransform: "capitalize" }}>
                    {task.meta.verifier}
                  </div>
                </div>
              </Panel>
            )}

            {/* ID / rank summary */}
            <Panel label="Task identity">
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--muted)", letterSpacing: "0.04em" }}>ID</span>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 600, color: "var(--text)" }}>{task.id}</span>
                </div>
                {task.rank !== undefined && (
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--muted)", letterSpacing: "0.04em" }}>RANK</span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 600, color: "var(--text)" }}>#{task.rank}</span>
                  </div>
                )}
                {task.priority && (
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--muted)", letterSpacing: "0.04em" }}>PRIORITY</span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 700, color: PRIORITY_COLOR[task.priority] ?? "var(--muted)" }}>
                      {task.priority}
                    </span>
                  </div>
                )}
                {task.meta?.effort && (
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--muted)", letterSpacing: "0.04em" }}>EFFORT</span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 600, color: "var(--text)" }}>
                      {task.meta.effort}
                    </span>
                  </div>
                )}
              </div>
            </Panel>

          </div>
        </div>
      </div>

      {/* ── Overlays ──────────────────────────────────────────────────────── */}
      {watchOpen && (
        <PaneDrawer task={task} projectLabel={projectLabel} onClose={() => setWatchOpen(false)} />
      )}

      {askOpen && (
        <AskPanel
          entityType="task"
          entityId={task.id}
          entityLabel={task.desc}
          accentColor={task.agentColor}
          escalateAgent={task.agent}
          onEscalate={(agent, question) => {
            const msg = `Regarding task ${task.id}: ${question}`;
            fetch("/api/chat/send", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ agent, message: msg }),
            }).catch(() => null);
          }}
          onClose={() => setAskOpen(false)}
        />
      )}
    </>
  );
}
