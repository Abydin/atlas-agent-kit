"use client";
import { useEffect, useState } from "react";
import type { Project } from "@/app/api/projects/route";
import { computeTeam } from "@/lib/projectTeam";

type Commit = { hash: string; date: string; subject: string };
type MemoryEntry = { name: string; description: string; type: string };
type ProjectTask = {
  id: string;
  desc: string;
  col: string;
  priority: string | null;
  agent: string | null;
  updatedAt: string | null;
};
type DirEntry = { name: string; type: "dir" | "file" };
type LatestReport = { agent: string; status: string; summary: string; ts: string } | null;
type Detail = {
  project: Project;
  commits: Commit[];
  memory: MemoryEntry[];
  onThisMac: boolean;
  tasks?: ProjectTask[];
  directoryTree?: DirEntry[];
  latestReport?: LatestReport;
};

// Column display order + colour. "done"/"cancelled" are terminal.
const COL_ORDER = ["in-progress", "review", "blocked", "todo", "backlog", "done", "cancelled"];
const COL_META: Record<string, { label: string; color: string }> = {
  "in-progress": { label: "In progress", color: "#2DD4E8" },
  review: { label: "Review", color: "#818cf8" },
  blocked: { label: "Blocked", color: "#e8552d" },
  todo: { label: "To do", color: "#E8B92D" },
  backlog: { label: "Backlog", color: "#5b6675" },
  done: { label: "Done", color: "#82C91E" },
  cancelled: { label: "Cancelled", color: "#5b6675" },
};

const STATUS_COLOR: Record<Project["status"], string> = {
  active: "#82C91E",
  favor: "#2DD4E8",
  parked: "#E8B92D",
  dormant: "#5b6675",
};

const STATUS_BORDER: Record<Project["status"], string> = {
  active: "rgba(130,201,30,0.4)",
  favor: "rgba(45,212,232,0.4)",
  parked: "rgba(232,185,45,0.4)",
  dormant: "rgba(91,102,117,0.35)",
};

const MEM_TYPE_COLOR: Record<string, string> = {
  feedback: "#E8B92D",
  project: "#2DD4E8",
  reference: "#82C91E",
  user: "var(--accent)",
};

// Progress % derives from task completion: done / (total non-cancelled).
function computeProgress(tasks: ProjectTask[]): { pct: number; done: number; active: number } {
  const active = tasks.filter((t) => t.col !== "cancelled");
  const done = active.filter((t) => t.col === "done").length;
  const pct = active.length === 0 ? 0 : Math.round((done / active.length) * 100);
  return { pct, done, active: active.length };
}

// ── Gap g-038 resolution ────────────────────────────────────────────────────
// - Lead/Team: derived from the project's own task agent-assignments (the agents
//   who actually worked this project ARE its team) via lib/projectTeam.ts.
// - Directory tree: real top-level listing of the project's path, from the
//   API (dirTree() in app/api/project/route.ts) - empty when not onThisMac.
// - Latest report: newest dispatch-ledger entry whose taskId belongs to this
//   project, joined server-side (app/api/project/route.ts latestReportForTasks).
// - Discoveries: genuinely no data source anywhere in the codebase (no
//   "discoveries" concept exists outside gap tracking itself) - left omitted
//   rather than showing a fabricated or permanently-empty panel.

export function ProjectProfile({ name, onClose }: { name: string | null; onClose: () => void }) {
  const [d, setD] = useState<Detail | null>(null);

  useEffect(() => {
    if (!name) { setD(null); return; }
    setD(null);
    fetch(`/api/project?slug=${encodeURIComponent(name)}`)
      .then((r) => r.json())
      .then(setD)
      .catch(() => {});
  }, [name]);

  if (!name) return null;

  const status = d?.project.status ?? "active";
  const color = STATUS_COLOR[status] ?? "#2DD4E8";
  const accentBg = `${color}12`;
  const displayName = d?.project.name || name;

  // derive a readable status label
  const statusLabel = status.toUpperCase();

  const tasks = d?.tasks ?? [];
  const progress = computeProgress(tasks);
  const grouped = COL_ORDER.map((col) => ({
    col,
    items: tasks.filter((t) => t.col === col),
  })).filter((g) => g.items.length > 0);

  const { team, lead } = computeTeam(tasks);
  const directoryTree = d?.directoryTree ?? [];
  const latestReport = d?.latestReport ?? null;

  return (
    <div
      className="view-enter min-h-full w-full"
      style={{ padding: "22px 26px 44px", display: "flex", flexDirection: "column", gap: 20 }}
    >
      {/* ── Back nav ──────────────────────────────────────────────────────── */}
      <button
        onClick={onClose}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          fontFamily: "var(--font-mono)",
          fontWeight: 500,
          fontSize: 10.5,
          color: "var(--muted)",
          cursor: "pointer",
          background: "none",
          border: "none",
          padding: 0,
          width: "fit-content",
          letterSpacing: "0.04em",
        }}
      >
        &#8592; Projects
      </button>

      {/* ── Hero card ─────────────────────────────────────────────────────── */}
      <div
        style={{
          padding: "22px 24px",
          background: `linear-gradient(135deg, ${accentBg}, var(--panel))`,
          border: "1px solid var(--line)",
          borderTop: `2px solid ${color}`,
          borderRadius: 16,
        }}
      >
        {/* top row: name + status badge */}
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
          <div>
            <div
              style={{
                fontFamily: "var(--font-display)",
                fontWeight: 700,
                fontSize: 28,
                letterSpacing: "-0.01em",
                color,
              }}
            >
              {displayName}
            </div>
            {/* mac + codegraph tag line - stands in for reference .tag */}
            {d && (
              <div
                style={{
                  fontFamily: "var(--font-display)",
                  fontWeight: 400,
                  fontSize: 13,
                  color: "var(--muted)",
                  marginTop: 3,
                }}
              >
                {d.project.mac}{d.project.codegraph ? " · codegraph" : ""}
              </div>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontWeight: 600,
                fontSize: 9.5,
                letterSpacing: "0.04em",
                color,
                padding: "5px 11px",
                border: `1px solid ${STATUS_BORDER[status] ?? "var(--line)"}`,
                borderRadius: 20,
              }}
            >
              {statusLabel}
            </span>
          </div>
        </div>

        {/* path row */}
        {d?.project.path && (
          <div
            style={{
              marginTop: 14,
              fontFamily: "var(--font-mono)",
              fontSize: 11,
              color: "var(--muted)",
              background: "rgba(0,0,0,0.2)",
              borderRadius: 8,
              padding: "6px 10px",
              wordBreak: "break-all",
            }}
          >
            {d.project.path}
          </div>
        )}

        {/* progress bar - derived from task completion */}
        {d && progress.active > 0 && (
          <div style={{ marginTop: 16 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                marginBottom: 6,
              }}
            >
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontWeight: 600,
                  fontSize: 9.5,
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "var(--muted)",
                }}
              >
                Progress
              </span>
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontWeight: 600,
                  fontSize: 12,
                  color,
                }}
              >
                {progress.pct}% · {progress.done}/{progress.active} done
              </span>
            </div>
            <div
              style={{
                height: 6,
                borderRadius: 4,
                background: "rgba(0,0,0,0.25)",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${progress.pct}%`,
                  height: "100%",
                  background: color,
                  transition: "width 0.3s ease",
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* ── Two-column: Current state + Activity - stacks below sm ────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2" style={{ gap: 18, alignItems: "start" }}>

        {/* Current state / notes */}
        <div
          style={{
            padding: "18px 20px",
            background: "var(--panel)",
            border: "1px solid var(--line)",
            borderRadius: 14,
          }}
        >
          <div
            style={{
              fontFamily: "var(--font-mono)",
              fontWeight: 600,
              fontSize: 10,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "var(--muted)",
              marginBottom: 12,
            }}
          >
            Current state
          </div>
          {!d ? (
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)", opacity: 0.5 }}>
              loading...
            </div>
          ) : d.project.notes ? (
            <div
              style={{
                fontFamily: "var(--font-display)",
                fontWeight: 400,
                fontSize: 13.5,
                color: "#c9ced6",
                lineHeight: 1.6,
              }}
            >
              {d.project.notes}
            </div>
          ) : (
            <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "var(--muted)" }}>
              No notes recorded for this project.
            </div>
          )}
        </div>

        {/* Recent activity - real git log */}
        <div
          style={{
            padding: "18px 20px",
            background: "var(--panel)",
            border: "1px solid var(--line)",
            borderRadius: 14,
          }}
        >
          <div
            style={{
              fontFamily: "var(--font-mono)",
              fontWeight: 600,
              fontSize: 10,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "var(--muted)",
              marginBottom: 12,
            }}
          >
            Recent activity
          </div>
          {!d ? (
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)", opacity: 0.5 }}>
              loading...
            </div>
          ) : !d.onThisMac ? (
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)" }}>
              Lives on {d.project.mac} - git history not readable from this Mac.
            </div>
          ) : d.commits.length === 0 ? (
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)" }}>
              No git history found.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {d.commits.slice(0, 6).map((c) => (
                <div key={c.hash}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 3 }}>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--muted)" }}>
                      {c.hash}
                    </span>
                    <span
                      style={{
                        fontFamily: "var(--font-display)",
                        fontWeight: 600,
                        fontSize: 11,
                        color: "var(--text)",
                      }}
                    >
                      {c.date}
                    </span>
                  </div>
                  <div
                    style={{
                      fontFamily: "var(--font-display)",
                      fontSize: 12.5,
                      color: "#c9ced6",
                      lineHeight: 1.4,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {c.subject}
                  </div>
                  <div style={{ height: 1, background: "var(--line)", marginTop: 8 }} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── Two-column: Team + Directory - stacks below sm ─────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2" style={{ gap: 18, alignItems: "start" }}>

        {/* Team - real agents derived from this project's task assignments (g-038) */}
        <div style={{ padding: "18px 20px", background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14 }}>
          <div style={{ fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--muted)", marginBottom: 12 }}>
            Team
          </div>
          {!d ? (
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)", opacity: 0.5 }}>loading...</div>
          ) : team.length === 0 ? (
            <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "var(--muted)" }}>
              No agents assigned to this project&apos;s tasks yet.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {lead && (
                <div style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--muted)" }}>
                  LEAD <span style={{ color, fontWeight: 600, textTransform: "capitalize" }}>{lead}</span>
                </div>
              )}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {team.map((g) => (
                  <span
                    key={g}
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: 11,
                      fontWeight: 500,
                      color: "#c9ced6",
                      textTransform: "capitalize",
                      padding: "5px 11px",
                      background: "rgba(0,0,0,0.2)",
                      border: `1px solid ${g === lead ? color : "var(--line)"}`,
                      borderRadius: 8,
                    }}
                  >
                    {g}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Directory - real top-level listing of the project's path (g-038) */}
        <div style={{ padding: "18px 20px", background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14 }}>
          <div style={{ fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--muted)", marginBottom: 12 }}>
            Directory
          </div>
          {!d ? (
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)", opacity: 0.5 }}>loading...</div>
          ) : !d.onThisMac ? (
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)" }}>
              Lives on {d.project.mac} - filesystem not readable from this Mac.
            </div>
          ) : directoryTree.length === 0 ? (
            <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "var(--muted)" }}>
              Path not found on disk.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 5, maxHeight: 160, overflowY: "auto" }}>
              {directoryTree.map((e) => (
                <div key={e.name} style={{ display: "flex", alignItems: "center", gap: 7, fontFamily: "var(--font-mono)", fontSize: 11.5, color: e.type === "dir" ? "#c9ced6" : "var(--muted)" }}>
                  <span style={{ opacity: 0.6 }}>{e.type === "dir" ? "▸" : "·"}</span>
                  {e.name}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── Latest report - newest dispatch for this project's tasks (g-038) ── */}
      <div style={{ padding: "18px 20px", background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14 }}>
        <div style={{ fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--muted)", marginBottom: 12 }}>
          Latest report
        </div>
        {!d ? (
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)", opacity: 0.5 }}>loading...</div>
        ) : !latestReport ? (
          <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "var(--muted)" }}>
            No dispatches recorded for this project yet.
          </div>
        ) : (
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 5 }}>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 600, color, textTransform: "capitalize" }}>
                {latestReport.agent}
              </span>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--muted)" }}>
                {new Date(latestReport.ts).toLocaleString()} · {latestReport.status}
              </span>
            </div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "#c9ced6", lineHeight: 1.5 }}>
              {latestReport.summary}
            </div>
          </div>
        )}
      </div>

      {/* ── Tasks - per-project, grouped by column ────────────────────────── */}
      <div
        style={{
          padding: "18px 20px",
          background: "var(--panel)",
          border: "1px solid var(--line)",
          borderRadius: 14,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            marginBottom: 14,
          }}
        >
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontWeight: 600,
              fontSize: 10,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "var(--muted)",
            }}
          >
            Tasks
          </span>
          {d && tasks.length > 0 && (
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--muted)" }}>
              {tasks.length} total · {progress.pct}% complete
            </span>
          )}
        </div>
        {!d ? (
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)", opacity: 0.5 }}>
            loading...
          </div>
        ) : tasks.length === 0 ? (
          <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "var(--muted)" }}>
            No tasks tracked for this project yet.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            {grouped.map((g) => {
              const meta = COL_META[g.col] ?? { label: g.col, color: "var(--muted)" };
              return (
                <div key={g.col}>
                  <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 8 }}>
                    <span style={{ height: 8, width: 8, borderRadius: 4, background: meta.color }} />
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontWeight: 600,
                        fontSize: 10,
                        letterSpacing: "0.05em",
                        textTransform: "uppercase",
                        color: meta.color,
                      }}
                    >
                      {meta.label}
                    </span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--muted)" }}>
                      {g.items.length}
                    </span>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 8 }}>
                    {g.items.map((t) => (
                      <div
                        key={t.id}
                        style={{
                          padding: "9px 12px",
                          background: "rgba(0,0,0,0.2)",
                          border: `1px solid ${meta.color}22`,
                          borderRadius: 10,
                          opacity: g.col === "done" || g.col === "cancelled" ? 0.7 : 1,
                        }}
                      >
                        <div
                          style={{
                            fontFamily: "var(--font-display)",
                            fontWeight: 400,
                            fontSize: 12.5,
                            color: g.col === "done" ? "var(--muted)" : "#c9ced6",
                            lineHeight: 1.4,
                            textDecoration: g.col === "cancelled" ? "line-through" : "none",
                          }}
                        >
                          {t.desc || t.id}
                        </div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            marginTop: 6,
                            fontFamily: "var(--font-mono)",
                            fontSize: 9.5,
                            color: "var(--muted)",
                          }}
                        >
                          <span>{t.id}</span>
                          {t.agent && <span style={{ textTransform: "capitalize" }}>{t.agent}</span>}
                          {t.priority && (
                            <span
                              style={{
                                padding: "1px 5px",
                                borderRadius: 6,
                                border: "1px solid var(--line)",
                              }}
                            >
                              {t.priority}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Knowledge - saved memories ────────────────────────────────────── */}
      <div
        style={{
          padding: "18px 20px",
          background: "var(--panel)",
          border: "1px solid var(--line)",
          borderRadius: 14,
        }}
      >
        <div
          style={{
            fontFamily: "var(--font-mono)",
            fontWeight: 600,
            fontSize: 10,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            color: "var(--muted)",
            marginBottom: 14,
          }}
        >
          Knowledge
        </div>
        {!d ? (
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)", opacity: 0.5 }}>
            loading...
          </div>
        ) : d.memory.length === 0 ? (
          <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "var(--muted)" }}>
            No saved memories for this project yet.
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 10 }}>
            {d.memory.map((m, i) => {
              const tc = MEM_TYPE_COLOR[m.type] ?? "var(--muted)";
              return (
                <div
                  key={i}
                  style={{
                    padding: "10px 14px",
                    background: "rgba(0,0,0,0.2)",
                    border: `1px solid ${tc}33`,
                    borderRadius: 12,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: m.description ? 5 : 0 }}>
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontWeight: 600,
                        fontSize: 8,
                        letterSpacing: "0.07em",
                        color: tc,
                      }}
                    >
                      {m.type.toUpperCase()}
                    </span>
                    <span
                      style={{
                        fontFamily: "var(--font-display)",
                        fontWeight: 600,
                        fontSize: 12.5,
                        color: "var(--text)",
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      {m.name}
                    </span>
                  </div>
                  {m.description && (
                    <div
                      style={{
                        fontFamily: "var(--font-display)",
                        fontWeight: 400,
                        fontSize: 12,
                        color: "#c9ced6",
                        lineHeight: 1.4,
                      }}
                    >
                      {m.description}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
