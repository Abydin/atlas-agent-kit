"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { subtaskProgress, type Subtask } from "../lib/subtaskProgress";
import { AskPanel } from "./AskPanel";

/* ---- canonical project list ----------------------------------------------- */
export const PROJECTS = [
  "atlas-agent-kit",
  "example-app",
  "example-api",
] as const;
export type ProjectSlug = (typeof PROJECTS)[number] | (string & {});

/* ---- types ---------------------------------------------------------------- */
type ColId = "todo" | "in-progress" | "done" | "blocked" | "cancelled";
type FilterId = "all" | "atlas" | "hephaestus" | "build" | "research";
type PageTab = "tasks" | "gaps";

interface Task {
  id: string;
  agent: string;
  agentColor: string;
  project: string;
  desc: string;
  col: ColId;
  progress: number;
  notes?: string;
  subtasks?: Subtask[];
  createdAt?: string;
  updatedAt?: string;
}

interface Gap {
  id: string;
  project: string;
  area?: string;
  gap?: string;
  title?: string;
  type?: string;
  category?: string;
  severity: "critical" | "high" | "med" | "low";
  status: string;
  relatedTask?: string | null;
  task?: string | null;
  notes?: string;
  description?: string;
  createdAt?: string;
  updatedAt?: string;
  discoveredAt?: string;
  resolvedAt?: string | null;
}

/* ---- column meta ---------------------------------------------------------- */
const COLS: { id: ColId; label: string; dotColor: string }[] = [
  { id: "todo",        label: "To Do",       dotColor: "var(--muted)"  },
  { id: "in-progress", label: "In Progress",  dotColor: "#22d3ee"      },
  { id: "done",        label: "Done",         dotColor: "#4ade80"      },
  { id: "blocked",     label: "Blocked",      dotColor: "#fbbf24"      },
];

const FILTERS: { id: FilterId; label: string }[] = [
  { id: "all",         label: "All"         },
  { id: "atlas",       label: "Atlas"       },
  { id: "hephaestus",  label: "Hephaestus"  },
  { id: "build",       label: "Build"       },
  { id: "research",    label: "Research"    },
];

/* ---- severity config ------------------------------------------------------ */
const SEVERITY_ORDER: Gap["severity"][] = ["critical", "high", "med", "low"];
const SEVERITY_COLOR: Record<Gap["severity"], string> = {
  critical: "#ef4444",
  high:     "#f97316",
  med:      "#fbbf24",
  low:      "#6b7280",
};

/* ---- gap status grouping -------------------------------------------------- */
const OPEN_STATUSES = new Set([
  "open", "decision-pending", "research", "vision",
]);
const RESOLVED_STATUSES = new Set([
  "resolved", "resolved-pending-review", "closed",
]);

function gapStatusGroup(status: string): "open" | "resolved" | "other" {
  if (OPEN_STATUSES.has(status)) return "open";
  if (RESOLVED_STATUSES.has(status)) return "resolved";
  return "other";
}

function matchesFilter(task: Task, filter: FilterId): boolean {
  if (filter === "all") return true;
  if (filter === "atlas") return task.agent === "atlas";
  if (filter === "hephaestus") return task.agent === "hephaestus";
  if (filter === "build") return task.project === "atlas-agent-kit";
  if (filter === "research") return task.agent === "hermes";
  return true;
}

function matchesProject(project: string, projectFilter: string): boolean {
  return projectFilter === "all" || project === projectFilter;
}

function initials(name: string): string {
  return name.slice(0, 2).toUpperCase();
}

/* ---- pane drawer ---------------------------------------------------------- */
function PaneDrawer({
  task,
  projectLabel,
  onClose,
}: {
  task: Task;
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
    } catch {
      // silently ignore
    }
  }, [task.agent]);

  useEffect(() => {
    fetchPane();
    const id = setInterval(fetchPane, 2500);
    return () => clearInterval(id);
  }, [fetchPane]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [lines]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-end"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />

      <div
        className="relative z-10 flex flex-col border-l border-t border-[var(--line)] bg-[var(--bg)] rounded-tl-2xl"
        style={{ width: "min(640px, 100vw)", height: "80vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-[var(--line)] shrink-0">
          <span
            className="grid place-items-center rounded-full text-[0.55rem] font-bold shrink-0"
            style={{
              width: 30,
              height: 30,
              background: `${task.agentColor}22`,
              border: `1.5px solid ${task.agentColor}`,
              color: task.agentColor,
            }}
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
              {busy && (
                <span
                  className="inline-block rounded-full animate-pulse"
                  style={{ width: 7, height: 7, background: "#22d3ee" }}
                />
              )}
              <span
                className="text-[10px] font-mono font-bold"
                style={{ color: busy ? "#22d3ee" : "#4ade80" }}
              >
                {busy ? "WORKING" : "IDLE"}
              </span>
            </span>
          ) : (
            <span className="text-[10px] font-mono text-[var(--muted)]">SESSION OFFLINE</span>
          )}

          <button
            onClick={onClose}
            className="text-[var(--muted)] hover:text-[var(--text)] text-lg leading-none ml-2 transition-colors"
          >
            ✕
          </button>
        </div>

        <div className="px-4 py-2.5 border-b border-[var(--line)] shrink-0 bg-white/[0.02]">
          <p className="text-[11.5px] text-[var(--muted)] leading-snug">{task.desc}</p>
          {task.notes && (
            <p className="mt-1 text-[10.5px] text-[var(--muted)] opacity-60">{task.notes}</p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 font-mono text-[11px] text-zinc-400 leading-relaxed">
          {alive === false ? (
            <div className="flex flex-col items-center justify-center h-full gap-3 text-center">
              <span className="text-3xl">⚡</span>
              <p className="text-[var(--muted)] text-xs">
                {task.agent}&apos;s session is not running.
              </p>
              <p className="text-zinc-600 text-[10.5px]">
                Start with: <code className="text-[var(--accent)]">tmux new -s agent-{task.agent}</code>
              </p>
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
                  <div
                    key={i}
                    className="whitespace-pre-wrap break-all"
                    style={{
                      color: isUser    ? "#22d3ee"
                           : isAtlas   ? "var(--text)"
                           : isSpinner ? "var(--muted)"
                           : "rgb(113 113 122)",
                      opacity: isSpinner ? 0.5 : 1,
                    }}
                  >
                    {line}
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </>
          )}
        </div>

        <div className="px-4 py-2 border-t border-[var(--line)] shrink-0 flex items-center justify-between">
          <span className="text-[10px] text-[var(--muted)]">
            {lines.length} lines · refreshes every 2.5s
          </span>
          <button
            onClick={fetchPane}
            className="text-[10px] text-[var(--accent)] hover:opacity-70 transition-opacity"
          >
            ↻ refresh
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---- add-task form -------------------------------------------------------- */
function AddTaskForm({ onAdd }: { onAdd: (desc: string, agent: string) => void }) {
  const [open, setOpen] = useState(false);
  const [desc, setDesc] = useState("");
  const [agent, setAgent] = useState("hephaestus");
  const descRef = useRef<HTMLInputElement>(null);

  const AGENTS = [
    "hephaestus", "hermes", "athena", "aphrodite", "apollo",
    "hestia", "mnemosyne", "phobos", "ares", "pheme",
  ];

  function submit() {
    const trimmed = desc.trim();
    if (!trimmed) return;
    onAdd(trimmed, agent);
    setDesc("");
    setOpen(false);
  }

  useEffect(() => {
    if (open) descRef.current?.focus();
  }, [open]);

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="mt-2 w-full flex items-center gap-2 px-3 py-2 rounded-lg border border-dashed border-[var(--line)] text-[var(--muted)] text-xs hover:text-[var(--text)] hover:border-[var(--accent)] transition-colors"
      >
        <span className="text-base leading-none">+</span>
        <span>Add task</span>
      </button>
    );
  }

  return (
    <div className="mt-2 glass border border-[var(--accent)] rounded-xl p-3 flex flex-col gap-2">
      <input
        ref={descRef}
        value={desc}
        onChange={(e) => setDesc(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
          if (e.key === "Escape") { setOpen(false); setDesc(""); }
        }}
        placeholder="Task description…"
        className="bg-transparent text-xs text-[var(--text)] placeholder-[var(--muted)] outline-none"
      />
      <div className="flex items-center gap-2">
        <select
          value={agent}
          onChange={(e) => setAgent(e.target.value)}
          className="flex-1 bg-transparent text-[10px] text-[var(--muted)] outline-none border border-[var(--line)] rounded px-2 py-1 capitalize"
        >
          {AGENTS.map((g) => (
            <option key={g} value={g} className="bg-zinc-900 capitalize">{g}</option>
          ))}
        </select>
        <button
          onClick={submit}
          className="text-[0.6rem] text-[var(--accent)] font-display tracking-wide hover:opacity-70 transition-opacity"
        >
          ADD
        </button>
        <button
          onClick={() => { setOpen(false); setDesc(""); }}
          className="text-[0.6rem] text-[var(--muted)] hover:opacity-70 transition-opacity"
        >
          CANCEL
        </button>
      </div>
    </div>
  );
}

/* ---- agent color lookup ----------------------------------------------------- */
const AGENT_COLORS: Record<string, string> = {
  atlas: "#52cdec", hephaestus: "#fb923c", hermes: "#fbbf24",
  athena: "#818cf8", aphrodite: "#f472b6", apollo: "#38bdf8",
  hestia: "#4ade80", mnemosyne: "#a78bfa", phobos: "#f87171",
  ares: "#ef4444", pheme: "#e879f9", plutus: "#facc15",
  auxesis: "#34d399", calliope: "#c084fc",
};

/* ---- task card ------------------------------------------------------------ */
function TaskCard({
  task,
  projectLabel,
  onDragStart,
  onWatch,
  onAsk,
  onOpenDetail,
}: {
  task: Task;
  projectLabel: string;
  onDragStart: (e: React.DragEvent, taskId: string, fromCol: ColId) => void;
  onWatch: (task: Task) => void;
  onAsk: (task: Task) => void;
  onOpenDetail: (task: Task) => void;
}) {
  const isInProgress = task.col === "in-progress";
  const subtasks = task.subtasks ?? [];
  const hasSubtasks = subtasks.length > 0;
  const doneCount = subtasks.filter((s) => s.done).length;
  const isDone = task.col === "done";
  const pct = isDone ? 100 : subtaskProgress(task.progress, task.subtasks);
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      draggable
      onDragStart={(e) => onDragStart(e, task.id, task.col)}
      onClick={() => onOpenDetail(task)}
      className="glass border border-[var(--line)] rounded-xl p-3 mb-2 cursor-pointer select-none hover:border-[var(--accent)]/40 transition-colors"
      style={{ borderLeft: `3px solid ${task.agentColor}` }}
    >
      <div className="flex items-center gap-2 mb-2">
        <span
          className="grid place-items-center rounded-full text-[0.55rem] font-bold shrink-0"
          style={{
            width: 28,
            height: 28,
            background: `${task.agentColor}22`,
            border: `1.5px solid ${task.agentColor}`,
            color: task.agentColor,
          }}
        >
          {initials(task.agent)}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5">
            <p className="text-[13px] text-[var(--text)] leading-none truncate capitalize">{task.agent}</p>
            <span className="font-mono text-[8px] text-zinc-600 shrink-0">{task.id}</span>
          </div>
          <p
            className="font-mono truncate mt-0.5"
            style={{ fontSize: "8.5px", color: "var(--accent)", letterSpacing: "0.04em" }}
          >
            {projectLabel}
          </p>
        </div>

        {hasSubtasks && (
          <span
            className="text-[8px] font-mono border border-[var(--line)] rounded px-1 py-0.5 text-[var(--muted)] shrink-0"
            title={`${doneCount} of ${subtasks.length} subtasks done`}
          >
            {doneCount}/{subtasks.length}
          </span>
        )}

        {isInProgress && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onWatch(task); }}
            className="text-[8px] text-[var(--muted)] font-mono border border-[var(--line)] rounded px-1 py-0.5 hover:text-[var(--accent)] hover:border-[var(--accent)]/40 transition-colors shrink-0"
            title="Watch live session pane"
          >
            LIVE
          </button>
        )}

        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onAsk(task); }}
          className="text-[8px] text-[var(--muted)] font-mono border border-[var(--line)] rounded px-1 py-0.5 hover:text-[var(--accent)] hover:border-[var(--accent)]/40 transition-colors shrink-0"
          title="Ask about this task"
        >
          ASK
        </button>

        <span
          className={isInProgress ? "ping" : ""}
          style={{
            display: "inline-block",
            width: 7,
            height: 7,
            borderRadius: "50%",
            background:
              task.col === "done"          ? "#4ade80"
              : task.col === "in-progress" ? "#22d3ee"
              : task.col === "blocked"     ? "#fbbf24"
              : task.col === "cancelled"   ? "#6b7280"
              : "var(--muted)",
            flexShrink: 0,
          }}
        />
      </div>

      <p
        className="text-[var(--muted)] mb-2"
        style={{
          fontSize: "11.5px",
          lineHeight: 1.4,
          display: "-webkit-box",
          WebkitLineClamp: 3,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
        }}
      >
        {task.desc}
      </p>

      <div className="flex items-center gap-2">
        <div className="flex-1 rounded-full overflow-hidden" style={{ height: 4, background: "var(--line)" }}>
          <div
            className="h-full rounded-full transition-all"
            style={{
              width: `${pct}%`,
              background:
                pct === 100 ? "#4ade80"
                : task.col === "blocked" ? "#fbbf24"
                : "var(--accent)",
            }}
          />
        </div>
        <span className="font-mono text-[var(--muted)]" style={{ fontSize: "9px" }}>
          {pct}%
        </span>
      </div>

      {hasSubtasks && expanded && (
        <div className="mt-2.5 pt-2.5 border-t border-[var(--line)] flex flex-col gap-1.5">
          {subtasks.map((s) => {
            const color = AGENT_COLORS[s.agent] ?? "#888";
            return (
              <div key={s.n} className="flex items-start gap-2">
                <span
                  className="font-mono text-[var(--muted)] shrink-0 mt-0.5"
                  style={{ fontSize: "8.5px", width: 12, textAlign: "right" }}
                >
                  {s.n}
                </span>
                <span
                  className="grid place-items-center rounded-full font-bold shrink-0 mt-0.5"
                  style={{
                    width: 16,
                    height: 16,
                    fontSize: "6.5px",
                    background: `${color}22`,
                    border: `1px solid ${color}`,
                    color,
                  }}
                  title={s.agent}
                >
                  {initials(s.agent)}
                </span>
                <p
                  className="flex-1 leading-snug"
                  style={{
                    fontSize: "10.5px",
                    color: s.done ? "var(--muted)" : "var(--text)",
                    textDecoration: s.done ? "line-through" : "none",
                    opacity: s.done ? 0.6 : 1,
                  }}
                >
                  {s.desc}
                </p>
                <span
                  className="shrink-0 mt-1"
                  title={s.done ? "done" : "pending"}
                  style={{
                    display: "inline-block",
                    width: 6,
                    height: 6,
                    borderRadius: "50%",
                    background: s.done ? "#4ade80" : "var(--muted)",
                  }}
                />
              </div>
            );
          })}
        </div>
      )}

      <p className="mt-1.5 text-[9px] text-zinc-700">click to view detail →</p>
    </div>
  );
}

/* ---- gap card ------------------------------------------------------------- */
function GapCard({ gap }: { gap: Gap }) {
  const severityColor = SEVERITY_COLOR[gap.severity] ?? "#6b7280";
  const label = gap.title ?? gap.gap ?? gap.area ?? gap.id;
  const subLabel = gap.area ?? gap.category ?? "";
  const isResolved = gapStatusGroup(gap.status) !== "open";

  return (
    <div
      className="glass border border-[var(--line)] rounded-xl p-3 mb-2"
      style={{ borderLeft: `3px solid ${severityColor}`, opacity: isResolved ? 0.65 : 1 }}
    >
      <div className="flex items-start gap-2 mb-1.5">
        <span
          className="font-mono text-[8px] font-bold shrink-0 mt-0.5 px-1 py-0.5 rounded"
          style={{ color: severityColor, background: `${severityColor}18`, border: `1px solid ${severityColor}44` }}
        >
          {gap.severity.toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <p
            className="text-[11.5px] text-[var(--text)] leading-snug"
            style={{ textDecoration: isResolved ? "line-through" : "none", opacity: isResolved ? 0.7 : 1 }}
          >
            {label}
          </p>
          {subLabel && (
            <p className="font-mono text-[8.5px] text-[var(--accent)] mt-0.5">{subLabel}</p>
          )}
        </div>
        <span
          className="font-mono text-[8px] border border-[var(--line)] rounded px-1 py-0.5 shrink-0"
          style={{ color: "var(--muted)" }}
        >
          {gap.status}
        </span>
      </div>

      {(gap.notes || gap.description) && (
        <p
          className="text-[10.5px] text-[var(--muted)] leading-snug mt-1"
          style={{
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          {gap.notes || gap.description}
        </p>
      )}

      <div className="flex items-center gap-2 mt-1.5">
        <span className="font-mono text-[8px] text-zinc-600">{gap.id}</span>
        {(gap.relatedTask ?? gap.task) && (
          <span className="font-mono text-[8px] text-[var(--accent)]">
            → {gap.relatedTask ?? gap.task}
          </span>
        )}
      </div>
    </div>
  );
}

/* ---- gaps panel ----------------------------------------------------------- */
function GapsPanel({ gaps }: { gaps: Gap[] }) {
  const openGaps = gaps.filter((g) => gapStatusGroup(g.status) === "open");
  const resolvedGaps = gaps.filter((g) => gapStatusGroup(g.status) !== "open");

  function renderGroup(title: string, items: Gap[], accentColor: string) {
    if (items.length === 0) return null;
    // sort by severity
    const sorted = [...items].sort(
      (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)
    );
    return (
      <div className="mb-6">
        <div className="flex items-center gap-2 mb-3">
          <span className="rounded-full shrink-0" style={{ width: 6, height: 6, background: accentColor }} />
          <span className="font-bold tracking-wide text-[12px] text-[var(--text)]">{title}</span>
          <span className="ml-auto font-mono text-[10px] text-[var(--muted)]">{items.length}</span>
        </div>
        <div>
          {sorted.map((g) => <GapCard key={g.id} gap={g} />)}
        </div>
      </div>
    );
  }

  if (gaps.length === 0) {
    return (
      <div className="flex items-center justify-center py-16 text-[var(--muted)] text-sm">
        No gaps match the current filter.
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      <div>
        {renderGroup("Open", openGaps, "#f97316")}
      </div>
      <div>
        {renderGroup("Resolved / Closed", resolvedGaps, "#4ade80")}
      </div>
    </div>
  );
}

/* ---- column --------------------------------------------------------------- */
function KanbanColumn({
  col,
  tasks,
  onDragStart,
  onDrop,
  onAddTask,
  onWatchTask,
  onAskTask,
  onOpenDetail,
  resolveProject,
}: {
  col: (typeof COLS)[number];
  tasks: Task[];
  onDragStart: (e: React.DragEvent, taskId: string, fromCol: ColId) => void;
  onDrop: (colId: ColId) => void;
  onAddTask?: (desc: string, agent: string) => void;
  onWatchTask: (task: Task) => void;
  onAskTask: (task: Task) => void;
  onOpenDetail: (task: Task) => void;
  resolveProject: (slug: string) => string;
}) {
  const [over, setOver] = useState(false);

  return (
    <div
      className={`min-h-[400px] flex flex-col rounded-xl p-3 transition-colors ${
        over ? "border border-[var(--accent)] bg-[var(--accent)]/5" : "glass"
      }`}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onDrop(col.id); }}
    >
      <div className="flex items-center gap-2 mb-3">
        <span className="rounded-full shrink-0" style={{ width: 6, height: 6, background: col.dotColor }} />
        <span className="font-bold tracking-wide" style={{ fontSize: "12px", color: "var(--text)" }}>
          {col.label}
        </span>
        <span className="ml-auto font-mono" style={{ fontSize: "10px", color: "var(--muted)" }}>
          {tasks.length}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto">
        {tasks.length === 0 ? (
          <div className="border border-dashed border-[var(--line)] rounded-lg py-4">
            <p className="readout text-center" style={{ fontSize: "11px" }}>- none -</p>
          </div>
        ) : (
          tasks.map((t) => (
            <TaskCard key={t.id} task={t} projectLabel={resolveProject(t.project)} onDragStart={onDragStart} onWatch={onWatchTask} onAsk={onAskTask} onOpenDetail={onOpenDetail} />
          ))
        )}
      </div>

      {onAddTask && <AddTaskForm onAdd={onAddTask} />}
    </div>
  );
}

/* ---- main view ------------------------------------------------------------ */
export function InFlightView({ onSelectTask }: { onSelectTask?: (task: Task, projectLabel: string) => void }) {
  const [pageTab, setPageTab] = useState<PageTab>("tasks");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [archivedTasks, setArchivedTasks] = useState<Task[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [gaps, setGaps] = useState<Gap[]>([]);
  const [filter, setFilter] = useState<FilterId>("all");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [loading, setLoading] = useState(true);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [askTarget, setAskTarget] = useState<Task | null>(null);
  const dragRef = useRef<{ taskId: string; fromCol: ColId } | null>(null);
  const [projectNames, setProjectNames] = useState<Record<string, string>>({});

  const fetchTasks = useCallback(async () => {
    try {
      const r = await fetch("/api/tasks");
      if (r.ok) {
        const d = await r.json();
        setTasks(d.tasks ?? []);
      }
    } catch {
      // offline fallback: keep current
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchArchived = useCallback(async () => {
    try {
      const r = await fetch("/api/tasks?archived=1");
      if (r.ok) {
        const d = await r.json();
        setArchivedTasks(d.tasks ?? []);
      }
    } catch {
      // offline
    }
  }, []);

  const fetchGaps = useCallback(async () => {
    try {
      const r = await fetch("/api/gaps");
      if (r.ok) {
        const d = await r.json();
        setGaps(d.gaps ?? []);
      }
    } catch {
      // offline
    }
  }, []);

  useEffect(() => {
    fetchTasks();
    fetchGaps();
    const id = setInterval(fetchTasks, 5000);
    return () => clearInterval(id);
  }, [fetchTasks, fetchGaps]);

  useEffect(() => {
    fetch("/api/projects")
      .then((r) => r.json())
      .then((d) => {
        const map: Record<string, string> = {};
        for (const p of d.projects ?? []) {
          if (p.slug) map[p.slug] = p.name;
        }
        setProjectNames(map);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (showArchived) fetchArchived();
  }, [showArchived, fetchArchived]);

  async function handleDrop(toCol: ColId) {
    if (!dragRef.current) return;
    const { taskId } = dragRef.current;
    dragRef.current = null;

    setTasks((prev) =>
      prev.map((t) =>
        t.id === taskId
          ? { ...t, col: toCol, progress: toCol === "done" ? 100 : t.progress }
          : t
      )
    );

    try {
      await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: taskId,
          col: toCol,
          progress: toCol === "done" ? 100 : undefined,
        }),
      });
    } catch {
      // silent
    }
  }

  async function handleAddTask(desc: string, agent: string) {
    const agentColor = AGENT_COLORS[agent] ?? "#888";
    const optimistic: Task = {
      id: `tmp-${Date.now()}`,
      agent,
      agentColor,
      project: "atlas-agent-kit",
      desc,
      col: "todo",
      progress: 0,
    };
    setTasks((prev) => [...prev, optimistic]);

    try {
      const r = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent, agentColor, desc, col: "todo", progress: 0 }),
      });
      if (r.ok) {
        const real = await r.json();
        setTasks((prev) => prev.map((t) => (t.id === optimistic.id ? real : t)));
      }
    } catch {
      // silent
    }
  }

  function resolveProject(slug: string): string {
    return projectNames[slug] ?? slug;
  }

  const filteredTasks = tasks.filter((t) =>
    matchesFilter(t, filter) && matchesProject(t.project, projectFilter)
  );

  const filteredGaps = gaps.filter((g) =>
    matchesProject(g.project, projectFilter)
  );

  const inProgressCount = tasks.filter((t) => t.col === "in-progress").length;

  return (
    <>
      <div className="p-6 max-w-[1400px] mx-auto">
        {/* page header */}
        <div className="mb-4 flex items-end justify-between gap-4">
          <div>
            <h1 className="font-display tracking-widest text-sm text-[var(--text)] mb-0.5">IN-FLIGHT TASKS</h1>
            <p className="readout">
              {loading
                ? "loading…"
                : `${tasks.length} tasks · ${inProgressCount} in progress · ${gaps.length} gaps`}
            </p>
          </div>
          {inProgressCount > 0 && (
            <span
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-mono font-bold animate-pulse"
              style={{ background: "rgba(34,211,238,0.12)", color: "#22d3ee", border: "1px solid rgba(34,211,238,0.25)" }}
            >
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-current" />
              {inProgressCount} ACTIVE
            </span>
          )}
        </div>

        {/* Tasks | Gaps tab toggle */}
        <div className="flex items-center gap-1 mb-5 p-0.5 rounded-lg border border-[var(--line)] w-fit bg-[var(--bg)]">
          {(["tasks", "gaps"] as PageTab[]).map((tab) => (
            <button
              key={tab}
              onClick={() => setPageTab(tab)}
              className={`px-4 py-1.5 rounded-md text-xs font-display tracking-wide transition-all ${
                pageTab === tab
                  ? "bg-[var(--accent)] text-[var(--bg)]"
                  : "text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              {tab === "tasks" ? "Tasks" : `Gaps${gaps.length ? ` (${gaps.length})` : ""}`}
            </button>
          ))}
        </div>

        {/* project filter - applies to both tabs */}
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <span className="text-[10px] font-mono text-[var(--muted)] tracking-widest">PROJECT</span>
          <select
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            className="bg-transparent text-[11px] text-[var(--text)] border border-[var(--line)] rounded px-2 py-1 outline-none hover:border-[var(--accent)] transition-colors"
          >
            <option value="all" className="bg-zinc-900">All projects</option>
            {PROJECTS.map((slug) => (
              <option key={slug} value={slug} className="bg-zinc-900">
                {projectNames[slug] ?? slug}
              </option>
            ))}
          </select>
          {projectFilter !== "all" && (
            <button
              onClick={() => setProjectFilter("all")}
              className="text-[10px] text-[var(--muted)] hover:text-[var(--text)] transition-colors"
            >
              ✕ clear
            </button>
          )}
        </div>

        {/* Tasks tab */}
        {pageTab === "tasks" && (
          <>
            {/* agent/category filter chips */}
            <div className="flex flex-wrap gap-2 mb-6">
              {FILTERS.map((f) => {
                const active = filter === f.id;
                return (
                  <button
                    key={f.id}
                    onClick={() => setFilter(f.id)}
                    className={`px-3 py-1 rounded-full text-xs font-display tracking-wide transition-all ${
                      active
                        ? "bg-[var(--accent)] text-[var(--bg)]"
                        : "text-[var(--muted)] border border-[var(--line)] hover:text-[var(--text)] hover:border-[var(--line-strong)]"
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>

            {/* board */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
              {COLS.map((col) => (
                <KanbanColumn
                  key={col.id}
                  col={col}
                  tasks={filteredTasks.filter((t) => t.col === col.id)}
                  onDragStart={(e, taskId, fromCol) => { dragRef.current = { taskId, fromCol }; void e; }}
                  onDrop={handleDrop}
                  onAddTask={col.id === "todo" ? handleAddTask : undefined}
                  onWatchTask={setSelectedTask}
                  onAskTask={setAskTarget}
                  onOpenDetail={(task) => onSelectTask ? onSelectTask(task, resolveProject(task.project)) : setSelectedTask(task)}
                  resolveProject={resolveProject}
                />
              ))}
            </div>

            {/* archive toggle */}
            <div className="mt-6 pt-4 border-t border-[var(--line)]">
              <button
                onClick={() => setShowArchived((v) => !v)}
                className="text-[11px] text-[var(--muted)] hover:text-[var(--text)] transition-colors font-mono"
              >
                {showArchived ? "▾ hide archived" : `▸ show archived tasks${archivedTasks.length ? ` (${archivedTasks.length})` : ""}`}
              </button>

              {showArchived && (
                <div className="mt-3">
                  {(() => {
                    const filteredArchived = archivedTasks.filter((t) =>
                      matchesProject(t.project, projectFilter)
                    );
                    return filteredArchived.length === 0 ? (
                      <p className="text-[11px] text-[var(--muted)]">
                        {archivedTasks.length === 0
                          ? "No archived tasks yet."
                          : "No archived tasks match the current project filter."}
                      </p>
                    ) : (
                      <div className="glass rounded-xl p-3">
                        <div className="flex items-center gap-2 mb-3">
                          <span className="rounded-full shrink-0" style={{ width: 6, height: 6, background: "#6b7280" }} />
                          <span className="font-bold tracking-wide text-[12px] text-[var(--muted)]">Archived</span>
                          <span className="ml-auto font-mono text-[10px] text-[var(--muted)]">{filteredArchived.length}</span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
                          {filteredArchived.map((t) => (
                            <TaskCard
                              key={t.id}
                              task={t}
                              projectLabel={resolveProject(t.project)}
                              onDragStart={() => {}}
                              onWatch={() => {}}
                              onAsk={setAskTarget}
                              onOpenDetail={(task) => onSelectTask ? onSelectTask(task, resolveProject(task.project)) : setSelectedTask(task)}
                            />
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          </>
        )}

        {/* Gaps tab */}
        {pageTab === "gaps" && (
          <GapsPanel gaps={filteredGaps} />
        )}
      </div>

      {/* live pane drawer */}
      {selectedTask && (
        <PaneDrawer task={selectedTask} projectLabel={resolveProject(selectedTask.project)} onClose={() => setSelectedTask(null)} />
      )}

      {/* ask panel */}
      {askTarget && (
        <AskPanel
          entityType="task"
          entityId={askTarget.id}
          entityLabel={askTarget.desc}
          accentColor={askTarget.agentColor}
          escalateAgent={askTarget.agent}
          onEscalate={(agent, question) => {
            const msg = `Regarding task ${askTarget.id}: ${question}`;
            fetch("/api/chat/send", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ agent, message: msg }),
            }).catch(() => null);
          }}
          onClose={() => setAskTarget(null)}
        />
      )}
    </>
  );
}
