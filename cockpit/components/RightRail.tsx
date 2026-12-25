"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useResizableRail } from "@/hooks/useResizableRail";
import { RailHandle } from "@/components/NavRail";
import { relativeTime } from "@/lib/feedTime";

/* ---- types ---- */

interface FeedEvent {
  id: string;
  agent: string;
  agentColor: string;
  session: string;
  role: "user" | "agent";
  text: string;
  busy: boolean;
  ts: string;
  file?: string;
  fileOp?: string;
  filePreview?: string;
}

interface FeedRes {
  events: FeedEvent[];
  activeSessions: number;
  busySessions: number;
  busy: boolean;
  sessions: string[];
}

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
  tag: "irreversible" | "spends" | "public" | "destructive";
  status: "pending" | "approved" | "denied" | "expired";
  createdAt: string;
  kind?: string;
  tier?: 0 | 1 | 2;
  plan?: PlanItem[];
  /** t-341: set when an approved memory.distill intent's auto-execute
   * (now behind the shared PATCH handler) failed, never stamped executedAt. */
  executeError?: string;
}

interface ExecFailure {
  id: string;
  message: string;
}

const TIER_META: Record<number, { label: string; color: string }> = {
  0: { label: "T0 · record-only", color: "var(--muted)" },
  1: { label: "T1 · reversible", color: "#4ade80" },
  2: { label: "T2 · irreversible", color: "#f87171" },
};

/* ---- helpers ---- */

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

function colorOf(name?: string) {
  return AGENT_COLORS[(name ?? "").toLowerCase()] ?? "var(--accent)";
}

function initial(name?: string) {
  return (name?.[0] ?? "?").toUpperCase();
}

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* ---- hooks ---- */

function useFeed(ms: number) {
  const [data, setData] = useState<FeedRes>({
    events: [], activeSessions: 0, busySessions: 0, busy: false, sessions: [],
  });
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch("/api/feed");
        if (r.ok && alive) setData(await r.json());
      } catch {}
    };
    poll();
    const id = setInterval(poll, ms);
    return () => { alive = false; clearInterval(id); };
  }, [ms]);
  return data;
}

function useApprovals(ms: number) {
  const [list, setList] = useState<Approval[]>([]);
  // t-341: the shared PATCH handler now auto-executes memory.distill on
  // approve (item 1), an execute failure must be SURFACED here, not
  // silently swallowed the way the old fire-and-forget PATCH call did.
  const [execFailures, setExecFailures] = useState<ExecFailure[]>([]);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/approvals");
      if (r.ok) setList((await r.json()).approvals ?? []);
    } catch {}
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, ms);
    return () => clearInterval(id);
  }, [load, ms]);

  const resolve = useCallback(async (id: string, status: "approved" | "denied") => {
    setList((prev) => prev.filter((a) => a.id !== id));
    try {
      const r = await fetch("/api/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status }),
      });
      if (r.ok) {
        const updated = (await r.json()) as Approval;
        if (updated.executeError) {
          setExecFailures((prev) => [...prev, { id, message: updated.executeError! }]);
        }
      }
    } catch {
      // network failure, the approve/PATCH itself may not have landed;
      // next poll reconciles the list from the server's actual state.
    }
  }, []);

  const dismissExecFailure = useCallback((id: string) => {
    setExecFailures((prev) => prev.filter((e) => e.id !== id));
  }, []);

  return { list, resolve, execFailures, dismissExecFailure };
}

/* ---- EqBars ---- */

function EqBars({ height = 24, color = "var(--accent)" }: { height?: number; color?: string }) {
  const delays = ["0s", "0.18s", "0.35s", "0.52s", "0.69s"];
  return (
    <span className="flex items-end gap-[2.5px]">
      {delays.map((d, i) => (
        <span
          key={i}
          style={{
            display: "block",
            width: 3,
            height,
            background: color,
            borderRadius: 2,
            transformOrigin: "bottom",
            animation: "jbar 0.82s ease-in-out infinite",
            animationDelay: d,
          }}
        />
      ))}
    </span>
  );
}

/* ---- NowSpeaking ---- */

const FILE_OP_LABEL: Record<string, string> = {
  read:  "reading",
  edit:  "editing",
  write: "writing",
  bash:  "running",
};

function NowSpeaking({ events, busy, onSelectAgent }: { events: FeedEvent[]; busy: boolean; onSelectAgent?: (name: string) => void }) {
  const lastBusy = [...events].reverse().find((e) => e.busy && e.role === "agent");

  // Idle state - always render the section so users see all 3 panels
  if (!busy || !lastBusy) {
    const lastActive = [...events].reverse().find((e) => e.role === "agent");
    const idleAgent = lastActive?.agent ?? "atlas";
    const idleColor = colorOf(idleAgent);
    return (
      <div className="shrink-0 p-3" style={{ borderBottom: "1px solid var(--line)" }}>
        <div className="flex items-center gap-2.5">
          <span
            className="grid h-[36px] w-[36px] shrink-0 place-items-center rounded-full text-[13px] font-bold select-none"
            style={{ background: `${idleColor}22`, border: `1.5px solid ${idleColor}44`, color: idleColor }}
          >
            {initial(idleAgent)}
          </span>
          <div className="flex flex-col gap-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-bold leading-none" style={{ color: idleColor }}>
                {capitalize(idleAgent)}
              </span>
              <span
                className="font-mono text-[8px] leading-none rounded px-1.5 py-[3px] tracking-wider"
                style={{ background: "transparent", color: "var(--muted)", border: "1px solid var(--line)" }}
              >
                IDLE
              </span>
            </div>
            <span className="font-mono text-[9px]" style={{ color: "var(--muted)" }}>
              {lastActive ? `last seen ${relativeTime(lastActive.ts)}` : "no active sessions"}
            </span>
          </div>
        </div>
      </div>
    );
  }

  const color = lastBusy.agentColor || colorOf(lastBusy.agent);
  const caption = lastBusy.file ? null : lastBusy.text.replace(/^(Read|Edit|Write|Bash|Grep|Glob)\(.+?\)\s*/i, "").slice(-160);
  const activeAgents = [...new Set(events.filter((e) => e.busy && e.role === "agent").map((e) => e.agent))];
  const withAgents = activeAgents.filter((g) => g !== lastBusy.agent).slice(0, 4);

  return (
    <div className="shrink-0 p-3" style={{ borderBottom: "1px solid var(--line)" }}>
      {/* row 1: avatar + name + badge + eq bars */}
      <div className="flex items-center gap-2.5 mb-2">
        <button
          type="button"
          onClick={onSelectAgent ? () => onSelectAgent(lastBusy.agent) : undefined}
          disabled={!onSelectAgent}
          title={onSelectAgent ? `Open ${capitalize(lastBusy.agent)}` : undefined}
          className={onSelectAgent ? "shrink-0 cursor-pointer rounded-full" : "shrink-0"}
        >
          <span
            className="relative grid h-[36px] w-[36px] place-items-center rounded-full text-[13px] font-bold select-none"
            style={{
              background: color,
              boxShadow: `0 0 0 2.5px ${color}44`,
              animation: "jbreathe 2.4s ease-out infinite",
              color: "#000",
            }}
          >
            {initial(lastBusy.agent)}
          </span>
        </button>
        <div className="flex flex-col gap-1 min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={`text-[12px] font-bold leading-none ${onSelectAgent ? "cursor-pointer hover:underline" : ""}`}
              style={{ color }}
              onClick={onSelectAgent ? () => onSelectAgent(lastBusy.agent) : undefined}
            >
              {capitalize(lastBusy.agent)}
            </span>
            <span
              className="font-mono text-[8px] leading-none rounded px-1.5 py-[3px] tracking-wider font-semibold"
              style={{ background: `${color}22`, color, border: `1px solid ${color}44` }}
            >
              SPEAKING
            </span>
          </div>
          {withAgents.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[9px]" style={{ color: "var(--muted)" }}>with</span>
              {withAgents.map((g) => (
                <span
                  key={g}
                  className="grid h-[18px] w-[18px] place-items-center rounded-full text-[8px] font-bold select-none"
                  style={{ background: colorOf(g), color: "#000" }}
                >
                  {initial(g)}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="ml-auto">
          <EqBars height={24} color={color} />
        </div>
      </div>

      {/* row 2: caption or file pill + preview */}
      {caption && (
        <p className="text-[11.5px] leading-relaxed mb-0" style={{ color: "var(--muted)" }}>
          {caption}
        </p>
      )}

      {lastBusy.file && (
        <div className="mt-1.5">
          <div className="flex items-center gap-2 mb-2">
            <span className="h-[5px] w-[5px] rounded-full shrink-0" style={{ background: color }} />
            <span className="font-mono text-[10px] truncate" style={{ color: "var(--text)" }}>
              {lastBusy.file}
            </span>
            {lastBusy.fileOp && (
              <span className="font-mono text-[9px] ml-auto shrink-0" style={{ color: "var(--muted)" }}>
                {FILE_OP_LABEL[lastBusy.fileOp] ?? lastBusy.fileOp}
              </span>
            )}
          </div>
          {lastBusy.filePreview && (
            <pre
              className="rounded-lg px-3 py-2.5 font-mono text-[10px] leading-relaxed overflow-hidden"
              style={{
                background: "rgba(255,255,255,0.03)",
                border: "1px solid var(--line)",
                color: "var(--muted)",
                maxHeight: 120,
                overflowY: "auto",
              }}
            >
              {lastBusy.filePreview}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/* ---- LiveFeed ---- */

function LiveFeed({ events, activeSessions, busySessions, onSelectAgent }: {
  events: FeedEvent[];
  activeSessions: number;
  busySessions: number;
  onSelectAgent?: (name: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const feed = events.filter((e) => e.role === "agent").slice(-20);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [feed.length]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="shrink-0 flex items-center gap-2 px-3 pt-3 pb-2"
        style={{ borderBottom: "1px solid var(--line)" }}
      >
        <span
          className="h-[6px] w-[6px] shrink-0 rounded-full"
          style={{
            background: busySessions > 0 ? "var(--accent)" : "var(--muted)",
            animation: busySessions > 0 ? "jdot 1.4s ease-in-out infinite" : "none",
          }}
        />
        <span className="text-[11px] font-bold text-[var(--text)] leading-none">Live Feed</span>
        <span className="font-mono text-[9px] text-[var(--muted)] leading-none ml-1">the agents, talking</span>
        {activeSessions > 0 && (
          <span className="font-mono text-[9px] ml-auto" style={{ color: "var(--muted)" }}>
            {activeSessions} session{activeSessions !== 1 ? "s" : ""}
            {busySessions > 0 ? ` · ${busySessions} active` : ""}
          </span>
        )}
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        {feed.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full gap-3 py-10">
            <span className="text-[28px] opacity-20">◌</span>
            <p className="font-mono text-[10px] text-center" style={{ color: "var(--muted)" }}>
              No agent sessions active
            </p>
            <p className="font-mono text-[9px] text-center px-4" style={{ color: "var(--muted)", opacity: 0.5 }}>
              Start a tmux session to see<br />live activity here
            </p>
          </div>
        ) : (
          feed.map((evt, i) => {
            const color = evt.agentColor || colorOf(evt.agent);
            return (
              <div
                key={evt.id ?? i}
                onClick={onSelectAgent ? () => onSelectAgent(evt.agent) : undefined}
                role={onSelectAgent ? "button" : undefined}
                title={onSelectAgent ? `Open ${capitalize(evt.agent)}` : undefined}
                className={`flex gap-2.5 px-3 py-2.5 transition-colors ${onSelectAgent ? "cursor-pointer hover:bg-white/[0.03]" : ""}`}
                style={{ borderBottom: "1px solid var(--line)" }}
              >
                <span
                  className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full text-[10px] font-bold select-none mt-0.5"
                  style={{ background: `${color}28`, border: `1.5px solid ${color}`, color }}
                >
                  {initial(evt.agent)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-1.5 mb-0.5">
                    <span className="text-[12px] font-bold leading-none" style={{ color }}>
                      {capitalize(evt.agent)}
                    </span>
                    {evt.busy && (
                      <span className="font-mono text-[8px] animate-pulse" style={{ color: "var(--accent)" }}>
                        working
                      </span>
                    )}
                    <span className="font-mono text-[10px] ml-auto shrink-0" style={{ color: "var(--muted)" }}>
                      {relativeTime(evt.ts)}
                    </span>
                  </div>
                  <p
                    className="text-[11.5px] leading-snug overflow-hidden"
                    style={{
                      color: "var(--muted)",
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                    }}
                  >
                    {evt.text}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ---- ApprovalGate ---- */

const TAG_META: Record<string, { label: string; color: string; bg: string }> = {
  irreversible: { label: "irreversible", color: "#f87171", bg: "#ef444420" },
  destructive:  { label: "destructive",  color: "#f87171", bg: "#ef444420" },
  spends:       { label: "spends",       color: "#fbbf24", bg: "#f59e0b20" },
  public:       { label: "public",       color: "#38bdf8", bg: "#0ea5e920" },
};

function ApprovalGate({ list, resolve, execFailures, dismissExecFailure }: {
  list: Approval[];
  resolve: (id: string, status: "approved" | "denied") => void;
  execFailures: ExecFailure[];
  dismissExecFailure: (id: string) => void;
}) {
  return (
    <div
      className="shrink-0"
      style={{ borderTop: "1px solid var(--line)", maxHeight: 340, overflowY: "auto" }}
    >
      <div
        className="flex items-center gap-2 px-3 py-2.5 sticky top-0 z-10"
        style={{ background: "var(--panel-solid)", borderBottom: "1px solid var(--line)" }}
      >
        <span className="text-[12px] font-bold" style={{ color: "#f59e0b" }}>⚿ Approval Gate</span>
        <span
          className="ml-auto rounded px-1.5 py-[3px] font-mono text-[9px] font-semibold"
          style={{
            background: list.length > 0 ? "#f59e0b22" : "transparent",
            color: list.length > 0 ? "#f59e0b" : "var(--muted)",
            border: list.length > 0 ? "1px solid #f59e0b44" : "1px solid var(--line)",
          }}
        >
          {list.length} pending
        </span>
      </div>

      {/* t-341: an approve that succeeded but whose auto-execute (memory
          write to canon) failed, the approval is real, the write is NOT,
          and this must never be silent. */}
      {execFailures.length > 0 && (
        <div className="flex flex-col gap-1.5 px-3 pt-2.5">
          {execFailures.map((e) => (
            <div
              key={e.id}
              className="rounded-lg px-2.5 py-2 flex items-start justify-between gap-2 font-mono text-[10px]"
              style={{ background: "#f8717118", border: "1px solid #f8717155", color: "#f87171" }}
            >
              <span>apply failed: {e.message}</span>
              <button
                className="shrink-0 opacity-70 hover:opacity-100 cursor-pointer"
                onClick={() => dismissExecFailure(e.id)}
              >
                dismiss
              </button>
            </div>
          ))}
        </div>
      )}

      {list.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-3 py-4">
          <span className="text-[20px] opacity-20">✓</span>
          <p className="font-mono text-[10px] text-center" style={{ color: "var(--muted)" }}>
            All clear - nothing waiting on the user.
          </p>
        </div>
      ) : (
        list.map((ap) => {
          const color = ap.agentColor || colorOf(ap.agent);
          const tag = TAG_META[ap.tag] ?? TAG_META.public;
          return (
            <div key={ap.id} className="px-3 py-3" style={{ borderBottom: "1px solid var(--line)" }}>
              <div className="flex items-center gap-2 mb-1.5">
                <span className="text-[12px] font-bold" style={{ color }}>
                  {capitalize(ap.agent)}
                </span>
                <span
                  className="ml-auto rounded px-1.5 py-[3px] font-mono text-[9px]"
                  style={{ background: tag.bg, color: tag.color, border: `1px solid ${tag.color}44` }}
                >
                  {tag.label}
                </span>
              </div>
              <p className="text-[11.5px] leading-snug mb-2" style={{ color: "var(--muted)" }}>
                {ap.action}
              </p>
              {ap.tier !== undefined && (
                <span
                  className="inline-block mb-2 rounded px-1.5 py-[2px] font-mono text-[8px] font-semibold"
                  style={{
                    color: TIER_META[ap.tier]?.color ?? "var(--muted)",
                    border: `1px solid ${TIER_META[ap.tier]?.color ?? "var(--muted)"}44`,
                  }}
                >
                  {TIER_META[ap.tier]?.label ?? `T${ap.tier}`}
                </span>
              )}
              {ap.plan && ap.plan.length > 0 && (
                <div className="mb-2.5 rounded-lg border border-[var(--line)] bg-black/20 p-2 flex flex-col gap-1">
                  <span className="font-mono text-[8px] uppercase tracking-wide" style={{ color: "var(--muted)" }}>
                    {ap.plan.length} file{ap.plan.length !== 1 ? "s" : ""} on approval
                  </span>
                  {ap.plan.map((p) => (
                    <div key={p.path} className="flex items-center gap-1.5 text-[10px]">
                      <span
                        className="rounded px-1 py-[1px] font-mono text-[7px] uppercase shrink-0"
                        style={
                          p.action === "create"
                            ? { background: "#4ade8022", color: "#4ade80" }
                            : { background: "#fbbf2422", color: "#fbbf24" }
                        }
                      >
                        {p.action}
                      </span>
                      <span className="truncate" style={{ color: "var(--text)" }}>{p.label}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex gap-2">
                <button
                  className="flex-1 rounded py-1.5 text-[11px] font-semibold font-mono cursor-pointer"
                  style={{ background: "#4ade8022", border: "1px solid #4ade8066", color: "#4ade80" }}
                  onClick={() => resolve(ap.id, "approved")}
                >
                  approve
                </button>
                <button
                  className="flex-1 rounded py-1.5 text-[11px] font-semibold font-mono cursor-pointer"
                  style={{ background: "#f8717122", border: "1px solid #f8717166", color: "#f87171" }}
                  onClick={() => resolve(ap.id, "denied")}
                >
                  deny
                </button>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

/* ---- RightRail ---- */

const COLLAPSED_W = 0; // fully hidden when collapsed; toggle is on the handle

export function RightRail({ onSelectAgent }: { onSelectAgent?: (name: string) => void } = {}) {
  const feed = useFeed(3000);
  const { list, resolve, execFailures, dismissExecFailure } = useApprovals(8000);
  const { width, collapsed, dragging, mounted, setCollapsed, startDrag } = useResizableRail({
    key: "cockpit:right-rail",
    defaultWidth: 340,
    minWidth: 260,
    maxWidth: 480,
    defaultCollapsed: false,
  });

  const displayW = collapsed ? COLLAPSED_W : (mounted ? width : 340);

  return (
    <aside
      className="hidden lg:flex relative shrink-0 flex-col overflow-visible"
      style={{
        width: displayW,
        borderLeft: collapsed ? "none" : "1px solid var(--line)",
        transition: dragging ? "none" : "width 200ms ease",
      }}
    >
      {/* when collapsed, only the handle is visible (it protrudes left) */}
      {!collapsed && (
        <div className="flex flex-col min-h-0 flex-1 overflow-hidden" style={{ width: displayW }}>
          <NowSpeaking events={feed.events} busy={feed.busy} onSelectAgent={onSelectAgent} />
          <LiveFeed
            events={feed.events}
            activeSessions={feed.activeSessions}
            busySessions={feed.busySessions}
            onSelectAgent={onSelectAgent}
          />
          <ApprovalGate
            list={list}
            resolve={resolve}
            execFailures={execFailures}
            dismissExecFailure={dismissExecFailure}
          />
        </div>
      )}

      <RailHandle
        side="left"
        collapsed={collapsed}
        dragging={dragging}
        onStartDrag={(e) => startDrag(e, "left")}
        onToggleCollapse={() => setCollapsed(!collapsed)}
      />
    </aside>
  );
}
