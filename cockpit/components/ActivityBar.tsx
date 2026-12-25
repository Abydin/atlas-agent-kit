"use client";
import { useEffect, useRef, useState } from "react";

type WakePhase = "idle" | "listening" | "transcribing" | "waiting" | "speaking";

interface TranscriptState {
  busy: boolean;
  last_agent?: string;
}

interface WakeState {
  phase: WakePhase;
}

// t-312: Path-B (Agent-tool) dispatch presence - same /api/fleet/tree the
// FleetTree dispatch-tree + Overview's Fleet Pulse tile read, joined here into
// the always-visible bottom bar so "is anything running" doesn't require
// opening the Fleet room.
interface FleetPulseAgent {
  status: string;
}
interface FleetState {
  agents: FleetPulseAgent[];
  shells: { name: string }[];
  monitors: { loaded: boolean }[];
}

function formatUptime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function useClock(): string {
  const [time, setTime] = useState("");
  useEffect(() => {
    const tick = () => {
      const now = new Date();
      setTime(now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }));
    };
    tick();
    const id = setInterval(tick, 10_000);
    return () => clearInterval(id);
  }, []);
  return time;
}

// parse agent name from last_agent field or fallback
function agentLabel(agentName?: string): string {
  if (!agentName) return "ATLAS THINKING...";
  return `${agentName.toUpperCase()} BUILDING...`;
}

export function ActivityBar() {
  const mountTime = useRef(Date.now());
  const [uptime, setUptime] = useState("0s");
  const [transcript, setTranscript] = useState<TranscriptState>({ busy: false });
  const [wakePhase, setWakePhase] = useState<WakePhase>("idle");
  const [fleet, setFleet] = useState<FleetState | null>(null);
  const clock = useClock();

  // uptime ticker - updates every 10s
  useEffect(() => {
    const tick = () => setUptime(formatUptime(Date.now() - mountTime.current));
    tick();
    const id = setInterval(tick, 10_000);
    return () => clearInterval(id);
  }, []);

  // single poll for both endpoints at 2s
  useEffect(() => {
    let stopped = false;

    const poll = async () => {
      const results = await Promise.allSettled([
        fetch("/api/chat/transcript").then((r) => r.json()),
        fetch("/api/voice/wakeword-state").then((r) => r.json()),
        fetch("/api/fleet/tree").then((r) => r.json()),
      ]);

      if (stopped) return;

      if (results[0].status === "fulfilled") {
        const d = results[0].value as TranscriptState;
        setTranscript({ busy: d.busy ?? false, last_agent: d.last_agent });
      }
      if (results[1].status === "fulfilled") {
        const d = results[1].value as WakeState;
        setWakePhase(d.phase ?? "idle");
      }
      if (results[2].status === "fulfilled") {
        setFleet(results[2].value as FleetState);
      }
    };

    poll();
    const id = setInterval(poll, 2_000);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, []);

  const isWakeActive = wakePhase !== "idle";
  const isBusy = transcript.busy;
  const runningAgents = (fleet?.agents ?? []).filter(
    (a) => a.status === "running" || a.status === "dispatched",
  ).length;
  const shellCount = fleet?.shells.length ?? 0;
  const monitorsOff = (fleet?.monitors ?? []).filter((m) => !m.loaded).length;

  return (
    <div
      className={[
        // layout: above BottomNav on mobile, flush at bottom on desktop
        "pointer-events-none fixed inset-x-0 bottom-[56px] md:bottom-0 z-30",
        "flex h-6 md:h-7 items-center gap-2.5 px-3",
        "font-mono text-[0.6rem] tracking-widest uppercase select-none",
        // background - shifts to emerald when wake word is active
        "border-t transition-colors duration-500",
        isWakeActive
          ? "bg-emerald-950/40 border-emerald-500/30 backdrop-blur-sm"
          : "bg-black/40 border-[var(--line)] backdrop-blur-sm",
      ].join(" ")}
    >
      {/* 1. System pulse dot */}
      <span
        className={[
          "inline-block h-[6px] w-[6px] shrink-0 rounded-full transition-colors duration-300",
          isBusy
            ? "bg-amber-400 animate-pulse"
            : "bg-emerald-400",
        ].join(" ")}
        style={{
          boxShadow: isBusy
            ? "0 0 6px currentColor, 0 0 6px #fbbf24"
            : "0 0 6px currentColor, 0 0 6px #34d399",
        }}
      />

      {/* 2. Active agent chip - only when busy */}
      <span
        className={[
          "transition-all duration-300 overflow-hidden whitespace-nowrap",
          isBusy ? "max-w-[160px] opacity-100 text-amber-300" : "max-w-0 opacity-0",
        ].join(" ")}
      >
        {agentLabel(transcript.last_agent)}
      </span>

      {/* 3. Separator */}
      <span className="text-[var(--muted)] opacity-50">|</span>

      {/* 4. Uptime */}
      <span className="text-[var(--muted)]">
        HQ: <span className="text-[var(--text)]">{uptime}</span>
      </span>

      {/* 5. Separator */}
      <span className="text-[var(--muted)] opacity-50">|</span>

      {/* 5b. Fleet pulse - Path-B dispatch presence (t-312) */}
      <span
        className={[
          "hidden sm:inline transition-colors duration-300",
          runningAgents > 0 ? "text-emerald-400" : "text-[var(--muted)]",
        ].join(" ")}
        title={`${runningAgents} agent(s) running · ${shellCount} shell(s) · ${monitorsOff} monitor(s) off`}
      >
        {runningAgents > 0 && (
          <span className="mr-1 inline-block h-[5px] w-[5px] rounded-full bg-emerald-400 animate-pulse align-middle" />
        )}
        {runningAgents} running
        {shellCount > 0 && <span className="text-[var(--muted)]"> · {shellCount} shell{shellCount === 1 ? "" : "s"}</span>}
        {monitorsOff > 0 && <span className="text-amber-400"> · {monitorsOff} off</span>}
      </span>

      {/* 5c. Separator */}
      <span className="hidden sm:inline text-[var(--muted)] opacity-50">|</span>

      {/* 6. Wake word status */}
      <span
        className={[
          "flex items-center gap-1 transition-colors duration-300",
          isWakeActive ? "text-emerald-400" : "text-[var(--muted)]",
        ].join(" ")}
      >
        {isWakeActive ? (
          <>
            <span className="inline-block h-[5px] w-[5px] rounded-full bg-emerald-400 animate-pulse" />
            <span>LISTENING</span>
          </>
        ) : (
          // mic icon inline SVG - no external deps
          <svg
            width={9}
            height={9}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="9" y="2" width="6" height="12" rx="3" />
            <path d="M5 10a7 7 0 0 0 14 0M12 19v3M9 22h6" />
          </svg>
        )}
      </span>

      {/* Right side: clock */}
      <span className="ml-auto text-[var(--text)] tabular-nums">{clock}</span>
    </div>
  );
}
