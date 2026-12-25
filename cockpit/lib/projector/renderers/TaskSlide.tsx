import { useEffect, useState } from "react";
import type { Slide } from "@/lib/projector/types";

export interface TaskSnapshot {
  id: string;
  agent?: string;
  agentColor?: string;
  desc?: string;
  col?: string;
  progress?: number;
  subtasks?: { n: number; desc: string; done: boolean }[];
}

/**
 * Every projection path (manual /project, the suggested-task chip, the
 * auto-present forced() task path) sends only { id } as the snapshot -
 * none of them hydrate desc/agent/progress/subtasks. Hydrate here, once,
 * by fetching /api/tasks and finding the task by id. A snapshot that
 * already carries `desc` is treated as pre-hydrated and rendered as-is,
 * with no fetch.
 */
function useHydratedTask(snap: TaskSnapshot): { task: TaskSnapshot; loading: boolean; notFound: boolean } {
  const isHydrated = typeof snap.desc === "string";
  const [fetched, setFetched] = useState<TaskSnapshot | null | undefined>(undefined);

  useEffect(() => {
    if (isHydrated) return;
    let alive = true;
    setFetched(undefined);
    fetch("/api/tasks")
      .then((r) => r.json())
      .then((data) => {
        if (!alive) return;
        const tasks = (data?.tasks ?? []) as TaskSnapshot[];
        const found = tasks.find((task) => task.id === snap.id);
        setFetched(found ?? null);
      })
      .catch(() => { if (alive) setFetched(null); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHydrated, snap.id]);

  if (isHydrated) return { task: snap, loading: false, notFound: false };
  if (fetched === undefined) return { task: snap, loading: true, notFound: false };
  if (fetched === null) return { task: snap, loading: false, notFound: true };
  return { task: fetched, loading: false, notFound: false };
}

export function TaskSlide({ slide }: { slide: Slide }) {
  const snap = (slide.snapshot ?? {}) as TaskSnapshot;
  const { task: t, loading, notFound } = useHydratedTask(snap);

  if (loading) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <span className="font-mono text-[10px]" style={{ color: "var(--muted)" }}>loading {snap.id}...</span>
      </div>
    );
  }
  if (notFound) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <span className="font-mono text-[10px]" style={{ color: "var(--muted)" }}>task {snap.id} not found</span>
      </div>
    );
  }

  const color = t.agentColor || "#22d3ee";
  const subtasks = t.subtasks ?? [];
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-2">
        <span className="font-mono text-[10px]" style={{ color: "var(--muted)" }}>{t.id}</span>
        {t.agent && (
          <span className="font-display text-[11px] tracking-wide" style={{ color }}>
            {t.agent}
          </span>
        )}
        {t.col && (
          <span className="ml-auto font-mono text-[9px] uppercase tracking-wide" style={{ color: "var(--muted)" }}>
            {t.col}
          </span>
        )}
      </div>
      <p className="text-sm leading-relaxed" style={{ color: "var(--text)" }}>{t.desc}</p>
      {typeof t.progress === "number" && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/5">
          <div
            className="h-full rounded-full"
            style={{ width: `${Math.min(100, Math.max(0, t.progress))}%`, background: color }}
          />
        </div>
      )}
      {subtasks.length > 0 && (
        <div className="flex flex-col gap-1.5 mt-1">
          {subtasks.map((s) => (
            <div key={s.n} className="flex items-center gap-2 text-[11.5px]">
              <span
                className="grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[3px] text-[8px]"
                style={{
                  border: `1px solid ${s.done ? "#4ade80" : "var(--line)"}`,
                  background: s.done ? "#4ade8022" : "transparent",
                  color: "#4ade80",
                }}
              >
                {s.done ? "✓" : ""}
              </span>
              <span style={{ color: s.done ? "var(--muted)" : "var(--text)", textDecoration: s.done ? "line-through" : "none" }}>
                {s.desc}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
