"use client";
import { useEffect, useState } from "react";

type WakePhase = "idle" | "listening" | "transcribing" | "waiting" | "speaking";

const LABEL: Record<WakePhase, string> = {
  idle: "",
  listening: "Listening...",
  transcribing: "Transcribing...",
  waiting: "Waiting for Atlas...",
  speaking: "Atlas speaking...",
};

export function WakeIndicator() {
  const [phase, setPhase] = useState<WakePhase>("idle");
  const [heard, setHeard] = useState("");

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetch("/api/voice/wakeword-state");
        const d = await r.json();
        if (stop) return;
        setPhase(d.phase ?? "idle");
        if (d.heard) setHeard(d.heard);
        if (d.phase === "idle") setHeard("");
      } catch { /* daemon not running */ }
    };
    tick();
    const id = setInterval(tick, 600);
    return () => { stop = true; clearInterval(id); };
  }, []);

  if (phase === "idle") return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[100] flex flex-col items-center gap-1 py-3">
      <div className="glass flex items-center gap-2.5 rounded-full border border-emerald-400/30 px-4 py-2 shadow-[0_0_24px_-4px_rgba(52,211,153,0.3)]">
        <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
        <span className="font-display text-xs tracking-widest text-emerald-400">{LABEL[phase]}</span>
      </div>
      {heard && (
        <p className="text-[0.72rem] italic text-emerald-300/60">&ldquo;{heard}&rdquo;</p>
      )}
    </div>
  );
}
