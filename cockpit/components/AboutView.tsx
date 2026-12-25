"use client";
import { useEffect, useState } from "react";

// ── Gap g-039 resolution ─────────────────────────────────────────────────────
// - profile.stats: Tasks (real count from /api/tasks) + Decisions (real count
//   of rulings from /api/agents/rulings) + Uptime (real cockpit process uptime
//   from /api/health, same fmt() pattern as OverviewView's Uptime tile, g-002)
//   now wired. Sessions has no source anywhere (no session log exists) - left
//   an honest "-".
// - profile.tenure (how long Atlas has been running) - no start-date is
//   recorded anywhere; left blank rather than invented.
// - profile.about (about me prose) - derived from CLAUDE.md persona section; not parsed
// - per-goal pct, barColor, dueLabel, assigned agents - goals are free-form
//   paragraph text (atlas-session.md "Open items"), not structured with a
//   measurable % or due date anywhere - left honest empty ("-").
// - achievements (mark, label, sub) - no source for a distinct icon/mark per
//   achievement; the decorative checkmark is UI chrome, not fabricated data.
// These are noted for the gaps registry; no fabrication.

interface Milestone {
  label: string;
  date?: string;
}

const GOLD = "#E6C24C";

// ── Skeleton ──────────────────────────────────────────────────────────────────
function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {Array.from({ length: lines }).map((_, i) => (
        <div
          key={i}
          style={{
            height: 12,
            borderRadius: 6,
            background: "rgba(255,255,255,0.05)",
            width: `${70 + (i % 3) * 10}%`,
            animation: "pulse 1.5s ease-in-out infinite",
          }}
        />
      ))}
    </div>
  );
}

// ── Main view ─────────────────────────────────────────────────────────────────
export function AboutView() {
  const [rules, setRules] = useState<string[]>([]);
  const [goals, setGoals] = useState<string[]>([]);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [rulesState, setRulesState] = useState<"idle" | "loading" | "ok" | "err">("idle");
  const [goalsState, setGoalsState] = useState<"idle" | "loading" | "ok" | "err">("idle");
  const [milestonesState, setMilestonesState] = useState<"idle" | "loading" | "ok" | "err">("idle");

  useEffect(() => {
    setRulesState("loading");
    fetch("/api/about/rules")
      .then((r) => r.json())
      .then((d) => { setRules(d.rules ?? []); setRulesState("ok"); })
      .catch(() => setRulesState("err"));
  }, []);

  useEffect(() => {
    setGoalsState("loading");
    fetch("/api/about/goals")
      .then((r) => r.json())
      .then((d) => { setGoals(d.goals ?? []); setGoalsState("ok"); })
      .catch(() => setGoalsState("err"));
  }, []);

  useEffect(() => {
    setMilestonesState("loading");
    fetch("/api/about/milestones")
      .then((r) => r.json())
      .then((d) => { setMilestones(d.milestones ?? []); setMilestonesState("ok"); })
      .catch(() => setMilestonesState("err"));
  }, []);

  // Stat chips (g-039): Tasks + Decisions are real counts; Uptime is the real
  // cockpit process uptime (same source + fmt() as OverviewView's Uptime
  // tile, g-002). Sessions has no source anywhere - stays "-".
  const [taskCount, setTaskCount] = useState<string>("-");
  const [decisionCount, setDecisionCount] = useState<string>("-");
  const [uptime, setUptime] = useState<string>("-");

  useEffect(() => {
    fetch("/api/tasks")
      .then((r) => r.json())
      .then((d) => setTaskCount(String((d.tasks ?? []).length)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch("/api/agents/rulings")
      .then((r) => r.json())
      .then((d) => setDecisionCount(String((d.rulings ?? []).length)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const fmt = (s: number) => {
      if (s < 60) return `${Math.floor(s)}s`;
      if (s < 3600) return `${Math.floor(s / 60)}m`;
      return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
    };
    fetch("/api/health")
      .then((r) => r.json())
      .then((d) => { if (typeof d.uptimeSeconds === "number") setUptime(fmt(d.uptimeSeconds)); })
      .catch(() => {});
  }, []);

  return (
    <div style={{ padding: "22px 26px 44px", maxWidth: 1100 }}>

      {/* ── Hero / identity card ─────────────────────────────────────────── */}
      <div
        className="flex flex-col sm:flex-row sm:items-center"
        style={{
          gap: 18,
          padding: "20px 22px",
          background: `linear-gradient(135deg, rgba(230,194,76,0.1), var(--panel))`,
          border: "1px solid var(--line)",
          borderLeft: `2px solid ${GOLD}`,
          borderRadius: 16,
          marginBottom: 22,
        }}
      >
        {/* Avatar - Atlas sigil */}
        <div
          style={{
            width: 62,
            height: 62,
            borderRadius: "50%",
            background: "radial-gradient(circle at 35% 30%, #f0d878, #b8902a 75%)",
            boxShadow: "0 0 26px rgba(230,194,76,0.4)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#3a2c06" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <ellipse cx="12" cy="12" rx="4" ry="9" />
            <line x1="3" y1="9" x2="21" y2="9" />
            <line x1="3" y1="15" x2="21" y2="15" />
          </svg>
        </div>

        {/* Identity */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontFamily: "var(--font-display)",
              fontWeight: 700,
              fontSize: 26,
              letterSpacing: "-0.01em",
              color: "var(--text)",
            }}
          >
            Atlas
          </div>
          <div
            style={{
              fontFamily: "var(--font-mono)",
              fontWeight: 500,
              fontSize: 12,
              color: GOLD,
              letterSpacing: "0.02em",
              marginTop: 2,
            }}
          >
            Orchestrator · Persistent AI for the user
          </div>
          <div
            style={{
              fontFamily: "var(--font-mono)",
              fontWeight: 400,
              fontSize: 11,
              color: "var(--muted)",
              marginTop: 5,
            }}
          >
            {/* Gap: tenure - no uptime source; left blank */}
            Atlas HQ · Claude Opus 4.8 · Next.js / Node
          </div>
        </div>

        {/* Stat chips - Tasks/Decisions/Uptime are real (g-039); Sessions has no source */}
        <div className="flex flex-wrap" style={{ gap: 8 }}>
          {[
            { value: "-", label: "Sessions" },
            { value: taskCount, label: "Tasks" },
            { value: decisionCount, label: "Decisions" },
            { value: uptime, label: "Uptime" },
          ].map((s) => (
            <div
              key={s.label}
              style={{
                textAlign: "center",
                padding: "10px 16px",
                background: "rgba(0,0,0,0.25)",
                border: "1px solid var(--line)",
                borderRadius: 11,
              }}
            >
              <div
                style={{
                  fontFamily: "var(--font-display)",
                  fontWeight: 700,
                  fontSize: 19,
                  color: "var(--text)",
                }}
              >
                {s.value}
              </div>
              <div
                style={{
                  fontFamily: "var(--font-mono)",
                  fontWeight: 500,
                  fontSize: 8.5,
                  letterSpacing: "0.05em",
                  textTransform: "uppercase",
                  color: "var(--muted)",
                  marginTop: 2,
                }}
              >
                {s.label}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Two-col: About me + My rules ──────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2" style={{ gap: 18, marginBottom: 18 }}>

        {/* About me - Gap: about prose not parsed; showing purpose statement */}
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
            About me
          </div>
          <div
            style={{
              fontFamily: "var(--font-display)",
              fontWeight: 400,
              fontSize: 14,
              color: "#c9ced6",
              lineHeight: 1.6,
            }}
          >
            Atlas is the user&apos;s persistent AI - a multi-machine, cross-project orchestrator running
            memory, strategy, and the whole pantheon of specialist agents. Weary commander, quiet authority,
            carries everything so the human doesn&apos;t have to.
          </div>
        </div>

        {/* My rules - standing orders from CLAUDE.md */}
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
            My rules <span style={{ color: "var(--muted)", fontWeight: 400 }}>· standing orders</span>
          </div>
          {rulesState === "loading" && <Skeleton lines={5} />}
          {rulesState === "err" && (
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "#f87171" }}>
              Could not read CLAUDE.md
            </div>
          )}
          {rulesState === "ok" && rules.length === 0 && (
            <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "var(--muted)" }}>
              No rules parsed.
            </div>
          )}
          {rulesState === "ok" && rules.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
              {rules.map((r, i) => (
                <div key={i} style={{ display: "flex", gap: 11, alignItems: "baseline" }}>
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontWeight: 600,
                      fontSize: 10,
                      color: GOLD,
                      flexShrink: 0,
                    }}
                  >
                    {String(i + 1).padStart(2, "0")}.
                  </span>
                  <span
                    style={{
                      fontFamily: "var(--font-display)",
                      fontWeight: 400,
                      fontSize: 13,
                      color: "#c9ced6",
                      lineHeight: 1.45,
                    }}
                  >
                    {r}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── Goals ─────────────────────────────────────────────────────────── */}
      <div
        style={{
          padding: "18px 20px",
          background: "var(--panel)",
          border: "1px solid var(--line)",
          borderRadius: 14,
          marginBottom: 18,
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
            marginBottom: 16,
          }}
        >
          Goals
        </div>
        {goalsState === "loading" && <Skeleton lines={4} />}
        {goalsState === "err" && (
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "#f87171" }}>
            Could not read atlas-session.md
          </div>
        )}
        {goalsState === "ok" && goals.length === 0 && (
          <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "var(--muted)" }}>
            No open items found.
          </div>
        )}
        {goalsState === "ok" && goals.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {goals.map((g, i) => (
              <div key={i}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
                  <span
                    style={{
                      fontFamily: "var(--font-display)",
                      fontWeight: 600,
                      fontSize: 14,
                      color: "var(--text)",
                      flex: 1,
                    }}
                  >
                    {g}
                  </span>
                  {/* Gap: per-goal pct, dueLabel, assigned agents - no source */}
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontWeight: 600,
                      fontSize: 9,
                      letterSpacing: "0.05em",
                      color: "var(--muted)",
                    }}
                  >
                    -
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div
                    style={{
                      flex: 1,
                      height: 6,
                      background: "rgba(255,255,255,0.06)",
                      borderRadius: 4,
                      overflow: "hidden",
                    }}
                  >
                    {/* Gap: no real pct - bar shown at 0 width, honest empty state */}
                    <div style={{ width: 0, height: "100%", background: GOLD, borderRadius: 4 }} />
                  </div>
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontWeight: 600,
                      fontSize: 11,
                      color: "var(--muted)",
                      width: 38,
                      textAlign: "right",
                    }}
                  >
                    -
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── Achievements (= Milestones shipped) ───────────────────────────── */}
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
            marginBottom: 16,
          }}
        >
          Achievements
        </div>
        {milestonesState === "loading" && <Skeleton lines={4} />}
        {milestonesState === "err" && (
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "#f87171" }}>
            Could not load milestones
          </div>
        )}
        {milestonesState === "ok" && milestones.length === 0 && (
          <div style={{ fontFamily: "var(--font-display)", fontSize: 13, color: "var(--muted)" }}>
            No milestones found.
          </div>
        )}
        {milestonesState === "ok" && milestones.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3" style={{ gap: 12 }}>
            {milestones.map((m, i) => (
              <div
                key={i}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: 14,
                  background: "rgba(0,0,0,0.22)",
                  border: "1px solid var(--line)",
                  borderRadius: 12,
                }}
              >
                {/* Gap: achievement mark/icon - no source; using checkmark */}
                <span
                  style={{
                    width: 38,
                    height: 38,
                    borderRadius: 11,
                    background: "rgba(255,255,255,0.03)",
                    border: `1px solid ${GOLD}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontFamily: "var(--font-display)",
                    fontWeight: 600,
                    fontSize: 18,
                    color: GOLD,
                    flexShrink: 0,
                  }}
                >
                  ✓
                </span>
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontFamily: "var(--font-display)",
                      fontWeight: 600,
                      fontSize: 13,
                      color: "var(--text)",
                      lineHeight: 1.35,
                    }}
                  >
                    {m.label}
                  </div>
                  {m.date && (
                    <div
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontWeight: 400,
                        fontSize: 10.5,
                        color: "var(--muted)",
                        marginTop: 2,
                      }}
                    >
                      {m.date}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

    </div>
  );
}
