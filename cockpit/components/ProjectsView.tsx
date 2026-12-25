"use client";
import { useEffect, useState } from "react";
import type { Project } from "@/app/api/projects/route";

// status → pill treatment. "active" reads as "In flight" per the reference.
const STATUS_META: Record<
  Project["status"],
  { dot: string; label: string; pill: string; bg: string; border: string }
> = {
  active: { dot: "#82C91E", label: "In flight", pill: "#9be15d", bg: "rgba(130,201,30,0.10)", border: "rgba(130,201,30,0.32)" },
  favor: { dot: "#2DD4E8", label: "Favor", pill: "#5fdcef", bg: "rgba(45,212,232,0.10)", border: "rgba(45,212,232,0.30)" },
  parked: { dot: "#E8B92D", label: "Parked", pill: "#e8c24c", bg: "rgba(232,185,45,0.10)", border: "rgba(232,185,45,0.30)" },
  dormant: { dot: "#5b6675", label: "Dormant", pill: "#8b94a3", bg: "rgba(120,140,160,0.07)", border: "rgba(120,140,160,0.22)" },
};

const GROUP_ORDER: Project["status"][] = ["active", "favor", "parked", "dormant"];
const GROUP_LABEL: Record<Project["status"], string> = {
  active: "Active",
  favor: "Favor / collab",
  parked: "Parked",
  dormant: "Dormant",
};

// a project's accent = its status colour (the registry has no per-project hue)
const accentOf = (p: Project) => STATUS_META[p.status].dot;

// ---- live work joined onto a project (progress / team / lead) ------------
// tasks.json carries a `project` workstream label + agent + progress; the
// registry names are different (real repos), so the join is best-effort. We
// only render progress/team/lead when the join actually yields them - no
// fabricated numbers. Otherwise the card degrades to the registry row, which
// the mockup itself lacks.
type Task = { project?: string; agent?: string; agentColor?: string; progress?: number };
type Work = { progress: number | null; team: { initial: string; color: string }[]; lead: string | null };

function joinWork(project: Project, tasks: Task[]): Work {
  const matched = tasks.filter((t) => t.project === project.slug);
  if (matched.length === 0) return { progress: null, team: [], lead: null };

  const withProg = matched.filter((t) => typeof t.progress === "number");
  const progress = withProg.length
    ? Math.round(withProg.reduce((a, t) => a + (t.progress ?? 0), 0) / withProg.length)
    : null;

  // distinct agents → team; lead = agent on the most tasks
  const byAgent = new Map<string, { color: string; n: number }>();
  for (const t of matched) {
    if (!t.agent) continue;
    const cur = byAgent.get(t.agent) ?? { color: t.agentColor ?? "#2DD4E8", n: 0 };
    cur.n += 1;
    byAgent.set(t.agent, cur);
  }
  const team = [...byAgent.entries()].map(([agent, v]) => ({
    initial: agent.charAt(0).toUpperCase(),
    color: v.color,
  }));
  const lead = [...byAgent.entries()].sort((a, b) => b[1].n - a[1].n)[0]?.[0] ?? null;
  return { progress, team, lead: lead ? lead.charAt(0).toUpperCase() + lead.slice(1) : null };
}

function ProjectCard({
  project,
  work,
  i,
  onSelect,
}: {
  project: Project;
  work: Work;
  i: number;
  onSelect: (name: string) => void;
}) {
  const meta = STATUS_META[project.status];
  const accent = accentOf(project);
  return (
    <button
      onClick={() => onSelect(project.slug)}
      title={`Open ${project.name}`}
      className="rise group glass card relative overflow-hidden text-left transition-all duration-200 hover:border-[var(--line-strong)] hover:bg-white/[0.04] hover:-translate-y-0.5"
      style={{ animationDelay: `${Math.min(i, 14) * 35}ms`, borderTop: `2px solid ${accent}` }}
    >
      {/* header: name + tag (path-derived) | status pill */}
      <div className="mb-1.5 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div
            className="font-display font-semibold leading-tight text-[var(--text)]"
            style={{ fontSize: "var(--t-card)" }}
          >
            {project.name}
          </div>
          <div className="mt-0.5 truncate text-[var(--t-body-sm)] text-[var(--muted)]">
            {project.mac}
            {project.codegraph && (
              <span className="text-[var(--accent)]"> · codegraph</span>
            )}
          </div>
        </div>
        <span
          className="pill shrink-0"
          style={{ color: meta.pill, background: meta.bg, border: `1px solid ${meta.border}` }}
        >
          <span className="h-[5px] w-[5px] rounded-full" style={{ background: meta.dot }} />
          {meta.label}
        </span>
      </div>

      {/* progress bar - only when joined work yields it */}
      {work.progress !== null && (
        <div className="my-4 flex items-center gap-2.5">
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{ width: `${work.progress}%`, background: accent }}
            />
          </div>
          <span className="mono-num text-[0.78rem] font-semibold" style={{ color: accent }}>
            {work.progress}%
          </span>
        </div>
      )}

      {/* notes - the registry detail the mockup lacks */}
      <div className="mt-2 line-clamp-2 text-[var(--t-body-sm)] leading-snug text-[var(--muted)]">
        {project.notes}
      </div>

      {/* footer: team avatars + lead - only when joined work yields them */}
      {(work.team.length > 0 || work.lead) && (
        <div className="mt-4 flex items-end justify-between border-t border-[var(--line)] pt-3.5">
          {work.team.length > 0 ? (
            <div>
              <div className="readout mb-1.5">Team · {work.team.length}</div>
              <div className="flex">
                {work.team.slice(0, 5).map((m, j) => (
                  <span key={j} className="avatar" style={{ color: m.color }}>
                    {m.initial}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <span />
          )}
          {work.lead && (
            <div className="text-right">
              <div className="readout mb-1">Lead</div>
              <div className="font-display text-[0.78rem] font-semibold" style={{ color: accent }}>
                {work.lead}
              </div>
            </div>
          )}
        </div>
      )}
    </button>
  );
}

export function ProjectsView({ onSelectProject }: { onSelectProject: (name: string) => void }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);

  useEffect(() => {
    fetch("/api/projects")
      .then((r) => r.json())
      .then((d) => setProjects(d.projects ?? []))
      .catch(() => setProjects([]));
    fetch("/api/tasks")
      .then((r) => r.json())
      .then((d) => setTasks(d.tasks ?? []))
      .catch(() => setTasks([]));
  }, []);

  const grouped = GROUP_ORDER.map((status) => ({
    status,
    items: projects.filter((p) => p.status === status),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="h-full overflow-y-auto px-6 pt-6 pb-20 lg:px-7">
      <div className="mb-6">
        <h1 className="font-display font-bold leading-tight" style={{ fontSize: "var(--t-page)" }}>
          Projects
        </h1>
        <p className="mt-1 text-[var(--t-body)] text-[var(--muted)]">
          All work in flight, across the second brain. Drill into any one.
        </p>
      </div>

      {grouped.map((g) => (
        <div key={g.status} className="mb-8">
          <div className="section-head">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ background: STATUS_META[g.status].dot }}
            />
            <span className="section-title">{GROUP_LABEL[g.status]}</span>
            <span className="readout text-[var(--muted)]">{g.items.length}</span>
            <span className="rule" />
          </div>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {g.items.map((p, i) => (
              <ProjectCard
                key={p.name}
                project={p}
                work={joinWork(p, tasks)}
                i={i}
                onSelect={onSelectProject}
              />
            ))}
          </div>
        </div>
      ))}
      {grouped.length === 0 && (
        <div className="grid h-full place-items-center text-[var(--t-body)] text-[var(--muted)]">
          No projects found.
        </div>
      )}
    </div>
  );
}
