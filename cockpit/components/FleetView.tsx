"use client";
import { useEffect, useState } from "react";
import type { Agent } from "@/lib/pantheon";
import { useEventStream } from "@/hooks/useEventStream";
import type { FleetEvent } from "@/lib/events";
import { FleetTree } from "@/components/FleetTree";

function statusMeta(status: string): { dot: string; label: string } {
  const s = status.toLowerCase();
  if (s === "core" || s === "coordinator") return { dot: "#2DD4E8", label: s };
  if (s === "active") return { dot: "#82C91E", label: s };
  return { dot: "#5b6675", label: s }; // future / unknown
}

function AgentCard({ agent, i, capped, onSelect }: { agent: Agent; i: number; capped: boolean; onSelect: (name: string) => void }) {
  const meta = statusMeta(agent.status);
  return (
    <button
      onClick={() => onSelect(agent.name)}
      title={`Open ${agent.name}`}
      className="rise group glass card relative overflow-hidden text-left transition-all duration-200 hover:border-[var(--line-strong)] hover:bg-white/[0.04] hover:-translate-y-0.5"
      style={{ ["--agent" as string]: agent.color, animationDelay: `${Math.min(i, 14) * 35}ms` }}
    >
      {/* energy bar */}
      <span
        className="absolute inset-y-0 left-0 w-[3px]"
        style={{ background: agent.color, boxShadow: `0 0 10px ${agent.color}` }}
      />
      {/* corner glow */}
      <span
        className="pointer-events-none absolute -right-6 -top-6 h-16 w-16 rounded-full opacity-0 blur-2xl transition-opacity duration-300 group-hover:opacity-40"
        style={{ background: agent.color }}
      />
      <div className="flex items-center justify-between pl-1.5">
        <span className="font-display font-semibold tracking-wide" style={{ color: agent.color, fontSize: "var(--t-card)" }}>
          {agent.name}
        </span>
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ background: meta.dot, boxShadow: `0 0 7px ${meta.dot}` }}
          title={agent.status}
        />
      </div>
      <div className="mt-1 pl-1.5 leading-snug text-[var(--muted)]" style={{ fontSize: "var(--t-body-sm)" }}>{agent.role}</div>
      {capped && (
        <span
          className="mt-1.5 ml-1.5 inline-block rounded px-1.5 py-0.5 text-[0.55rem] font-mono"
          style={{ background: "rgba(245,158,11,0.1)", color: "#F59E0B", border: "1px solid rgba(245,158,11,0.3)" }}
          title="Claude capped - this agent may be running on a fallback model"
        >
          capped
        </span>
      )}
    </button>
  );
}

function ActivityRow({ e, i }: { e: FleetEvent; i: number }) {
  const time = (e.ts || "").slice(11, 19);
  const tag = e.kind === "tool" ? e.tool : e.kind;
  return (
    <li
      className="blip flex items-start gap-2 rounded-md px-2 py-1 text-[0.72rem] leading-relaxed"
      style={{ animationDelay: `${Math.min(i, 12) * 18}ms` }}
    >
      <span className="shrink-0 tabular-nums text-zinc-600">{time}</span>
      <span
        className={`w-16 shrink-0 truncate font-display tracking-wide ${
          e.isDispatch ? "text-[var(--accent)]" : e.kind === "you" ? "text-zinc-400" : "text-zinc-500"
        }`}
      >
        {tag || e.kind}
      </span>
      <span className={`min-w-0 truncate ${e.isDispatch ? "text-[var(--text)]" : "text-zinc-400"}`}>
        {e.isDispatch && <span className="text-[var(--accent)]">↳ </span>}
        {e.summary}
      </span>
    </li>
  );
}

export function FleetView({ onSelectAgent }: { onSelectAgent: (name: string) => void }) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [capped, setCapped] = useState(false);
  const events = useEventStream();

  useEffect(() => {
    fetch("/api/agents")
      .then((r) => r.json())
      .then((d) => {
        setAgents(d.agents ?? []);
        setCapped(Boolean(d.capped));
      })
      .catch(() => setAgents([]));
  }, []);

  const recent = events.slice().reverse();

  return (
    <div className="flex h-full flex-col overflow-y-auto pb-20 lg:grid lg:grid-cols-[1fr_22rem] lg:overflow-hidden lg:pb-0">
      {/* roster */}
      <div className="p-6 pb-20 lg:overflow-y-auto lg:pb-20">
        <FleetTree roster={agents} />
        <div className="section-head mb-3">
          <h2 className="section-title">Pantheon</h2>
          <span className="readout !tracking-normal text-[var(--accent)]">{agents.length} agents</span>
          <span className="rule" />
        </div>
        <div className="grid grid-cols-2 gap-[var(--gap-grid)] sm:grid-cols-3 xl:grid-cols-4">
          {agents.map((g, i) => (
            <AgentCard key={g.name} agent={g} i={i} capped={capped} onSelect={onSelectAgent} />
          ))}
        </div>
      </div>

      {/* live activity */}
      <div className="border-t border-[var(--line)] p-6 lg:border-l lg:border-t-0 lg:overflow-hidden lg:flex lg:flex-col">
        <div className="section-head mb-2">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] ping" />
          <h2 className="section-title">Live activity</h2>
          <span className="readout ml-auto">{events.length}</span>
          <span className="rule" />
        </div>
        <ul className="space-y-0.5 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:pb-20">
          {recent.length === 0 && (
            <li className="px-2 py-4 text-[0.72rem] text-zinc-600">awaiting telemetry…</li>
          )}
          {recent.map((e, i) => (
            <ActivityRow key={`${e.ts}-${i}`} e={e} i={i} />
          ))}
        </ul>
      </div>
    </div>
  );
}
