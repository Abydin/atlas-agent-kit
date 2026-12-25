"use client";
import { useEffect, useState } from "react";
import { unlockAudio, playBlob } from "@/lib/audioPlayer";

type Profile = {
  name: string;
  color: string;
  role: string;
  status: string;
  soul: { trait?: string; sound?: string; secret?: string; shadow?: string; needs?: string } | null;
  voice: { voice?: string; fx?: string; line?: string } | null;
  skills: { title: string; body: string }[];
  recentLessons: { date: string; task: string; lesson: string }[];
  distilledFormat: boolean;
  tasks: { task: string; date: string; dispatchId?: string; status?: string }[];
};

function Field({ label, value, color }: { label: string; value?: string; color: string }) {
  if (!value) return null;
  return (
    <div>
      <div className="readout !text-[0.5rem]" style={{ color }}>
        {label}
      </div>
      <div className="mt-0.5 text-[0.8rem] leading-relaxed text-zinc-300">{value}</div>
    </div>
  );
}

export function AgentProfile({ name, onClose }: { name: string | null; onClose: () => void }) {
  const [p, setP] = useState<Profile | null>(null);

  useEffect(() => {
    if (!name) {
      setP(null);
      return;
    }
    setP(null);
    fetch(`/api/agent?name=${encodeURIComponent(name)}`).then((r) => r.json()).then(setP).catch(() => {});
  }, [name]);

  if (!name) return null;
  const color = p?.color || "var(--accent)";

  const hear = async () => {
    if (!p?.voice?.line) return;
    unlockAudio();
    try {
      const r = await fetch("/api/voice/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent: name, text: p.voice.line }),
      });
      if (r.ok) await playBlob(await r.blob());
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className="rise relative h-full w-full max-w-lg overflow-y-auto border-l border-[var(--line)] bg-[var(--panel-solid)] p-5">
        <div className="mb-4 flex items-start gap-3">
          <span className="mt-1 h-10 w-[3px] rounded-full" style={{ background: color, boxShadow: `0 0 12px ${color}` }} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-xl font-semibold capitalize tracking-wide" style={{ color }}>
                {p?.name || name}
              </h2>
              {p?.status && <span className="readout">{p.status}</span>}
            </div>
            <div className="text-[var(--t-body-sm)] text-[var(--muted)]">{p?.role}</div>
          </div>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200" aria-label="Close">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6 18 18M18 6 6 18" /></svg>
          </button>
        </div>

        {/* talking to this agent directly - not relayed through Atlas */}
        <div className="mb-4 rounded-xl border border-[var(--line)] bg-black/15 px-3 py-2 text-[0.7rem] text-zinc-400">
          Type in the bar below to talk to <span className="capitalize" style={{ color }}>{p?.name || name}</span> directly.
        </div>

        {/* voice line + hear */}
        {p?.voice?.line && (
          <button
            onClick={hear}
            className="glass mb-4 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-white/[0.03]"
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full" style={{ color, background: `${color}22` }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7" /></svg>
            </span>
            <span className="min-w-0 flex-1 text-[0.8rem] italic leading-relaxed text-zinc-300">“{p.voice.line}”</span>
            <span className="readout text-zinc-600">{p.voice.voice} · {p.voice.fx}</span>
          </button>
        )}

        {/* soul */}
        {p?.soul && (
          <div className="mb-5 space-y-3 rounded-xl border border-[var(--line)] bg-black/20 p-3.5">
            <div className="readout">Soul</div>
            <Field label="Trait" value={p.soul.trait} color={color} />
            <Field label="How they speak" value={p.soul.sound} color={color} />
            <Field label="Secret" value={p.soul.secret} color={color} />
            <Field label="Shadow" value={p.soul.shadow} color={color} />
            <Field label="Needs" value={p.soul.needs} color={color} />
          </div>
        )}

        {/* distilled skills - the primary "what this agent has learned" surface */}
        <div className="mb-5">
          <div className="readout mb-2">Skills · {p?.skills.length ?? 0}</div>
          {p && p.skills.length === 0 && (
            <div className="text-[0.72rem] text-zinc-600">
              {p.distilledFormat ? "None distilled yet." : "Nothing learned yet."}
            </div>
          )}
          <ul className="space-y-2">
            {p?.skills.map((s, i) => (
              <li key={i} className="border-l pl-2.5" style={{ borderColor: "var(--line)" }}>
                <div className="text-[0.72rem] font-semibold text-zinc-200">{s.title}</div>
                <div className="mt-0.5 text-[0.72rem] leading-relaxed text-zinc-300">{s.body}</div>
              </li>
            ))}
          </ul>
        </div>

        {/* recent raw lessons - undigested, task-dated, clearly secondary to the skill list above */}
        {p && p.recentLessons.length > 0 && (
          <div className="mb-5 rounded-xl border border-dashed border-[var(--line)] p-3">
            <div className="readout mb-2 text-zinc-600">Recent lessons (undigested) · {p.recentLessons.length}</div>
            <ul className="space-y-2">
              {p.recentLessons.map((l, i) => (
                <li key={i} className="border-l pl-2.5" style={{ borderColor: "var(--line)" }}>
                  <div className="readout normal-case tracking-normal text-zinc-600">{l.date} · {l.task}</div>
                  <div className="mt-0.5 text-[0.72rem] leading-relaxed text-zinc-400">{l.lesson.replace(/^-\s*/, "")}</div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* recent work - from the dispatch ledger (logs/dispatch_ledger.jsonl) */}
        <div>
          <div className="readout mb-2">Recent dispatches · {p?.tasks.length ?? 0}</div>
          {p && p.tasks.length === 0 && <div className="text-[0.72rem] text-zinc-600">No dispatches yet.</div>}
          <ul className="space-y-1">
            {p?.tasks.map((t, i) => (
              <li key={i} className="flex gap-2 text-[0.72rem] text-zinc-400">
                <span className="shrink-0 tabular-nums text-zinc-600">{t.date || "-"}</span>
                {t.status && <span className="shrink-0 text-zinc-600">[{t.status}]</span>}
                <span className="min-w-0 truncate">{t.task}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
