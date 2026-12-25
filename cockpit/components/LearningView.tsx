"use client";
import { useEffect, useState } from "react";
import type { Agent } from "@/lib/pantheon";

type Skill = { title: string; body: string };
type Lesson = { date: string; task: string; lesson: string };
type AgentLearning = { agent: string; count: number; recent: Skill[]; recentLessons: Lesson[] };
type Data = { agents: AgentLearning[]; total: number; lastLearned: string | null; lastVia: string | null };

export function LearningView() {
  const [data, setData] = useState<Data | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);

  useEffect(() => {
    fetch("/api/learning").then((r) => r.json()).then(setData).catch(() => {});
    fetch("/api/agents").then((r) => r.json()).then((d) => setAgents(d.agents ?? [])).catch(() => {});
  }, []);

  const colorOf = (g: string) =>
    agents.find((x) => x.name.toLowerCase() === g.toLowerCase())?.color ?? "var(--accent)";

  const learned = data?.agents ?? [];

  return (
    <div className="h-full overflow-y-auto p-6 pb-20">
      <div className="section-head mb-4">
        <h2 className="section-title">Learning Ground</h2>
        <span className="readout !tracking-normal text-[var(--accent)]">{data?.total ?? 0} skills</span>
        {data?.lastLearned && (
          // No real cost tracking exists (g-030) - show the real "via" signal
          // when the run recorded one, but don't append a fabricated "$0";
          // capped routing can hit paid OpenRouter models now, so it isn't
          // even reliably true.
          <span className="readout !text-[0.5rem] normal-case tracking-normal text-zinc-600">
            last {data.lastLearned.slice(0, 10)}
            {data.lastVia ? ` · ${data.lastVia}` : ""}
          </span>
        )}
        <span className="rule" />
      </div>

      {learned.length === 0 ? (
        <div className="grid h-40 place-items-center text-center">
          <p className="max-w-sm text-sm text-[var(--muted)]">
            No lessons yet. The learning loop (`scripts/learn.py`) distills each agent&apos;s completed
            tasks into its `skills/` playbook.
          </p>
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
          {learned.map((g) => {
            const color = colorOf(g.agent);
            return (
              <div
                key={g.agent}
                className="ledger-card glass card"
                style={{ borderLeft: `3px solid ${color}` }}
              >
                <div className="mb-2 flex shrink-0 items-center gap-2 border-b border-[var(--line)] pb-2">
                  <span className="font-display font-semibold capitalize tracking-wide" style={{ color, fontSize: "var(--t-card)" }}>
                    {g.agent}
                  </span>
                  <span className="readout ml-auto !tracking-normal" style={{ color }}>
                    {g.count}
                  </span>
                  <span className="readout">skills</span>
                </div>
                <ul className="ledger-body">
                  {g.recent.length === 0 && g.recentLessons.length === 0 && (
                    <li className="text-[0.68rem] text-zinc-600">No distilled skills yet.</li>
                  )}
                  {g.recent.map((s, i) => (
                    <li key={`s-${i}`} className="ledger-entry">
                      <div className="truncate text-[0.65rem] font-semibold text-zinc-300">{s.title}</div>
                      <div className="mt-1 text-[0.72rem] leading-relaxed text-zinc-400">{s.body}</div>
                    </li>
                  ))}
                  {g.recentLessons.length > 0 && (
                    <li className="mt-1 border-t border-dashed border-[var(--line)] pt-1.5 text-[0.55rem] uppercase tracking-wide text-zinc-600">
                      recent lessons (undigested)
                    </li>
                  )}
                  {g.recentLessons.map((l, i) => (
                    <li key={`l-${i}`} className="ledger-entry">
                      <div className="flex items-baseline gap-1.5">
                        <span className="readout !text-[0.5rem] !tracking-normal normal-case" style={{ color }}>
                          {l.date}
                        </span>
                        <span className="truncate text-[0.6rem] text-zinc-600">{l.task}</span>
                      </div>
                      <div className="mt-1 text-[0.72rem] leading-relaxed text-zinc-500">
                        {l.lesson.replace(/^-\s*/, "")}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
