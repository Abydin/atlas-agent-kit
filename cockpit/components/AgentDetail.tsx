"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import type { PendingPrompt } from "@/lib/bridge";
import { useAgentProjects } from "@/lib/clientHooks";

// ── Identity registry ─────────────────────────────────────────────────────────
// symbol/soul are presentation flavor with no live source (not in PANTHEON.md
// or any AGENT.md field) - kept static. role/color/status/description ARE
// live-sourced facts and get overridden by /api/agents at render time (see
// liveAgentMap in AgentDetail below) so this table can't silently drift from the
// real roster (g-023). description/soul are optional: some agents (e.g.
// Prometheus) have no narrative "You are ..." line in their AGENT.md, and an
// honest absence beats an invented quote.
type AgentMeta = {
  id: string;
  name: string;
  role: string;
  color: string;
  symbol: string;
  description?: string;
  soul?: string;
  status: "CORE" | "ACTIVE" | "FUTURE";
};

const AGENT_REGISTRY: AgentMeta[] = [
  {
    id: "atlas",
    name: "Atlas",
    role: "Orchestrator",
    color: "#2DD4E8",
    symbol: "◎",
    description: "Atlas is the persistent AI for the user - memory, strategy, coordination across all projects and machines.",
    soul: "Weary commander - brooding, quiet authority, carries everything alone.",
    status: "CORE",
  },
  {
    id: "athena",
    name: "Athena",
    role: "Architect",
    color: "#818CF8",
    symbol: "⬡",
    description: "Plans and reviews; decides HOW before Hephaestus builds. The blueprint before the forge.",
    soul: "Precise, low-key superior - never wrong, insufferably calm.",
    status: "ACTIVE",
  },
  {
    id: "hephaestus",
    name: "Hephaestus",
    role: "Builder",
    color: "#FB923C",
    symbol: "⚒",
    description: "Writes and ships code; the primary implementer. No sloppy joins, no leftover scaffolding.",
    soul: "Gruff introvert - mumbles, hates meetings, loves problems.",
    status: "ACTIVE",
  },
  {
    id: "aphrodite",
    name: "Aphrodite",
    role: "Designer",
    color: "#F472B6",
    symbol: "✦",
    description: "Polishes UI; spacing, hierarchy, color, motion, accessibility - distinctive production-grade design.",
    soul: "Smooth, secretly cutting - elegant, persuasive, destroys you with a compliment.",
    status: "ACTIVE",
  },
  {
    id: "hermes",
    name: "Hermes",
    role: "Scout / Researcher",
    color: "#FDE047",
    symbol: "⚡",
    description: "Fetches web intelligence, docs, prior art, briefings. Does not build - only informs.",
    soul: "Chaotic funny - speed-talking, impulsive, lovable menace.",
    status: "ACTIVE",
  },
  {
    id: "hestia",
    name: "Hestia",
    role: "Maintenance",
    color: "#4ADE80",
    symbol: "♨",
    description: "Keeps systems healthy - deps, crons, drift-guard, Example App. Surfaces drift early.",
    soul: "Steady, quietly sassy - mother energy, sharp tongue, keeps the place running.",
    status: "ACTIVE",
  },
  {
    id: "mnemosyne",
    name: "Mnemosyne",
    role: "Memory-Keeper",
    color: "#A78BFA",
    symbol: "◈",
    description: "Distills sessions into memory; keeps the knowledge fresh. The self-improving loop.",
    soul: "Ancient, slightly eerie - soft-spoken, remembers everything you wish she didn't.",
    status: "ACTIVE",
  },
  {
    id: "calliope",
    name: "Calliope",
    role: "Writer",
    color: "#FB7185",
    symbol: "✒",
    description: "Drafts PRs, emails, docs, release notes - tight and clear. Does not send without approval.",
    soul: "Lyrical, dramatic - feels everything too much, romantic, prone to sulking.",
    status: "ACTIVE",
  },
  {
    id: "pheme",
    name: "Pheme",
    role: "Brand",
    color: "#FBBF24",
    symbol: "◉",
    description: "Brand and content strategy - what, where, why to post. Never posts without the user's approval.",
    soul: "Expressive, gossip-coded - lives for the story, exaggerates but means well.",
    status: "ACTIVE",
  },
  {
    id: "plutus",
    name: "Plutus",
    role: "Business",
    color: "#34D399",
    symbol: "◆",
    description: "Offer, pricing, positioning, sales scripts, deal economics. Consequential calls escalate to the user.",
    soul: "Slick, tired - smooth closer who's seen too much, jaded but charming.",
    status: "ACTIVE",
  },
  {
    id: "auxesis",
    name: "Auxesis",
    role: "Growth",
    color: "#2DD4BF",
    symbol: "↗",
    description: "Growth experiments, funnels, acquisition and retention loops. Works with Apollo, Pheme, Plutus.",
    soul: "Upbeat, secretly anxious - golden-retriever energy, fuels others, collapses alone.",
    status: "ACTIVE",
  },
  {
    id: "phobos",
    name: "Phobos",
    role: "Foresight",
    color: "#F87171",
    symbol: "⚠",
    description: "Pre-mortem, failure-mode ranking, rollback plans. Ares attacks the perimeter; Phobos foresees the failure.",
    soul: "Anxious oracle - sees the failure before it happens, and can't NOT see it.",
    status: "ACTIVE",
  },
  {
    id: "ares",
    name: "Ares",
    role: "Security",
    color: "#DC2626",
    symbol: "⚔",
    description: "Red-team, CTF, pentest, reverse engineering - authorized targets only. Does not act without explicit tasking.",
    soul: "Intense, prickly - always ready for a fight, fiercely loyal, terrible at softness.",
    status: "FUTURE",
  },
  {
    id: "apollo",
    name: "Apollo",
    role: "Analytics",
    color: "#38BDF8",
    symbol: "◑",
    description: "Queries PostHog, turns raw numbers into actionable insight. Forecasts with honest uncertainty.",
    soul: "Cocky, sunny - confident to arrogance, but earns it.",
    status: "ACTIVE",
  },
  // Asclepius and Prometheus were missing from this table entirely (g-023
  // audit finding) - their AgentDetail pages rendered blank. Added from the
  // real roster (PANTHEON.md) + their own AGENT.md charters.
  {
    id: "asclepius",
    name: "Asclepius",
    role: "Debugger / QA",
    color: "#2F9E44",
    symbol: "⚚",
    description: "Diagnoses sick code and makes it well. Finds the root cause before touching a fix.",
    soul: "Calm, methodical, evidence-driven - never calls a patient cured without proof.",
    status: "ACTIVE",
  },
  {
    id: "prometheus",
    name: "Prometheus",
    role: "Agent-forger",
    color: "#FCC419",
    symbol: "🜂",
    status: "ACTIVE",
    // No narrative "You are ..." line in prometheus/AGENT.md to quote - left
    // undefined rather than invented; falls back to the live description
    // (or the "-" placeholder) at render time.
  },
];

// ── Voice assignments ─────────────────────────────────────────────────────────
const AGENT_VOICE: Record<string, string> = {
  atlas: "bm_daniel",
  hephaestus: "am_fenrir",
  athena: "bf_emma",
  hermes: "am_puck",
  mnemosyne: "bf_alice",
  asclepius: "am_michael",
  calliope: "bf_isabella",
  apollo: "am_liam",
  aphrodite: "bf_lily",
  ares: "am_onyx",
  hestia: "af_heart",
  pheme: "af_bella",
  plutus: "am_eric",
  auxesis: "af_sky",
  phobos: "am_echo",
};

// ── Live roster shape (from /api/agents → lib/pantheon.loadAgents) ──────────────
type LiveAgent = { name: string; status: string; role: string; color: string; description?: string };

function normStatus(status: string): AgentMeta["status"] {
  const s = status.toLowerCase();
  if (s === "coordinator" || s === "core") return "CORE";
  if (s === "active") return "ACTIVE";
  return "FUTURE";
}

// ── Role-shaped quick actions (per agent) ──────────────────────────────────────
const AGENT_ACTIONS: Record<string, string[]> = {
  atlas: ["Brief current state", "Run atlas-save", "Check session"],
  athena: ["Design architecture", "Review code", "Assess risk"],
  hephaestus: ["Write code", "Refactor module", "Fix bug"],
  aphrodite: ["Polish UI", "Review spacing", "Check accessibility"],
  hermes: ["Research topic", "Fetch docs", "Scan prior art"],
  hestia: ["Run health check", "Bump deps", "Check cron jobs"],
  mnemosyne: ["Distill memories", "Prune contradictions", "Log ruling"],
  calliope: ["Draft PR desc", "Write release notes", "Draft email"],
  pheme: ["Content strategy", "Plan post cadence", "Brand audit"],
  plutus: ["Price the offer", "Write sales script", "Deal economics"],
  auxesis: ["Run experiment", "Check funnel", "Retention audit"],
  phobos: ["Pre-mortem", "Rank failure modes", "Rollback plan"],
  ares: ["Red-team scan", "Pentest target", "Reverse engineer"],
  apollo: ["Query PostHog", "Build insight", "Forecast trend"],
};

// ── Knowledge graph node type ─────────────────────────────────────────────────
type GraphNode = {
  id: string;
  label: string;
  type: string;
  description: string;
  preview: string;
};

// ── Types ─────────────────────────────────────────────────────────────────────
type Skill = { title: string; summary: string };
type AcquiredSkill = {
  id: string;
  name: string;
  type: string;
  provenance: { sourceLessonRef?: string; researchCitation?: string };
  verifiers: { agent: string; verdict?: string | null }[];
  trustScore: number;
  status: string;
  appliedAt?: string;
};
type Charter = { boundaries: string[]; tools: string[] };
type AgentApproval = { id: string; action: string; tag: string; status: string; createdAt: string; resolvedAt?: string };

// ── Working on now ────────────────────────────────────────────────────────────
function WorkingOnNow({ agentId, color }: { agentId: string; color: string }) {
  const [alive, setAlive] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [prompt, setPrompt] = useState<PendingPrompt | null>(null);
  const [answering, setAnswering] = useState(false);

  const fetchPane = useCallback(async () => {
    try {
      const r = await fetch(`/api/agents/${agentId}/pane`);
      if (!r.ok) return;
      const d = await r.json();
      setAlive(d.alive);
      setBusy(d.busy);
      setLines((d.lines ?? []).slice(-8));
      setPrompt(d.prompt ?? null);
    } catch {
      // silent
    }
  }, [agentId]);

  const answerPrompt = useCallback(async (choice: string) => {
    if (answering) return;
    setPrompt(null);
    setAnswering(true);
    try {
      await fetch(`/api/agents/${agentId}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choice }),
      });
    } catch {
      // silent
    } finally {
      setAnswering(false);
      fetchPane();
    }
  }, [agentId, answering, fetchPane]);

  useEffect(() => {
    fetchPane();
    const id = setInterval(fetchPane, 3000);
    return () => clearInterval(id);
  }, [fetchPane]);

  // Derive a summary line for the reference "task text"
  const taskSummary =
    lines.length > 0
      ? lines.filter((l) => l.trim().startsWith("⏺") || l.trim().startsWith("❯")).pop()?.replace(/^[⏺❯]\s*/, "") ??
        lines[lines.length - 1]
      : null;

  return (
    <div
      className="rounded-[14px] border border-[var(--line)] p-[18px] overflow-hidden"
      style={{ background: "var(--panel)" }}
    >
      <div
        className="mb-3 flex items-center justify-between"
        style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--muted)" }}
      >
        <span>Working on now</span>
        {alive !== null && (
          <span
            style={{
              fontSize: 9,
              fontWeight: 700,
              padding: "2px 6px",
              borderRadius: 4,
              background: alive
                ? prompt
                  ? "rgba(251,146,60,0.15)"
                  : busy
                    ? "rgba(34,211,238,0.12)"
                    : "rgba(74,222,128,0.1)"
                : "rgba(255,255,255,0.04)",
              color: alive
                ? prompt
                  ? "#fb923c"
                  : busy
                    ? "#22d3ee"
                    : "#4ade80"
                : "var(--muted)",
            }}
          >
            {alive ? (prompt ? "● WAITING" : busy ? "● WORKING" : "● IDLE") : "OFFLINE"}
          </span>
        )}
      </div>

      {prompt && (
        <div
          className="mb-3 rounded-xl p-3.5"
          style={{ background: "var(--panel)", border: "1px solid var(--line)", borderLeft: "3px solid #fb923c" }}
        >
          <div className="mb-2 flex items-start gap-2">
            <span style={{ color: "#fb923c", fontSize: "0.75rem" }}>⚠</span>
            <p style={{ fontSize: "0.72rem", lineHeight: 1.5, color: "#d4d8e0" }}>{prompt.raw}</p>
          </div>
          <div className="flex flex-col gap-1.5">
            {prompt.options.map((opt, i) => {
              const digit = opt.match(/^(\d+)\./)?.[1] ?? String(i + 1);
              const isFirst = i === 0;
              const isLast = i === prompt.options.length - 1;
              const btnStyle = isFirst
                ? { background: "#4ade8022", border: "1px solid #4ade8066", color: "#4ade80" }
                : isLast
                  ? { background: "#f8717122", border: "1px solid #f8717166", color: "#f87171" }
                  : { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.12)", color: "var(--muted)" };
              return (
                <button
                  key={digit}
                  disabled={answering}
                  className="w-full min-w-0 rounded-lg px-2.5 py-1.5 text-left break-words transition-opacity hover:opacity-80 active:opacity-60 cursor-pointer disabled:opacity-40"
                  style={{ ...btnStyle, fontFamily: "var(--font-mono)", fontSize: 10, fontWeight: 600 }}
                  onClick={() => answerPrompt(digit)}
                >
                  {opt}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {alive === false ? (
        <p style={{ fontSize: 15, color: "var(--muted)", lineHeight: 1.5 }}>Session offline - no active work</p>
      ) : alive === null ? (
        <p style={{ fontSize: 15, color: "rgba(113,113,122,0.6)" }}>checking session…</p>
      ) : taskSummary ? (
        <p style={{ fontSize: 15, fontWeight: 500, color: "var(--text)", lineHeight: 1.5 }}>
          {taskSummary}
        </p>
      ) : (
        <p style={{ fontSize: 15, color: "var(--muted)", lineHeight: 1.5 }}>Pane empty - nothing recorded</p>
      )}

      {lines.length > 0 && (
        <div
          className="mt-3 rounded-xl border border-[var(--line)] overflow-hidden cursor-pointer hover:border-[var(--accent)]/40 transition-colors"
          onClick={() => setExpanded((v) => !v)}
        >
          <div
            className="font-mono px-3 py-2 overflow-hidden"
            style={{ fontSize: 10, lineHeight: 1.5, maxHeight: expanded ? "none" : 80, color: "rgb(113 113 122)" }}
          >
            {lines.map((line, i) => {
              const t = line.trim();
              return (
                <div
                  key={i}
                  style={{
                    color: t.startsWith("❯") ? "#22d3ee"
                         : t.startsWith("⏺") ? "var(--text)"
                         : "rgb(113 113 122)",
                  }}
                >
                  {line}
                </div>
              );
            })}
          </div>
          <div
            className="px-3 py-1 border-t border-[var(--line)] flex items-center justify-between"
            style={{ background: "rgba(0,0,0,0.2)", fontFamily: "var(--font-mono)", fontSize: 9, color: "var(--muted)" }}
          >
            <span>live · refreshes 3s</span>
            <span>{expanded ? "▲ collapse" : "▼ expand"}</span>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Currently learning ────────────────────────────────────────────────────────
function CurrentlyLearning({ skill, color }: { skill: Skill | null | undefined; color: string }) {
  if (skill === undefined) return null;

  return (
    <div
      className="rounded-[14px] border border-[var(--line)] p-[18px]"
      style={{ background: "var(--panel)" }}
    >
      <div
        className="mb-3 flex items-center gap-2"
        style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--muted)" }}
      >
        <span
          style={{
            width: 14,
            height: 14,
            borderRadius: "50%",
            border: `2px solid ${color}`,
            borderTopColor: "transparent",
            display: "inline-block",
            animation: "jspin 1.1s linear infinite",
            flexShrink: 0,
          }}
        />
        Currently learning
      </div>
      {skill === null ? (
        <p style={{ fontSize: 14, fontWeight: 500, color: "var(--text)" }}>-</p>
      ) : (
        <p style={{ fontSize: 14, fontWeight: 500, color: "var(--text)" }}>
          {skill.summary || skill.title}
        </p>
      )}
    </div>
  );
}

// ── Acquired-skill row (skill-catalog overlay: type / provenance / verifiers /
// trust / revoke). Distinct from a plain distilled skill because it carries the
// SoD + provenance metadata that governs it. ──────────────────────────────────
function AcquiredRow({ sk, color, onRevoke }: { sk: AcquiredSkill; color: string; onRevoke: (id: string) => void }) {
  const prov = sk.provenance?.sourceLessonRef
    ? `lesson: ${sk.provenance.sourceLessonRef}`
    : sk.provenance?.researchCitation
    ? `cite: ${sk.provenance.researchCitation}`
    : "no provenance";
  const verifiers = (sk.verifiers ?? []).map((v) => v.agent).join(", ") || "-";
  return (
    <div className="rounded-lg border border-[var(--line)] bg-black/20 p-2.5 flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span
          className="rounded px-1.5 py-[1px] font-mono text-[8px] uppercase shrink-0"
          style={{ background: `${color}22`, color, border: `1px solid ${color}66` }}
        >
          {sk.type}
        </span>
        <span style={{ fontSize: 12, fontWeight: 600, color: "#c3c8d0" }}>{sk.name}</span>
        <span className="ml-auto font-mono text-[9px]" style={{ color: "var(--muted)" }}>
          trust {sk.trustScore.toFixed(2)}
        </span>
        <button
          onClick={() => onRevoke(sk.id)}
          className="rounded px-2 py-[2px] font-mono text-[9px] font-semibold transition-opacity hover:opacity-80 cursor-pointer"
          style={{ background: "#f8717122", color: "#f87171", border: "1px solid #f8717166" }}
        >
          revoke
        </button>
      </div>
      <div className="font-mono text-[9px] leading-relaxed" style={{ color: "var(--muted)" }}>
        <span title={prov}>{prov}</span>
        <span> · verified by {verifiers}</span>
      </div>
    </div>
  );
}

// ── Skills section ────────────────────────────────────────────────────────────
function SkillsSection({
  skills, acquired, color, accentBg, onRevoke,
}: {
  skills: Skill[] | null;
  acquired: AcquiredSkill[];
  color: string;
  accentBg: string;
  onRevoke: (id: string) => void;
}) {
  return (
    <div
      className="rounded-[14px] border border-[var(--line)] p-[18px]"
      style={{ background: "var(--panel)" }}
    >
      <div
        className="mb-3"
        style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--muted)" }}
      >
        Skills learnt
      </div>
      {skills === null && (
        <p style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "rgba(113,113,122,0.6)" }}>loading…</p>
      )}
      {skills !== null && skills.length === 0 && (
        <p style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "rgba(113,113,122,0.6)" }}>No skills logged yet.</p>
      )}
      {skills !== null && skills.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {skills.map((s, i) => (
            <span
              key={i}
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 11,
                fontWeight: 500,
                color: "#c3c8d0",
                padding: "5px 11px",
                background: accentBg,
                border: `1px solid ${color}`,
                borderRadius: 8,
              }}
            >
              {s.title}
            </span>
          ))}
        </div>
      )}

      {acquired.length > 0 && (
        <>
          <div
            className="mt-4 mb-2"
            style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--muted)" }}
          >
            Acquired skills · gated + revocable
          </div>
          <div className="flex flex-col gap-2">
            {acquired.map((sk) => (
              <AcquiredRow key={sk.id} sk={sk} color={color} onRevoke={onRevoke} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ── Can't do / Tools panel ────────────────────────────────────────────────────
// Real data from the agent's own AGENT.md charter (## Boundaries / ## Skills -
// your toolkit), via /api/agents/[agentId]/charter (lib/pantheon.ts
// parseAgentCharter, g-036). No hardcoded per-agent boundary/tool table - an agent
// with no AGENT.md (e.g. Atlas) honestly shows an empty state.
function CharterPanel({ charter, color }: { charter: Charter | null; color: string }) {
  return (
    <div className="rounded-[14px] border border-[var(--line)] p-[18px]" style={{ background: "var(--panel)" }}>
      <div
        className="mb-3"
        style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--muted)" }}
      >
        Can&apos;t do
      </div>
      {charter === null && (
        <p style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "rgba(113,113,122,0.6)" }}>loading…</p>
      )}
      {charter !== null && charter.boundaries.length === 0 && (
        <p style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "rgba(113,113,122,0.6)" }}>
          No boundaries recorded in AGENT.md.
        </p>
      )}
      {charter !== null && charter.boundaries.length > 0 && (
        <ul className="flex flex-col gap-2 m-0 pl-4" style={{ listStyle: "disc" }}>
          {charter.boundaries.map((b, i) => (
            <li key={i} style={{ fontFamily: "var(--font-display)", fontSize: 12.5, color: "#c3c8d0", lineHeight: 1.5 }}>
              {b}
            </li>
          ))}
        </ul>
      )}

      <div
        className="mt-4 mb-3"
        style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--muted)" }}
      >
        Tools
      </div>
      {charter === null && (
        <p style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "rgba(113,113,122,0.6)" }}>loading…</p>
      )}
      {charter !== null && charter.tools.length === 0 && (
        <p style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "rgba(113,113,122,0.6)" }}>
          No toolkit recorded in AGENT.md.
        </p>
      )}
      {charter !== null && charter.tools.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {charter.tools.map((t, i) => {
            const name = t.match(/^`([^`]+)`/)?.[1] ?? t.split(" - ")[0];
            return (
              <span
                key={i}
                title={t}
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 10.5,
                  fontWeight: 500,
                  color: "#c3c8d0",
                  padding: "4px 9px",
                  background: `${color}14`,
                  border: `1px solid ${color}55`,
                  borderRadius: 7,
                }}
              >
                {name}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Recent approvals panel ────────────────────────────────────────────────────
// Real per-agent approvals from data/approvals.json, via
// /api/agents/[agentId]/approvals - the same store the Approvals room reads.
const APPROVAL_STATUS_COLOR: Record<string, string> = {
  approved: "#4ADE80",
  denied: "#F87171",
  pending: "#FBBF24",
  expired: "#71717A",
};

function RecentApprovalsPanel({ approvals }: { approvals: AgentApproval[] | null }) {
  return (
    <div className="rounded-[14px] border border-[var(--line)] p-[18px]" style={{ background: "var(--panel)" }}>
      <div
        className="mb-3"
        style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--muted)" }}
      >
        Recent approvals
      </div>
      {approvals === null && (
        <p style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "rgba(113,113,122,0.6)" }}>loading…</p>
      )}
      {approvals !== null && approvals.length === 0 && (
        <p style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "rgba(113,113,122,0.6)" }}>
          No approvals recorded for this agent yet.
        </p>
      )}
      {approvals !== null && approvals.length > 0 && (
        <div className="flex flex-col gap-2.5">
          {approvals.map((a) => {
            const sc = APPROVAL_STATUS_COLOR[a.status] ?? "var(--muted)";
            return (
              <div key={a.id} className="flex items-start gap-2.5">
                <span
                  style={{
                    marginTop: 3,
                    width: 6,
                    height: 6,
                    borderRadius: "50%",
                    background: sc,
                    flexShrink: 0,
                  }}
                />
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontFamily: "var(--font-display)", fontSize: 12, color: "#c3c8d0", lineHeight: 1.4 }}>
                    {a.action}
                  </p>
                  <p style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, color: "var(--muted)", marginTop: 2 }}>
                    {a.status.toUpperCase()} · {new Date(a.createdAt).toLocaleDateString()}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Model routing panel ───────────────────────────────────────────────────────
// Live data only - source of truth is config/model-routing.json resolved against
// current cap state, fetched from /api/agents/[agentId]/model-route (lib/modelRouting.ts
// describeAgentRoute on the server). No hardcoded per-agent model table here (t-1783001114895).
type RouteProvider = "claude" | "local" | "openrouter" | "defer";
type RouteEntry = { provider: RouteProvider; model?: string };
type AgentRouteInfo = {
  agent: string;
  capped: boolean;
  cappedUntil: string | null;
  normal: RouteEntry;
  cappedFallback: RouteEntry;
  effective: RouteEntry;
};

const PROVIDER_LABEL: Record<RouteProvider, string> = {
  claude: "Claude",
  local: "Local (Ollama)",
  openrouter: "OpenRouter",
  defer: "Deferred",
};

const PROVIDER_COLOR: Record<RouteProvider, string> = {
  claude: "#22D3EE",
  local: "#4ADE80",
  openrouter: "#C084FC",
  defer: "#F59E0B",
};

function routeLabel(entry: RouteEntry): string {
  const base = PROVIDER_LABEL[entry.provider];
  return entry.model ? `${base} · ${entry.model}` : base;
}

function ModelRoutingPanel({ agentId }: { agentId: string }) {
  const [info, setInfo] = useState<AgentRouteInfo | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    setInfo(null);
    setError(false);
    fetch(`/api/agents/${agentId}/model-route`)
      .then((r) => {
        if (!r.ok) throw new Error("bad status");
        return r.json();
      })
      .then((d: AgentRouteInfo) => setInfo(d))
      .catch(() => setError(true));
  }, [agentId]);

  return (
    <div
      className="rounded-[14px] border border-[var(--line)] p-[18px]"
      style={{ background: "var(--panel)" }}
    >
      <div
        className="mb-3 flex items-center gap-2"
        style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--muted)" }}
      >
        Model &amp; fallback routing
        {info?.capped && (
          <span
            style={{
              marginLeft: "auto",
              fontSize: 9.5,
              fontWeight: 600,
              letterSpacing: "0.04em",
              color: "#F59E0B",
              background: "rgba(245,158,11,0.1)",
              border: "1px solid rgba(245,158,11,0.3)",
              borderRadius: 6,
              padding: "2px 6px",
              textTransform: "none",
            }}
          >
            claude capped
          </span>
        )}
      </div>

      {error && <p style={{ fontSize: "0.7rem", color: "var(--muted)" }}>Routing state unavailable</p>}
      {!error && !info && <p style={{ fontSize: "0.7rem", color: "var(--muted)" }}>Loading routing state…</p>}

      {info && (
        <>
          {/* effective route row - what this agent is actually running on right now */}
          <div
            className="flex items-center gap-[9px] rounded-[10px] p-[11px] mb-[9px]"
            style={{ background: "rgba(255,255,255,0.03)", border: `1px solid ${PROVIDER_COLOR[info.effective.provider]}` }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: PROVIDER_COLOR[info.effective.provider],
                flexShrink: 0,
                display: "inline-block",
              }}
            />
            <span style={{ fontFamily: "var(--font-display)", fontWeight: 600, fontSize: 13, color: "var(--text)" }}>
              {info.effective.provider === "defer" ? "Deferred - no spawn while capped" : routeLabel(info.effective)}
            </span>
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 9.5,
                fontWeight: 500,
                color: info.effective.provider === "defer" ? "#F59E0B" : "#4ADE80",
                marginLeft: "auto",
                letterSpacing: "0.05em",
              }}
            >
              {info.capped ? "ACTIVE (capped)" : "ACTIVE"}
            </span>
          </div>

          {/* the other state - what would apply if cap state flipped */}
          <div className="flex flex-col gap-[7px]">
            {info.capped ? (
              <div
                className="flex items-center gap-[9px] rounded-[10px] px-[11px] py-[9px]"
                style={{ background: "rgba(255,255,255,0.02)", border: "1px solid var(--line)" }}
              >
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--muted)" }}>↳</span>
                <span style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: 12, color: "#b9bec6" }}>
                  {routeLabel(info.normal)}
                </span>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, color: "var(--muted)", marginLeft: "auto" }}>
                  normal, once uncapped
                </span>
              </div>
            ) : (
              <div
                className="flex items-center gap-[9px] rounded-[10px] px-[11px] py-[9px]"
                style={{ background: "rgba(255,255,255,0.02)", border: "1px solid var(--line)" }}
              >
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--muted)" }}>↳</span>
                <span style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: 12, color: "#b9bec6" }}>
                  {info.cappedFallback.provider === "defer" ? "defers when capped" : routeLabel(info.cappedFallback)}
                </span>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, color: "var(--muted)", marginLeft: "auto" }}>
                  on cap / outage
                </span>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ── Mini knowledge graph ──────────────────────────────────────────────────────
const NODE_COLORS: Record<string, string> = {
  project: "#2DD4E8",
  feedback: "#FB923C",
  reference: "#818CF8",
  user: "#4ADE80",
  unknown: "#71717A",
};

function MiniKnowledgeGraph({
  agentName,
  color,
  onOpenKnowledge,
  onClose,
}: {
  agentName: string;
  color: string;
  onOpenKnowledge?: () => void;
  onClose: () => void;
}) {
  const [nodes, setNodes] = useState<GraphNode[] | null>(null);

  useEffect(() => {
    fetch("/api/knowledge/graph")
      .then((r) => r.json())
      .then((d: { nodes: GraphNode[] }) => {
        const all: GraphNode[] = d.nodes ?? [];
        const name = agentName.toLowerCase();
        const matched = all.filter(
          (n) =>
            n.label.toLowerCase().includes(name) ||
            n.description.toLowerCase().includes(name) ||
            n.preview.toLowerCase().includes(name)
        );
        const display = matched.length > 0 ? matched.slice(0, 5) : all.slice(0, 5);
        setNodes(display);
      })
      .catch(() => setNodes([]));
  }, [agentName]);

  const handleClick = () => {
    if (onOpenKnowledge) {
      onOpenKnowledge();
      onClose();
    }
  };

  const POSITIONS = [
    { cx: 20, cy: 30 },
    { cx: 50, cy: 15 },
    { cx: 80, cy: 30 },
    { cx: 35, cy: 75 },
    { cx: 65, cy: 75 },
  ];

  return (
    <div
      className="rounded-[14px] border border-[var(--line)] p-[18px]"
      style={{ background: "var(--panel)" }}
    >
      <div
        className="mb-[14px] flex items-center justify-between"
        style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--muted)" }}
      >
        <span>Knowledge graph</span>
        {onOpenKnowledge && (
          <button
            onClick={handleClick}
            style={{ fontSize: "0.65rem", color: "var(--muted)" }}
            className="transition-colors hover:text-[var(--text)]"
            title="Open full Knowledge room"
          >
            ↗
          </button>
        )}
      </div>

      <div
        className="relative w-full overflow-hidden rounded-[10px]"
        style={{
          height: 170,
          background: "radial-gradient(circle at 50% 50%, rgba(255,255,255,0.02), transparent)",
          cursor: onOpenKnowledge ? "pointer" : "default",
        }}
        onClick={onOpenKnowledge ? handleClick : undefined}
        role={onOpenKnowledge ? "button" : undefined}
      >
        {nodes === null && (
          <div className="flex h-full items-center justify-center" style={{ fontSize: "0.7rem", color: "rgba(113,113,122,0.6)" }}>
            loading…
          </div>
        )}
        {nodes !== null && nodes.length === 0 && (
          <div className="flex h-full items-center justify-center" style={{ fontSize: "0.7rem", color: "var(--muted)" }}>
            No nodes
          </div>
        )}
        {nodes !== null && nodes.length > 0 && (
          <svg className="absolute inset-0 h-full w-full" preserveAspectRatio="none">
            {nodes.slice(0, -1).map((_, i) => (
              <line
                key={`e${i}`}
                x1={`${POSITIONS[i].cx}%`}
                y1={`${POSITIONS[i].cy}%`}
                x2={`${POSITIONS[i + 1].cx}%`}
                y2={`${POSITIONS[i + 1].cy}%`}
                stroke={`${color}30`}
                strokeWidth="1"
              />
            ))}
            {nodes.length >= 3 && (
              <line
                x1={`${POSITIONS[nodes.length - 1].cx}%`}
                y1={`${POSITIONS[nodes.length - 1].cy}%`}
                x2={`${POSITIONS[0].cx}%`}
                y2={`${POSITIONS[0].cy}%`}
                stroke={`${color}20`}
                strokeWidth="1"
              />
            )}
            {nodes.map((n, i) => {
              const pos = POSITIONS[i];
              const r = i === 0 ? 8 : 6;
              const fill = NODE_COLORS[n.type] ?? NODE_COLORS.unknown;
              return (
                <g key={n.id}>
                  <circle cx={`${pos.cx}%`} cy={`${pos.cy}%`} r={r} fill={fill} fillOpacity={0.8} />
                  <text
                    x={`${pos.cx}%`}
                    y={`${pos.cy + 10}%`}
                    textAnchor="middle"
                    fontSize="7"
                    fill="#71717A"
                    className="pointer-events-none"
                  >
                    {n.label.slice(0, 14)}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
}

// ── Talk button ───────────────────────────────────────────────────────────────
function TalkButton({ agent, color }: { agent: AgentMeta; color: string }) {
  const [toast, setToast] = useState<"idle" | "sending" | "sent" | "err">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleClick = async () => {
    if (toast === "sending") return;
    setToast("sending");
    try {
      const res = await fetch("/api/chat/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: `Brief me on what ${agent.name} is doing`,
          agent: agent.id,
        }),
      });
      setToast(res.ok ? "sent" : "err");
    } catch {
      setToast("err");
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setToast("idle"), 2000);
  };

  return (
    <div className="relative flex flex-col items-center gap-[6px]">
      <button
        onClick={handleClick}
        aria-label={`Talk to ${agent.name}`}
        style={{
          width: 44,
          height: 44,
          borderRadius: "50%",
          background: color,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          boxShadow: `0 0 22px ${color}55`,
          cursor: "pointer",
          border: "none",
          opacity: toast === "sending" ? 0.7 : 1,
          transition: "opacity 0.15s",
        }}
      >
        {toast === "sending" ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#0a0b0e" strokeWidth="2.5" strokeLinecap="round" className="animate-spin">
            <path d="M21 12a9 9 0 1 1-9-9" />
          </svg>
        ) : (
          /* microphone shape from reference */
          <div style={{ width: 14, height: 18, borderRadius: 7, background: "#0a0b0e" }} />
        )}
      </button>
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 9, color: "var(--muted)", letterSpacing: "0.04em" }}>
        {toast === "sent" ? "sent" : toast === "err" ? "fail" : "talk"}
      </span>
    </div>
  );
}

// ── What {agent} can do - action chips ─────────────────────────────────────────
function ActionChips({
  agent,
  color,
  onOpenChat,
  onClose,
}: {
  agent: AgentMeta;
  color: string;
  onOpenChat: (prefill: string) => void;
  onClose: () => void;
}) {
  const actions = AGENT_ACTIONS[agent.id] ?? ["Brief this agent", "Open chat", "Assign to team"];
  const accentBg = `${color}14`;

  return (
    <div
      className="rounded-[14px] border border-[var(--line)] p-[18px]"
      style={{
        background: `linear-gradient(135deg, ${accentBg}, #0e1014)`,
        borderLeft: `2px solid ${color}`,
      }}
    >
      <div className="mb-[13px] flex items-center gap-2">
        <span
          style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.06em", textTransform: "uppercase", fontWeight: 600, color: "var(--muted)" }}
        >
          What {agent.name} can do
        </span>
        <span style={{ fontFamily: "var(--font-display)", fontSize: 10, color: "var(--muted)", marginLeft: "auto" }}>
          role-shaped - tap to dispatch
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        {actions.map((act) => (
          <button
            key={act}
            onClick={() => {
              onOpenChat(`@${agent.name} ${act.toLowerCase()}`);
              onClose();
            }}
            className="flex items-center gap-[7px] rounded-[9px] px-[13px] py-[8px] transition-opacity hover:opacity-80 cursor-pointer"
            style={{ background: "var(--panel)", border: `1px solid ${color}` }}
          >
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 600, color }}> ▸</span>
            <span style={{ fontFamily: "var(--font-display)", fontSize: 12.5, fontWeight: 600, color: "#e7e9ed" }}>{act}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ── Main component - full-page view (not a drawer) ────────────────────────────
export function AgentDetail({
  agentId,
  onClose,
  onOpenChat,
  onAssignTeam,
  onOpenKnowledge,
}: {
  agentId: string | null;
  onClose: () => void;
  onOpenChat?: (prefill: string) => void;
  onAssignTeam?: () => void;
  onOpenKnowledge?: () => void;
}) {
  // Live roster data (role/color/status/description) from PANTHEON.md +
  // each agent's own AGENT.md charter, via /api/agents (lib/pantheon.loadAgents).
  // Overlaid onto the static AGENT_REGISTRY entry below so this page can't
  // silently drift from the real charter (g-023) - AGENT_REGISTRY now supplies
  // only symbol + soul, which have no live source.
  const [liveAgents, setLiveAgents] = useState<LiveAgent[]>([]);
  useEffect(() => {
    fetch("/api/agents")
      .then((r) => r.json())
      .then((d) => setLiveAgents(d.agents ?? []))
      .catch(() => {});
  }, []);
  const agentProjects = useAgentProjects();

  const staticAgent = agentId ? AGENT_REGISTRY.find((g) => g.id === agentId.toLowerCase()) : null;
  const live = agentId ? liveAgents.find((g) => g.name.toLowerCase() === agentId.toLowerCase()) : null;
  const agent: AgentMeta | null = staticAgent
    ? {
        ...staticAgent,
        role: live?.role ?? staticAgent.role,
        color: live?.color ?? staticAgent.color,
        status: live ? normStatus(live.status) : staticAgent.status,
        description: live?.description ?? staticAgent.description,
      }
    : null;

  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [acquired, setAcquired] = useState<AcquiredSkill[]>([]);

  const loadSkills = useCallback(() => {
    if (!agentId) return;
    fetch(`/api/agents/${agentId.toLowerCase()}/skills`)
      .then((r) => r.json())
      .then((d) => { setSkills(d.skills ?? []); setAcquired(d.acquired ?? []); })
      .catch(() => { setSkills([]); setAcquired([]); });
  }, [agentId]);

  useEffect(() => {
    if (!agentId) return;
    setSkills(null);
    setAcquired([]);
    loadSkills();
  }, [agentId, loadSkills]);

  const revokeSkill = useCallback(
    (id: string) => {
      // optimistic remove, then reconcile from the server
      setAcquired((prev) => prev.filter((s) => s.id !== id));
      fetch(`/api/agents/skill?id=${encodeURIComponent(id)}`, { method: "DELETE" })
        .then(() => loadSkills())
        .catch(() => loadSkills());
    },
    [loadSkills],
  );

  const [charter, setCharter] = useState<Charter | null>(null);
  useEffect(() => {
    if (!agentId) return;
    setCharter(null);
    fetch(`/api/agents/${agentId.toLowerCase()}/charter`)
      .then((r) => r.json())
      .then((d) => setCharter({ boundaries: d.boundaries ?? [], tools: d.tools ?? [] }))
      .catch(() => setCharter({ boundaries: [], tools: [] }));
  }, [agentId]);

  const [agentApprovals, setAgentApprovals] = useState<AgentApproval[] | null>(null);
  useEffect(() => {
    if (!agentId) return;
    setAgentApprovals(null);
    fetch(`/api/agents/${agentId.toLowerCase()}/approvals`)
      .then((r) => r.json())
      .then((d) => setAgentApprovals(d.approvals ?? []))
      .catch(() => setAgentApprovals([]));
  }, [agentId]);

  if (!agentId) return null;

  const color = agent?.color ?? "var(--accent)";
  const displayName = agent?.name ?? agentId;
  const accentBg = agent ? `${agent.color}14` : "var(--accent-dim)";

  const firstSkill: Skill | null | undefined =
    skills === null ? undefined : skills.length > 0 ? skills[0] : null;

  const voice = AGENT_VOICE[agentId.toLowerCase()] ?? "-";
  // Real project assignment from task data (g-023) - "unassigned" is honest
  // when the agent has no tasks with a project on record, rather than the old
  // hardcoded default of "atlas-agent-kit-hq" for every uncovered agent.
  const project = agentProjects[agentId.toLowerCase()] ?? "unassigned";

  return (
    <div
      className="view-enter min-h-full w-full"
      style={{ padding: "22px 26px 40px", display: "flex", flexDirection: "column", gap: 18 }}
    >
      {/* ── Back nav ──────────────────────────────────────────────────────── */}
      <button
        onClick={onClose}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 7,
          fontFamily: "var(--font-mono)",
          fontWeight: 500,
          fontSize: 11,
          color: "var(--muted)",
          cursor: "pointer",
          background: "none",
          border: "none",
          padding: 0,
          width: "fit-content",
          letterSpacing: "0.02em",
        }}
      >
        ← back to pantheon
      </button>

      {/* ── Header card ────────────────────────────────────────────────────── */}
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          gap: 18,
          padding: 22,
          background: `linear-gradient(135deg, ${accentBg}, #0e1014)`,
          border: "1px solid var(--line)",
          borderLeft: `3px solid ${color}`,
          borderRadius: 16,
        }}
      >
        {/* Avatar */}
        <div
          style={{
            width: 60,
            height: 60,
            borderRadius: 16,
            background: "#0c0e12",
            border: `1.5px solid ${color}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: "var(--font-display)",
            fontWeight: 700,
            fontSize: 26,
            color,
            boxShadow: `0 0 26px ${accentBg}`,
            flexShrink: 0,
          }}
        >
          {displayName[0]?.toUpperCase()}
        </div>

        {/* Identity block */}
        <div style={{ flex: 1, minWidth: 0 }}>
          {/* Name + chips row */}
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <span
              style={{ fontFamily: "var(--font-display)", fontWeight: 700, fontSize: 24, color: "var(--text)" }}
            >
              {displayName}
            </span>
            {/* role chip */}
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontWeight: 500,
                fontSize: 11,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
                color,
                padding: "3px 9px",
                border: `1px solid ${color}`,
                borderRadius: 20,
              }}
            >
              {agent?.role ?? "-"}
            </span>
            {/* status chip */}
            {agent && (
              <span
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "3px 9px",
                  borderRadius: 20,
                  background:
                    agent.status === "CORE"
                      ? "rgba(45,212,232,0.1)"
                      : agent.status === "ACTIVE"
                        ? "rgba(74,222,128,0.1)"
                        : "rgba(251,146,60,0.1)",
                  border:
                    agent.status === "CORE"
                      ? "1px solid rgba(45,212,232,0.3)"
                      : agent.status === "ACTIVE"
                        ? "1px solid rgba(74,222,128,0.3)"
                        : "1px solid rgba(251,146,60,0.3)",
                }}
              >
                <span
                  style={{
                    width: 5,
                    height: 5,
                    borderRadius: "50%",
                    background:
                      agent.status === "CORE"
                        ? "#2DD4E8"
                        : agent.status === "ACTIVE"
                          ? "#4ADE80"
                          : "#FB923C",
                  }}
                />
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontWeight: 600,
                    fontSize: 10,
                    color:
                      agent.status === "CORE"
                        ? "#2DD4E8"
                        : agent.status === "ACTIVE"
                          ? "#4ADE80"
                          : "#FB923C",
                  }}
                >
                  {agent.status}
                </span>
              </span>
            )}
          </div>

          {/* Soul / quote */}
          <div
            style={{
              fontFamily: "var(--font-display)",
              fontWeight: 400,
              fontSize: 13.5,
              color: "#c3c8d0",
              fontStyle: "italic",
              marginTop: 9,
              lineHeight: 1.5,
            }}
          >
            &quot;{agent?.soul ?? agent?.description ?? "-"}&quot;
          </div>

          {/* Meta row */}
          <div style={{ display: "flex", gap: 18, marginTop: 12, flexWrap: "wrap" }}>
            <div>
              <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500, fontSize: 10, color: "var(--muted)" }}>VOICE </span>
              <span style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: 12, color: "#c3c8d0" }}>{voice}</span>
            </div>
            <div>
              <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500, fontSize: 10, color: "var(--muted)" }}>ASSIGNED </span>
              <span style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: 12, color }}>{project}</span>
            </div>
          </div>
        </div>

        {/* Talk button */}
        {agent && <TalkButton agent={agent} color={color} />}
      </div>

      {/* ── 2-column grid - stacks to a single column below lg ─────────────── */}
      <div className="grid grid-cols-1 lg:[grid-template-columns:1.4fr_1fr]" style={{ gap: 16 }}>
        {/* LEFT column */}
        <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
          {/* What {agent} can do */}
          {agent && (
            <ActionChips
              agent={agent}
              color={color}
              onOpenChat={onOpenChat ?? (() => {})}
              onClose={onClose}
            />
          )}

          {/* Working on now */}
          <WorkingOnNow agentId={agentId.toLowerCase()} color={color} />

          {/* Currently learning */}
          <CurrentlyLearning skill={firstSkill} color={color} />

          {/* Skills learnt */}
          <SkillsSection skills={skills} acquired={acquired} color={color} accentBg={accentBg} onRevoke={revokeSkill} />
        </div>

        {/* RIGHT column */}
        <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
          {/* Model & fallback routing */}
          {agent && <ModelRoutingPanel agentId={agentId.toLowerCase()} />}

          {/* Can't do + Tools - real charter from AGENT.md (g-036) */}
          {agent && <CharterPanel charter={charter} color={color} />}

          {/* Recent approvals - real data/approvals.json (g-036) */}
          {agent && <RecentApprovalsPanel approvals={agentApprovals} />}

          {/* Knowledge graph */}
          {agent && (
            <MiniKnowledgeGraph
              agentName={agent.name}
              color={color}
              onOpenKnowledge={onOpenKnowledge}
              onClose={onClose}
            />
          )}
        </div>
      </div>
    </div>
  );
}
