"use client";
import { useEffect, useState } from "react";
import type { Agent } from "@/lib/pantheon";
import type { FleetTree as Tree, Subagent } from "@/lib/fleetTree";
import { unlockAudio, playBlob, stopAudio } from "@/lib/audioPlayer";

function hotColor(ratio: number) {
  if (ratio > 0.66) return "#F59E0B"; // hot - amber
  if (ratio > 0.33) return "var(--accent)"; // warm - cyan
  return "#5b6675"; // cool
}

const STATUS_STYLE: Record<string, { label: string; color: string; pulse?: boolean }> = {
  dispatched: { label: "dispatched", color: "#5b6675" },
  running: { label: "running", color: "var(--accent)", pulse: true },
  done: { label: "done", color: "#34d399" },
  failed: { label: "failed", color: "#f87171" },
  stalled: { label: "stalled", color: "#F59E0B" },
};

function StatusChip({ status }: { status: string }) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.dispatched;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-[1px] text-[0.55rem] uppercase tracking-wide ${s.pulse ? "hum" : ""}`}
      style={{ color: s.color, borderColor: `${s.color}55` }}
    >
      <span className="h-1 w-1 rounded-full" style={{ background: s.color }} />
      {s.label}
    </span>
  );
}

function Row({
  a,
  color,
  ratio,
  speaking,
  onPlay,
}: {
  a: Subagent;
  color: string;
  ratio: number;
  speaking: boolean;
  onPlay: (a: Subagent) => void;
}) {
  return (
    <button
      onClick={() => onPlay(a)}
      title={`Hear ${a.agent} report - in their voice`}
      className={`group flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-white/[0.03] ${a.live ? "hum" : ""}`}
      style={{ ["--agent" as string]: color }}
    >
      <span
        className="h-3.5 w-[3px] shrink-0 rounded-full"
        style={{ background: color, boxShadow: `0 0 8px ${color}` }}
      />
      {/* speaker affordance - turns into an equalizer while this agent speaks */}
      <span className="grid h-3.5 w-3.5 shrink-0 place-items-center" style={{ color }}>
        {speaking ? (
          <span className="flex items-end gap-[1.5px]">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="w-[2px] rounded-full"
                style={{
                  height: 5 + i * 2,
                  background: color,
                  animation: "hum 0.6s ease-in-out infinite",
                  animationDelay: `${i * 0.12}s`,
                }}
              />
            ))}
          </span>
        ) : (
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="opacity-40 group-hover:opacity-90" strokeLinecap="round" strokeLinejoin="round">
            <path d="M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7" />
          </svg>
        )}
      </span>
      <span className="w-[5rem] shrink-0 truncate font-display text-xs tracking-wide" style={{ color }}>
        {a.agent}
      </span>
      {a.taskId && (
        <span className="shrink-0 rounded bg-white/5 px-1 py-[1px] text-[0.6rem] tabular-nums text-zinc-500">
          {a.taskId}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-[0.7rem] text-zinc-400">{a.task}</span>
      <span className="hidden shrink-0 truncate text-[0.6rem] text-zinc-600 md:block max-w-[7rem]" title={a.model}>
        {a.model}
      </span>
      <span className="hidden h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-white/5 sm:block" title={`${a.hotness.toFixed(2)} tools/s`}>
        <span
          className="block h-full rounded-full"
          style={{ width: `${Math.max(ratio * 100, 6)}%`, background: hotColor(ratio) }}
        />
      </span>
      <span className="w-9 shrink-0 text-right text-[0.65rem] tabular-nums text-zinc-500">{a.toolCount}×</span>
      <StatusChip status={a.status} />
    </button>
  );
}

export function FleetTree({ roster }: { roster: Agent[] }) {
  const [tree, setTree] = useState<Tree | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  const play = async (a: Subagent) => {
    unlockAudio(); // this is a tap - claim the gesture for iOS
    if (speakingId === a.agentId) {
      stopAudio();
      setSpeakingId(null);
      return; // tap again to stop
    }
    setSpeakingId(a.agentId);
    try {
      const r = await fetch("/api/voice/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent: a.agent, text: `${a.agent}. ${a.task}.` }),
      });
      if (!r.ok) {
        setSpeakingId(null);
        return;
      }
      const audio = await playBlob(await r.blob());
      if (!audio) {
        setSpeakingId(null);
        return;
      }
      audio.onended = () => setSpeakingId((s) => (s === a.agentId ? null : s));
      audio.onerror = () => setSpeakingId(null);
    } catch {
      setSpeakingId(null);
    }
  };

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetch("/api/fleet/tree");
        const d = await r.json();
        if (!stop) setTree(d);
      } catch {
        /* transient */
      }
    };
    tick();
    const id = setInterval(tick, 3000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, []);

  const agents = tree?.agents ?? [];
  if (agents.length === 0) return null; // progressive disclosure - only when there's a fan-out

  const colorOf = (g: string) =>
    roster.find((x) => x.name.toLowerCase() === g.toLowerCase())?.color ?? "var(--accent)";
  const maxHot = Math.max(...agents.map((a) => a.hotness), 0.0001);
  const anyLive = agents.some((a) => a.live);

  return (
    <div className="glass mb-4 rounded-xl p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className={`h-1.5 w-1.5 rounded-full ${anyLive ? "bg-[var(--accent)] ping" : "bg-zinc-600"}`} />
        <span className="readout">Dispatch tree</span>
        <span className="readout ml-auto !text-[0.5rem] normal-case tracking-normal text-zinc-600">tap an agent to hear them</span>
        <span className="readout !tracking-normal text-[var(--accent)]">{agents.length}</span>
      </div>
      <div className="flex items-center gap-2 pl-1">
        <span className="grid h-4 w-4 place-items-center">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
        </span>
        <span className="font-display text-xs tracking-wide text-[var(--text)]">atlas</span>
        <span className="text-[0.7rem] text-zinc-600">· dispatched {agents.length}</span>
      </div>
      <div className="mt-1 ml-[7px] space-y-0.5 border-l border-[var(--line)] pl-3">
        {agents.map((a) => (
          <Row
            key={a.agentId}
            a={a}
            color={colorOf(a.agent)}
            ratio={a.hotness / maxHot}
            speaking={speakingId === a.agentId}
            onPlay={play}
          />
        ))}
      </div>
    </div>
  );
}
