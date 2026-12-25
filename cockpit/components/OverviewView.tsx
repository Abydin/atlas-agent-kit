"use client";
import { useEffect, useState } from "react";
import type { Agent } from "@/lib/pantheon";
import { useAgentProjects } from "@/lib/clientHooks";

// ---------------------------------------------------------------------------
// Machine Health types + hook (mirrors GlobalHeader pattern)
// ---------------------------------------------------------------------------
type MachineState = "ok" | "warn" | "critical" | "unreachable" | "stale";

interface MachineMetrics {
  pressure_level?: number | null;
  swapfile_count?: number | null;
  swap_used_mb?: number | null;
  swap_total_mb?: number | null;
  mem_free_pct?: number | null;
  mem_total_gb?: number | null;
  load1?: number | null;
  load5?: number | null;
  load15?: number | null;
  ncpu?: number | null;
  swapouts_60s?: number | null;
  thrashing_detected?: number | null;
  compressor_pages_pct?: number | null;
  disk_free_pct?: number | null;
  atlas_procs?: Array<{ pid: number; rss_mb: number | null; name: string }>;
}

interface MachineHostSnapshot {
  state: MachineState;
  checkedAt?: string;
  metrics?: MachineMetrics;
  reasons?: string[];
  reason?: string;
}

interface HistoryRow {
  ts: string;
  host: "home" | "remote";
  state: string;
  mem_free_pct: number | null;
  swapfile_count: number | null;
  swap_used_mb: number | null;
  pressure_level: number | null;
  load1: number | null;
}

interface MachineHealthData {
  stale: boolean;
  updatedAt: string | null;
  hosts?: { home?: MachineHostSnapshot; remote?: MachineHostSnapshot };
  history?: HistoryRow[];
}

function useMachineHealth() {
  const [data, setData] = useState<MachineHealthData | null>(null);
  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const r = await fetch("/api/machine-health");
        if (r.ok && alive) setData(await r.json());
      } catch {}
    }
    poll();
    const id = setInterval(() => { if (alive) poll(); }, 15000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return data;
}

// ---------------------------------------------------------------------------
// HealthSparkline - driven from real history data (NOT the decorative Sparkline)
// ---------------------------------------------------------------------------
function HealthSparkline({
  values,
  color,
}: {
  values: (number | null)[];
  color: string;
}) {
  const valid = values.filter((v): v is number => v !== null && v !== undefined);
  if (valid.length === 0) {
    return <span className="text-[0.6rem] text-zinc-600">no data</span>;
  }
  const max = Math.max(...valid, 1);
  return (
    <div className="flex items-end gap-[2px]" style={{ height: 20 }}>
      {valid.slice(-16).map((v, i) => (
        <div
          key={i}
          className="w-[3px] rounded-sm"
          style={{
            height: `${Math.max(4, (v / max) * 100)}%`,
            background: color,
            opacity: 0.55 + (i / Math.max(valid.slice(-16).length - 1, 1)) * 0.45,
          }}
        />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// MachineHealthCard
// ---------------------------------------------------------------------------
const STATE_COLOR: Record<MachineState, string> = {
  ok:          "#34d399",
  warn:        "#f59e0b",
  critical:    "#ef4444",
  unreachable: "#71717a",
  stale:       "#71717a",
};

function StatRow({
  label,
  value,
  color,
}: {
  label: string;
  value: string | null | undefined;
  color?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[0.65rem] text-zinc-500 shrink-0">{label}</span>
      <span
        className="font-mono text-[0.7rem] text-right"
        style={{ color: color ?? "var(--text)" }}
      >
        {value ?? "-"}
      </span>
    </div>
  );
}

function HostPanel({
  name,
  snapshot,
  history,
}: {
  name: string;
  snapshot: MachineHostSnapshot | undefined;
  history: HistoryRow[];
}) {
  const state = snapshot?.state ?? "stale";
  const stateColor = STATE_COLOR[state] ?? "#71717a";
  const m = snapshot?.metrics;

  // History sparkline data for this host (mem_free_pct)
  const hostHistory = history
    .filter((r) => r.host === name)
    .slice(-24)
    .map((r) => r.mem_free_pct);

  if (state === "unreachable" || state === "stale") {
    return (
      <div
        className="flex flex-col gap-1.5 rounded-lg p-3"
        style={{
          background: "rgba(255,255,255,0.02)",
          border: "1px solid var(--line)",
          borderLeftColor: stateColor,
          borderLeftWidth: 2,
        }}
      >
        <div className="flex items-center gap-2">
          <span
            className="h-[6px] w-[6px] shrink-0 rounded-full"
            style={{ background: stateColor }}
          />
          <span className="font-mono text-[0.7rem] font-semibold uppercase tracking-wide" style={{ color: stateColor }}>
            {name}
          </span>
          <span className="ml-auto font-mono text-[0.65rem] uppercase" style={{ color: stateColor }}>
            {state}
          </span>
        </div>
        <div className="text-[0.65rem] text-zinc-600">
          {snapshot?.reason ?? "No data"}
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col gap-2 rounded-lg p-3"
      style={{
        background: "rgba(255,255,255,0.02)",
        border: "1px solid var(--line)",
        borderLeftColor: stateColor,
        borderLeftWidth: 2,
      }}
    >
      {/* Host header */}
      <div className="flex items-center gap-2">
        <span
          className="h-[6px] w-[6px] shrink-0 rounded-full"
          style={{ background: stateColor }}
        />
        <span
          className="font-mono text-[0.7rem] font-semibold uppercase tracking-wide"
          style={{ color: stateColor }}
        >
          {name}
        </span>
        <span
          className="ml-auto font-mono text-[0.65rem] font-bold uppercase"
          style={{ color: stateColor }}
        >
          {state}
        </span>
      </div>

      {/* Reasons */}
      {snapshot?.reasons && snapshot.reasons.length > 0 && (
        <div className="flex flex-col gap-0.5">
          {snapshot.reasons.map((r, i) => (
            <div key={i} className="text-[0.63rem] text-amber-400 leading-snug">
              {r}
            </div>
          ))}
        </div>
      )}

      {/* Key metrics */}
      {m && (
        <div className="flex flex-col gap-1">
          <StatRow
            label="mem free"
            value={m.mem_free_pct != null ? `${m.mem_free_pct}%` : null}
            color={
              m.mem_free_pct != null && m.mem_free_pct <= 8
                ? "#ef4444"
                : m.mem_free_pct != null && m.mem_free_pct <= 20
                ? "#f59e0b"
                : undefined
            }
          />
          <StatRow
            label="swapfiles"
            value={m.swapfile_count != null ? String(m.swapfile_count) : null}
            color={
              m.swapfile_count != null && m.swapfile_count >= 8
                ? "#ef4444"
                : m.swapfile_count != null && m.swapfile_count >= 3
                ? "#f59e0b"
                : undefined
            }
          />
          <StatRow
            label="swap used"
            value={
              m.swap_used_mb != null
                ? `${(m.swap_used_mb / 1024).toFixed(1)}GB`
                : null
            }
            color={
              m.swap_used_mb != null && m.swap_used_mb >= 4096
                ? "#ef4444"
                : m.swap_used_mb != null && m.swap_used_mb >= 1024
                ? "#f59e0b"
                : undefined
            }
          />
          <StatRow
            label="load avg"
            value={
              m.load1 != null
                ? `${m.load1.toFixed(2)} / ${m.ncpu ?? "?"} cpu`
                : null
            }
          />
          {m.pressure_level != null && (
            <StatRow
              label="pressure lvl"
              value={String(m.pressure_level)}
              color={
                m.pressure_level >= 4
                  ? "#ef4444"
                  : m.pressure_level >= 2
                  ? "#f59e0b"
                  : "#34d399"
              }
            />
          )}
        </div>
      )}

      {/* mem_free_pct sparkline (real history) */}
      {hostHistory.length > 1 && (
        <div className="flex flex-col gap-1">
          <span className="text-[0.58rem] text-zinc-600 uppercase tracking-widest">
            mem free % (last {hostHistory.length} probes)
          </span>
          <HealthSparkline values={hostHistory} color={stateColor} />
        </div>
      )}

      {/* Top-RSS Atlas procs */}
      {m?.atlas_procs && m.atlas_procs.length > 0 && (
        <div className="flex flex-col gap-0.5 mt-0.5">
          <span className="text-[0.58rem] text-zinc-600 uppercase tracking-widest">
            top procs
          </span>
          {m.atlas_procs.slice(0, 4).map((p, i) => (
            <div key={i} className="flex items-center justify-between gap-1">
              <span className="font-mono text-[0.6rem] text-zinc-500 truncate max-w-[120px]">
                {p.name.split("/").slice(-1)[0]}
              </span>
              <span className="font-mono text-[0.6rem] text-zinc-400 shrink-0">
                {p.rss_mb != null ? `${p.rss_mb}MB` : "?"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MachineHealthCard({ health }: { health: MachineHealthData | null }) {
  if (!health) {
    return (
      <div className="glass card flex flex-col gap-3">
        <div className="section-head !mb-0">
          <span className="h-1.5 w-1.5 rounded-full bg-zinc-600 shrink-0" />
          <span className="section-title">Machine Health</span>
        </div>
        <span className="text-[0.72rem] text-zinc-600">loading…</span>
      </div>
    );
  }

  const history = health.history ?? [];
  const hosts = health.hosts ?? {};
  const stale = health.stale;

  // Worst state drives the section dot color
  const homeState  = hosts.home?.state  ?? "stale";
  const remoteState = hosts.remote?.state ?? "stale";
  const rank: Record<MachineState, number> = { critical: 4, warn: 3, unreachable: 2, stale: 1, ok: 0 };
  const worstState: MachineState =
    (rank[homeState] ?? 0) >= (rank[remoteState] ?? 0) ? homeState : remoteState;
  const dotColor = STATE_COLOR[worstState] ?? "#71717a";

  return (
    <div className="glass card flex flex-col gap-4">
      <div className="section-head !mb-0">
        <span
          className="h-1.5 w-1.5 rounded-full shrink-0"
          style={{ background: dotColor }}
        />
        <span className="section-title">Machine Health</span>
        {stale && (
          <span className="readout text-amber-500 !tracking-normal ml-2">STALE</span>
        )}
        <span className="rule" />
        <span className="readout !tracking-normal text-[var(--muted)] normal-case">
          60s cadence · remote 5m · observe-only
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <HostPanel name="home" snapshot={hosts.home} history={history} />
        <HostPanel name="remote" snapshot={hosts.remote} history={history} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
type Lesson = { date: string; task: string; lesson: string };
type AgentLearning = { agent: string; count: number; recentLessons: Lesson[] };

// ---------------------------------------------------------------------------
// Agent supplemental data
// ---------------------------------------------------------------------------
// Description: g.description (from lib/pantheon.loadAgents, sourced live off
// each agent's agents/<agent>/AGENT.md charter) - no separate hardcoded blurb
// here anymore (g-023: the old AGENT_DESC map drifted from the real charters).
//
// Project: useAgentProjects() (lib/clientHooks) derives it from real task
// assignment instead of a static guess (g-023: the old AGENT_PROJECT map had
// no real source and could not update).

// ---------------------------------------------------------------------------
// Transcript polling hook (mirrors GlobalHeader pattern)
// ---------------------------------------------------------------------------
interface TranscriptState {
  busy: boolean;
  last_agent?: string;
}

function useTranscriptBrief(intervalMs: number): TranscriptState {
  const [data, setData] = useState<TranscriptState>({ busy: false });
  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const r = await fetch("/api/chat/transcript");
        if (r.ok) {
          const d = await r.json();
          setData({ busy: d.busy ?? false, last_agent: d.last_agent });
        }
      } catch {}
    }
    poll();
    const id = setInterval(() => { if (alive) poll(); }, intervalMs);
    return () => { alive = false; clearInterval(id); };
  }, [intervalMs]);
  return data;
}

// ---------------------------------------------------------------------------
// Stat tile
// ---------------------------------------------------------------------------
// No sparkline here (g-005): the old one was a charCodeAt(label) hash with no
// backing time-series, so its bars and ▲/▼ delta were decorative fiction.
// None of these stats (agents active, tasks running, memory entries, uptime)
// have a real history series wired up yet - showing the bare current value is
// honest; a fake trend is not.
function StatTile({
  label,
  value,
  tileColor,
  onClick,
}: {
  label: string;
  value: string | number;
  tileColor: string;
  onClick?: () => void;
}) {
  const body = (
    <>
      <div className="readout text-[var(--muted)]">{label}</div>
      <div className="stat-value" style={{ color: tileColor }}>
        {value}
      </div>
    </>
  );

  if (onClick) {
    return (
      <button
        onClick={onClick}
        className="rise glass card flex flex-col gap-2.5 text-left transition-colors hover:bg-white/[0.04] cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60"
      >
        {body}
      </button>
    );
  }

  return <div className="rise glass card flex flex-col gap-2.5">{body}</div>;
}

// ---------------------------------------------------------------------------
// Fleet pulse - t-312: the same union of Path-A (tmux) + Path-B (Agent-tool)
// dispatch activity FleetTree shows, condensed into one glance: how many agents
// are actually running right now, how many tmux shells are up (excluding the
// live `atlas` chat - presence-read only, never touched), and whether the
// closed-loop watchers (reaper/reconciler/unblock/...) are armed.
// ---------------------------------------------------------------------------
interface FleetPulseAgent { status: string }
interface FleetPulseMonitor { label: string; loaded: boolean; state: string }
interface FleetPulseData {
  agents: FleetPulseAgent[];
  shells: { name: string }[];
  monitors: FleetPulseMonitor[];
}

function useFleetPulse() {
  const [data, setData] = useState<FleetPulseData | null>(null);
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch("/api/fleet/tree");
        if (r.ok && alive) setData(await r.json());
      } catch {
        // transient
      }
    };
    poll();
    const id = setInterval(poll, 3000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return data;
}

function FleetPulseTile({ data, onNavigate }: { data: FleetPulseData | null; onNavigate?: (view: string) => void }) {
  const running = (data?.agents ?? []).filter((a) => a.status === "running" || a.status === "dispatched").length;
  const shells = data?.shells.length ?? 0;
  const monitors = data?.monitors ?? [];
  const armedCount = monitors.filter((m) => m.state === "armed").length;
  const offCount = monitors.filter((m) => !m.loaded).length;

  return (
    <button
      onClick={onNavigate ? () => onNavigate("fleet") : undefined}
      className="rise glass card flex flex-col gap-2.5 text-left transition-colors hover:bg-white/[0.04] cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60"
    >
      <div className="readout text-[var(--muted)]">Fleet Pulse</div>
      <div className="flex items-baseline gap-1.5">
        <span className="stat-value" style={{ color: running > 0 ? "#34d399" : "var(--text)" }}>{running}</span>
        <span className="text-[0.7rem] text-[var(--muted)]">agents running</span>
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[0.65rem] text-[var(--muted)]">
        <span>{shells} shell{shells === 1 ? "" : "s"}</span>
        <span className={offCount > 0 ? "text-amber-400" : ""}>
          {armedCount}/{monitors.length || 5} monitors armed
        </span>
      </div>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Needs You card - blocked tasks, stopped services, stale in-progress tasks
// ---------------------------------------------------------------------------
// t-297 (docs/agent-escalation-and-always-on-t297.md §5) - the ESCALATED subset
// of the blocked-on-human prompt store: an agent wedged at a native permission
// prompt the agent->Atlas->the user chain decided needs the human. Distinct from
// `blocked` above (a failed terminal dispatch on the kanban), never merged.
interface BlockedOnHumanItem {
  session: string;
  agent: string;
  taskId: string | null;
  question: string;
  options: string[];
  promptSignature: string;
  firstDetectedAt: string;
  escalatedAt: string;
  escalationReason?: string;
}

interface NeedsYouData {
  blocked: { id: string; agent: string; desc: string }[];
  stoppedServices: { label: string; name: string }[];
  staleInProgress: { id: string; agent: string; desc: string; updatedAt: string }[];
  blockedOnHuman?: BlockedOnHumanItem[];
}

function useNeedsYou() {
  const [data, setData] = useState<NeedsYouData | null>(null);
  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const r = await fetch("/api/overview/needs-you");
        if (r.ok && alive) setData(await r.json());
      } catch {}
    }
    poll();
    const id = setInterval(() => { if (alive) poll(); }, 15000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return data;
}

function staleAge(updatedAt: string): string {
  const ms = Date.now() - Date.parse(updatedAt);
  if (Number.isNaN(ms) || ms < 0) return "";
  const hrs = Math.floor(ms / (60 * 60 * 1000));
  return hrs >= 1 ? `${hrs}h idle` : "idle";
}

function blockedForAge(firstDetectedAt: string): string {
  const ms = Date.now() - Date.parse(firstDetectedAt);
  if (Number.isNaN(ms) || ms < 0) return "";
  const hrs = Math.floor(ms / (60 * 60 * 1000));
  if (hrs >= 1) return `blocked ${hrs}h`;
  const mins = Math.max(1, Math.floor(ms / (60 * 1000)));
  return `blocked ${mins}m`;
}

/** "1. Yes" -> {n: "1", label: "Yes"}; falls back to the whole string as the label. */
function parseOption(opt: string): { n: string; label: string } {
  const m = /^(\d+)\.\s*(.*)$/.exec(opt.trim());
  return m ? { n: m[1], label: m[2] || opt } : { n: "", label: opt };
}

// t-297 §5: one escalated blocked-on-human prompt - Atlas's reason + one
// answer button per native option. Clicking IS the relay: POST straight to
// the existing respond route -> answerPrompt sends the digit into the pane.
function BlockedOnHumanRow({ item }: { item: BlockedOnHumanItem }) {
  const [busy, setBusy] = useState<string | null>(null); // the option `n` in flight
  const [failed, setFailed] = useState(false);

  async function answer(n: string) {
    setBusy(n);
    setFailed(false);
    try {
      const r = await fetch(`/api/agents/${item.agent}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choice: n }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.ok) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-red-500/30 bg-red-500/[0.04] p-2.5">
      <div className="flex items-center gap-2 font-mono text-[0.7rem] leading-relaxed text-zinc-200">
        <span className="h-[5px] w-[5px] shrink-0 rounded-full" style={{ background: "#ef4444" }} />
        <span className="uppercase tracking-widest text-[0.6rem] text-red-400 shrink-0">needs you</span>
        <span className="uppercase tracking-widest text-[0.6rem] text-zinc-500 shrink-0">{item.agent}</span>
        <span className="ml-auto shrink-0 text-[0.6rem] text-zinc-600">{blockedForAge(item.firstDetectedAt)}</span>
      </div>
      <div className="font-mono text-[0.7rem] leading-relaxed text-zinc-300">{item.question}</div>
      {item.escalationReason && (
        <div className="font-mono text-[0.65rem] leading-relaxed text-zinc-500">{item.escalationReason}</div>
      )}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {item.options.map((opt) => {
          const { n, label } = parseOption(opt);
          return (
            <button
              key={`${item.promptSignature}-${n || label}`}
              onClick={() => n && answer(n)}
              disabled={!n || busy !== null}
              className="rounded border border-zinc-700 px-2 py-1 font-mono text-[0.65rem] text-zinc-300 hover:border-red-400 hover:text-[var(--text)] disabled:opacity-50"
            >
              {busy === n ? "sending…" : label}
            </button>
          );
        })}
      </div>
      {failed && <span className="text-[0.65rem] text-red-400">send failed - try again</span>}
    </div>
  );
}

function NeedsYouCard({
  data,
  onNavigate,
}: {
  data: NeedsYouData | null;
  onNavigate?: (view: string) => void;
}) {
  if (!data) return null;

  const blockedOnHuman = data.blockedOnHuman ?? [];
  const total =
    data.blocked.length + data.stoppedServices.length + data.staleInProgress.length + blockedOnHuman.length;
  if (total === 0) return null;

  const openTasks = onNavigate ? () => onNavigate("tasks") : undefined;
  const dotColor = blockedOnHuman.length > 0 || data.blocked.length > 0 ? "#ef4444" : "#f59e0b";

  return (
    <div className="glass card flex flex-col gap-3">
      <div className="section-head !mb-0">
        <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ background: dotColor }} />
        <span className="section-title">Needs you</span>
        <span className="readout !tracking-normal" style={{ color: dotColor }}>
          {total}
        </span>
        <span className="rule" />
      </div>

      {blockedOnHuman.length > 0 && (
        <div className="flex flex-col gap-2">
          {blockedOnHuman.map((item) => (
            <BlockedOnHumanRow key={`${item.session}-${item.promptSignature}`} item={item} />
          ))}
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        {data.blocked.map((t) => (
          <button
            key={`blocked-${t.id}`}
            onClick={openTasks}
            disabled={!openTasks}
            className="flex items-center gap-2 text-left font-mono text-[0.7rem] leading-relaxed text-zinc-300 hover:text-[var(--text)] disabled:cursor-default"
          >
            <span className="h-[5px] w-[5px] shrink-0 rounded-full" style={{ background: "#ef4444" }} />
            <span className="uppercase tracking-widest text-[0.6rem] text-zinc-500 shrink-0">blocked</span>
            <span className="truncate">{t.desc}</span>
            <span className="ml-auto shrink-0 text-[0.6rem] text-zinc-600">{t.agent}</span>
          </button>
        ))}

        {data.stoppedServices.map((s) => (
          <div
            key={`svc-${s.label}`}
            className="flex items-center gap-2 font-mono text-[0.7rem] leading-relaxed text-zinc-300"
          >
            <span className="h-[5px] w-[5px] shrink-0 rounded-full" style={{ background: "#f59e0b" }} />
            <span className="uppercase tracking-widest text-[0.6rem] text-zinc-500 shrink-0">service</span>
            <span className="truncate">{s.name} not running</span>
          </div>
        ))}

        {data.staleInProgress.map((t) => (
          <button
            key={`stale-${t.id}`}
            onClick={openTasks}
            disabled={!openTasks}
            className="flex items-center gap-2 text-left font-mono text-[0.7rem] leading-relaxed text-zinc-300 hover:text-[var(--text)] disabled:cursor-default"
          >
            <span className="h-[5px] w-[5px] shrink-0 rounded-full" style={{ background: "#f59e0b" }} />
            <span className="uppercase tracking-widest text-[0.6rem] text-zinc-500 shrink-0">stale</span>
            <span className="truncate">{t.desc}</span>
            <span className="ml-auto shrink-0 text-[0.6rem] text-zinc-600">{staleAge(t.updatedAt)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Daily brief panel - 3-column layout
// ---------------------------------------------------------------------------
function BriefPanel() {
  const [lines, setLines] = useState<string[]>([]);

  useEffect(() => {
    fetch("/api/overview/brief")
      .then((r) => r.json())
      .then((d) => setLines(d.lines ?? []))
      .catch(() => setLines(["(unavailable)"]));
  }, []);

  // Split lines into 3 columns: Today / Active / Reminders
  const nonEmpty = lines.filter((l) => l.trim());
  const third = Math.ceil(nonEmpty.length / 3);
  const cols = [
    { label: "Today", color: "#2DD4E8", lines: nonEmpty.slice(0, third) },
    { label: "Active", color: "#F59F00", lines: nonEmpty.slice(third, third * 2) },
    { label: "Reminders", color: "#2F9E44", lines: nonEmpty.slice(third * 2) },
  ];

  return (
    <div className="glass card flex flex-col gap-4">
      <div className="section-head !mb-0">
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] ping shrink-0" />
        <span className="section-title">Daily brief</span>
        <span className="readout ml-auto normal-case tracking-normal text-[var(--muted)]">
          last 30 lines
        </span>
      </div>

      {lines.length === 0 ? (
        <span className="text-[0.72rem] text-zinc-600">loading…</span>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {cols.map((col) => (
            <div key={col.label} className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <span
                  className="h-[4px] w-[4px] rounded-full shrink-0"
                  style={{ background: col.color }}
                />
                <span
                  className="text-[0.65rem] font-mono uppercase tracking-widest"
                  style={{ color: col.color }}
                >
                  {col.label}
                </span>
              </div>
              <div className="flex flex-col gap-1">
                {col.lines.map((l, i) => (
                  <div
                    key={i}
                    className="flex items-start gap-1.5 font-mono text-[0.68rem] leading-relaxed text-zinc-300"
                  >
                    <span
                      className="mt-[0.35rem] h-[4px] w-[4px] shrink-0 rounded-full"
                      style={{ background: col.color, opacity: 0.6 }}
                    />
                    <span className="whitespace-pre-wrap">{l.replace(/^[-•]\s*/, "")}</span>
                  </div>
                ))}
                {col.lines.length === 0 && (
                  <span className="text-[0.65rem] text-zinc-600">-</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Status badge helpers
// ---------------------------------------------------------------------------
function normStatus(status: string): string {
  const s = status.toLowerCase();
  if (s === "coordinator" || s === "core") return "CORE";
  if (s === "active") return "ACTIVE";
  return "FUTURE";
}

function statusBadgeColor(status: string): string {
  const n = normStatus(status);
  if (n === "CORE") return "#2DD4E8";
  if (n === "ACTIVE") return "#82C91E";
  return "#5b6675";
}

// ---------------------------------------------------------------------------
// Pantheon board - enhanced agent cards
// ---------------------------------------------------------------------------
function PantheonBoard({
  agents,
  transcript,
  onSelectAgent,
}: {
  agents: Agent[];
  transcript: TranscriptState;
  onSelectAgent: (name: string) => void;
}) {
  const speakingAgent = transcript.busy ? (transcript.last_agent ?? "").toLowerCase() : "";
  const agentProjects = useAgentProjects();

  return (
    <div className="glass card">
      <div className="section-head">
        <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ background: "var(--accent)" }} />
        <span className="section-title">The Pantheon</span>
        <span className="readout !tracking-normal" style={{ color: "var(--accent)" }}>
          {agents.length}
        </span>
        <span className="readout">agents</span>
        <span className="rule" />
        <span className="text-[var(--t-body-sm)] text-[var(--muted)]">click an agent to open its view</span>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
        {agents.map((g, i) => {
          const key = g.name.toLowerCase();
          const isSpeaking = speakingAgent === key && transcript.busy;
          const badgeColor = statusBadgeColor(g.status);
          const desc = g.description ?? "";
          const project = agentProjects[key] ?? "";

          return (
            <button
              key={g.name}
              onClick={() => onSelectAgent(g.name)}
              title={`Open ${g.name}`}
              className="rise relative flex flex-col rounded-xl border border-[var(--line)] bg-white/[0.03] p-3.5 text-left transition-all duration-200 hover:border-[var(--line-strong)] hover:bg-white/[0.05] cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60 focus-visible:ring-offset-0"
              style={{
                animationDelay: `${Math.min(i, 14) * 30}ms`,
                borderLeftColor: g.color,
                borderLeftWidth: "2px",
                boxShadow: isSpeaking ? `0 0 20px ${g.color}26` : undefined,
              }}
            >
              {/* Status badge - top right */}
              <div className="absolute right-2 top-2 flex items-center gap-1">
                <span
                  className="h-1.5 w-1.5 rounded-full shrink-0"
                  style={{ background: badgeColor }}
                />
                <span
                  className="font-mono text-[0.55rem] uppercase tracking-widest"
                  style={{ color: badgeColor }}
                >
                  {normStatus(g.status)}
                </span>
              </div>

              {/* Agent name + role */}
              <div
                className="font-display font-bold pr-14 truncate"
                style={{ fontSize: "14.5px", color: g.color }}
              >
                {g.name}
              </div>
              <div
                className="font-mono uppercase tracking-widest mt-0.5 truncate"
                style={{ fontSize: "9.5px", color: "var(--muted)" }}
              >
                {g.role}
              </div>

              {/* Description */}
              <div
                className="mt-2 leading-snug text-zinc-400"
                style={{ fontSize: "12px", minHeight: "34px" }}
              >
                {desc}
              </div>

              {/* Speaking indicator */}
              {isSpeaking && (
                <div className="flex items-center gap-1.5 mt-2">
                  {[0.1, 0.3, 0.5, 0.3, 0.1].map((delay, j) => (
                    <div
                      key={j}
                      className="w-[3px] rounded-sm"
                      style={{
                        height: 16,
                        background: g.color,
                        animation: `jbar 0.6s ease-in-out ${delay}s infinite`,
                      }}
                    />
                  ))}
                  <span
                    className="font-mono uppercase ml-1"
                    style={{ fontSize: "0.55rem", color: g.color }}
                  >
                    speaking
                  </span>
                </div>
              )}

              {/* Footer row - project assignment */}
              {project && (
                <div className="mt-auto pt-2 flex items-center gap-1">
                  <span
                    className="font-mono"
                    style={{ fontSize: "9.5px", color: g.color, opacity: 0.8 }}
                  >
                    {project}
                  </span>
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Learning strip
// ---------------------------------------------------------------------------
function LearningStrip({
  learns,
  agents,
  onSelectAgent,
}: {
  learns: AgentLearning[];
  agents: Agent[];
  onSelectAgent?: (name: string) => void;
}) {
  const colorOf = (name: string) =>
    agents.find((g) => g.name.toLowerCase() === name.toLowerCase())?.color ?? "var(--accent)";

  const items = learns.flatMap((g) =>
    g.recentLessons.slice(0, 1).map((l) => ({
      agent: g.agent,
      lesson: l.lesson.replace(/^-\s*/, ""),
      color: colorOf(g.agent),
    }))
  );

  if (items.length === 0) return null;

  return (
    <div className="glass card">
      <div className="section-head">
        <span className="section-title">Learning &amp; Research - in progress</span>
        <span className="rule" />
      </div>
      <div className="flex gap-3 overflow-x-auto pb-1 scrollbar-hide">
        {items.map((item, i) => {
          const cardClass = `blip shrink-0 w-52 rounded-lg border border-[var(--line)] bg-white/[0.03] p-3 text-left ${
            onSelectAgent ? "cursor-pointer transition-colors hover:bg-white/[0.05]" : ""
          }`;
          const cardStyle = {
            animationDelay: `${Math.min(i, 10) * 40}ms`,
            borderLeftColor: item.color,
            borderLeftWidth: "3px",
          };
          const inner = (
            <>
              <div
                className="font-display text-[0.72rem] font-semibold capitalize tracking-wide mb-1"
                style={{ color: item.color }}
              >
                {item.agent}
              </div>
              <div className="text-[0.7rem] leading-snug text-zinc-400 line-clamp-3">
                {item.lesson}
              </div>
            </>
          );
          return onSelectAgent ? (
            <button
              key={i}
              onClick={() => onSelectAgent(item.agent)}
              title={`Open ${item.agent}`}
              className={cardClass}
              style={cardStyle}
            >
              {inner}
            </button>
          ) : (
            <div key={i} className={cardClass} style={cardStyle}>
              {inner}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------
export function OverviewView({
  onSelectAgent,
  onNavigate,
}: {
  onSelectAgent?: (name: string) => void;
  onNavigate?: (view: string) => void;
} = {}) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [learns, setLearns] = useState<AgentLearning[]>([]);
  const [memTotal, setMemTotal] = useState<number>(0);
  const [runningCount, setRunningCount] = useState<number>(0);
  const transcript = useTranscriptBrief(3000);
  const machineHealth = useMachineHealth();
  const needsYou = useNeedsYou();
  const fleetPulse = useFleetPulse();

  // Tasks Running = count of in-progress tasks in data/tasks.json (same source
  // + filter the Tasks room uses - see InFlightView's fetchTasks / inProgressCount).
  useEffect(() => {
    let alive = true;
    async function fetchTaskCount() {
      try {
        const r = await fetch("/api/tasks");
        if (r.ok) {
          const d = await r.json();
          const inProgress = (d.tasks ?? []).filter(
            (t: { col?: string }) => t.col === "in-progress"
          ).length;
          if (alive) setRunningCount(inProgress);
        }
      } catch {
        // offline fallback: keep current
      }
    }
    fetchTaskCount();
    const id = setInterval(fetchTaskCount, 5000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  // Uptime label (g-002): real cockpit server process uptime from /api/health
  // (process.uptime()), not browser page-session age - the old version reset
  // to 0 on every page refresh and had nothing to do with how long the
  // cockpit process had actually been running.
  const [uptime, setUptime] = useState("-");
  useEffect(() => {
    let alive = true;
    const fmt = (s: number) => {
      if (s < 60) return `${Math.floor(s)}s`;
      if (s < 3600) return `${Math.floor(s / 60)}m`;
      return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
    };
    async function poll() {
      try {
        const r = await fetch("/api/health");
        if (r.ok) {
          const d = await r.json();
          if (alive && typeof d.uptimeSeconds === "number") setUptime(fmt(d.uptimeSeconds));
        }
      } catch {}
    }
    poll();
    const id = setInterval(poll, 10_000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  useEffect(() => {
    fetch("/api/agents")
      .then((r) => r.json())
      .then((d) => setAgents(d.agents ?? []))
      .catch(() => {});
    fetch("/api/learning")
      .then((r) => r.json())
      .then((d) => {
        setLearns(d.agents ?? []);
        setMemTotal(d.total ?? 0);
      })
      .catch(() => {});
  }, []);

  return (
    <>
      {/* jbar keyframe for speaking animation */}
      <style>{`
        @keyframes jbar {
          0%, 100% { transform: scaleY(0.28); }
          50% { transform: scaleY(1); }
        }
      `}</style>

      <div className="h-full overflow-y-auto px-6 pt-6 pb-20 lg:px-7 space-y-5">
        {/* Page header */}
        <div className="flex items-baseline justify-between">
          <div>
            <h1 className="font-display font-bold leading-tight" style={{ fontSize: "var(--t-page)" }}>
              Command Overview
            </h1>
            <p className="mt-0.5 text-[var(--t-body)] text-[var(--muted)]">
              The whole pantheon, at a glance.
            </p>
          </div>
        </div>

        {/* Stat tiles */}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          <StatTile label="Agents Active" value={agents.length} tileColor="#2DD4E8" onClick={onNavigate ? () => onNavigate("fleet") : undefined} />
          <StatTile label="Tasks Running" value={runningCount || 0} tileColor="#F59F00" onClick={onNavigate ? () => onNavigate("tasks") : undefined} />
          <StatTile label="Memory Entries" value={memTotal} tileColor="#9C36B5" onClick={onNavigate ? () => onNavigate("knowledge") : undefined} />
          <StatTile label="Uptime" value={uptime} tileColor="#2F9E44" />
          <FleetPulseTile data={fleetPulse} onNavigate={onNavigate} />
        </div>

        {/* Needs you */}
        <NeedsYouCard data={needsYou} onNavigate={onNavigate} />

        {/* Daily brief */}
        <BriefPanel />

        {/* Pantheon board */}
        {agents.length > 0 && <PantheonBoard agents={agents} transcript={transcript} onSelectAgent={onSelectAgent ?? (() => {})} />}

        {/* Machine Health card */}
        <MachineHealthCard health={machineHealth} />

        {/* Learning strip */}
        {learns.length > 0 && <LearningStrip learns={learns} agents={agents} onSelectAgent={onSelectAgent} />}
      </div>
    </>
  );
}
