"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import type { ChatMsg } from "@/lib/bridge";

// Hermes's canonical yellow - matches his "fast messenger" brand.
// Note: PANTHEON.md lists #15AABF (teal) as his color; this spec intentionally
// uses yellow for the Research room accent. Reconcile in PANTHEON.md if desired.
const HERMES_YELLOW = "#F5C542";
const HERMES_DIM = "rgba(245,197,66,0.14)";
const HERMES_BORDER = "rgba(245,197,66,0.28)";

type Depth = "Quick" | "Standard" | "Deep Dive";
type Format = "Briefing" | "Bullet list" | "Full report";
type DispatchState = "idle" | "sending" | "dispatched" | "error";

interface ResearchCard {
  dispatchText: string;
  response: string;
}

/** Parse transcript for [Hermes dispatch] pairs. Returns up to 50 results. */
function extractResearchCards(messages: ChatMsg[]): ResearchCard[] {
  const cards: ResearchCard[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "you" && m.text.startsWith("[Hermes dispatch]")) {
      // look for the next atlas reply
      const next = messages.slice(i + 1).find((n) => n.role === "atlas");
      if (next) {
        cards.push({ dispatchText: m.text, response: next.text });
      }
    }
  }
  // newest first, cap at 50
  return cards.reverse().slice(0, 50);
}

/** Count dispatch messages in the fetched transcript (no timestamps available). */
function countMissions(messages: ChatMsg[]): number {
  return messages.filter(
    (m) => m.role === "you" && m.text.startsWith("[Hermes dispatch]")
  ).length;
}

/** Extract the research target from a dispatch message. */
function parseTarget(dispatchText: string): string {
  const match = dispatchText.match(/Target:\s*(.+?)(?:\s*\||\s*$)/);
  return match ? match[1].trim() : dispatchText.replace("[Hermes dispatch]", "").trim();
}

/**
 * In-progress placeholder for a followup awaiting a reply. Uses the agent that
 * actually owns this research entry - not a hardcoded "Hermes" - so a report
 * dispatched to any other agent shows its own name while working. Falls back
 * to a neutral label if the agent is unknown.
 */
export function researchingLabel(agent?: string | null): string {
  if (!agent) return "Researching…";
  return `${agent.charAt(0).toUpperCase() + agent.slice(1)} is researching…`;
}

export interface RtContext {
  title: string;
  report: string;
  agents: string[];
  seedMessage: string;
}

export function ResearchView({ onOpenRoundTable }: { onOpenRoundTable?: (ctx: RtContext) => void } = {}) {
  // --- dispatch state ---
  const [target, setTarget] = useState("");
  const [depth, setDepth] = useState<Depth>("Standard");
  const [format, setFormat] = useState<Format>("Briefing");
  const [dispatchState, setDispatchState] = useState<DispatchState>("idle");

  // --- archive state ---
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [hermesActive, setHermesActive] = useState<boolean | null>(null);
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  // persistent research log from disk
  const [logEntries, setLogEntries] = useState<LogEntry[]>([]);
  const savedIdsRef = useRef(new Set<string>());

  // --- live Hermes pane ---
  const [paneLines, setPaneLines] = useState<string[]>([]);
  const [paneBusy, setPaneBusy] = useState(false);
  const [paneAlive, setPaneAlive] = useState<boolean | null>(null);
  const [paneExpanded, setPaneExpanded] = useState(false);
  const paneBottomRef = useRef<HTMLDivElement>(null);

  // fetch persistent research log from disk
  const fetchLog = useCallback(async () => {
    try {
      const r = await fetch("/api/research");
      if (r.ok) {
        const d = await r.json();
        setLogEntries(d.entries ?? []);
        // track saved targets so we don't double-save
        for (const e of d.entries ?? []) {
          savedIdsRef.current.add(e.target.slice(0, 60));
        }
      }
    } catch {
      /* transient */
    }
  }, []);

  // --- poll transcript + agents ---
  const fetchData = useCallback(async () => {
    // refresh the persistent archive on every tick - reports saved by any
    // path (auto-save below, feedback, or another session entirely) show up
    // live instead of waiting for a remount.
    fetchLog();
    try {
      const [txRes, agentsRes] = await Promise.all([
        fetch("/api/chat/transcript"),
        fetch("/api/agents"),
      ]);
      if (txRes.ok) {
        const d = await txRes.json();
        const msgs: ChatMsg[] = d.messages ?? [];
        setMessages(msgs);

        // auto-save any new Hermes dispatch results we haven't persisted yet
        const cards = extractResearchCards(msgs);
        for (const card of cards) {
          const key = parseTarget(card.dispatchText).slice(0, 60);
          if (!savedIdsRef.current.has(key) && card.response.length > 50) {
            savedIdsRef.current.add(key);
            const depthMatch = card.dispatchText.match(/Depth:\s*([^|]+)/);
            const fmtMatch   = card.dispatchText.match(/Format:\s*([^|]+)/);
            fetch("/api/research", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                target:  parseTarget(card.dispatchText),
                report:  card.response,
                depth:   depthMatch ? depthMatch[1].trim() : "Standard",
                format:  fmtMatch   ? fmtMatch[1].trim()   : "Briefing",
                agent:     "hermes",
              }),
            })
              .then(() => fetchLog())
              .catch(() => {/* silent */});
          }
        }
      }
      if (agentsRes.ok) {
        const d = await agentsRes.json();
        const hermes = (d.agents ?? []).find(
          (g: { name: string; status: string }) =>
            g.name.toLowerCase() === "hermes"
        );
        setHermesActive(
          hermes ? ["CORE", "ACTIVE"].includes(hermes.status.toUpperCase()) : false
        );
      }
    } catch {
      /* transient */
    }
  }, [fetchLog]);

  useEffect(() => {
    fetchData();
    const id = setInterval(fetchData, 4000);
    return () => clearInterval(id);
  }, [fetchData]);

  // poll Hermes's own session pane
  const fetchHermesPane = useCallback(async () => {
    try {
      const r = await fetch("/api/agents/hermes/pane");
      if (!r.ok) return;
      const d = await r.json();
      setPaneAlive(d.alive);
      setPaneBusy(d.busy);
      setPaneLines((d.lines ?? []).slice(-40));
    } catch {
      /* transient */
    }
  }, []);

  useEffect(() => {
    fetchHermesPane();
    const id = setInterval(fetchHermesPane, 2500);
    return () => clearInterval(id);
  }, [fetchHermesPane]);

  useEffect(() => {
    if (paneExpanded) paneBottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [paneLines, paneExpanded]);

  // --- return path: ask the server to capture each agent's pane reply and resolve
  // pending followups. Nothing else writes followup answers, so without this a
  // followup stays on "<agent> is researching…" forever even after the agent replied.
  const syncFollowups = useCallback(async () => {
    const hasPending = logEntries.some((e) =>
      (e.followups ?? []).some((f) => !f.answer)
    );
    if (!hasPending) return; // nothing waiting - don't poke tmux
    try {
      const r = await fetch("/api/research/sync", { method: "POST" });
      if (!r.ok) return;
      const d = await r.json();
      if (d.changed) fetchLog(); // a reply landed - refresh the archive
    } catch {
      /* transient */
    }
  }, [logEntries, fetchLog]);

  useEffect(() => {
    syncFollowups();
    const id = setInterval(syncFollowups, 3000);
    return () => clearInterval(id);
  }, [syncFollowups]);

  const dispatch = async () => {
    const t = target.trim();
    if (!t) return;
    setDispatchState("sending");
    const msg = `[Hermes dispatch] Target: ${t} | Depth: ${depth} | Format: ${format}`;
    try {
      const r = await fetch("/api/chat/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // no `agent` param → goes to Atlas session, transcript tracks the pair
        body: JSON.stringify({ message: msg }),
      });
      if (r.ok) {
        setDispatchState("dispatched");
        setTarget("");
        setTimeout(() => setDispatchState("idle"), 3000);
        fetchData();
      } else {
        setDispatchState("error");
        setTimeout(() => setDispatchState("idle"), 4000);
      }
    } catch {
      setDispatchState("error");
      setTimeout(() => setDispatchState("idle"), 4000);
    }
  };

  const missionCount = countMissions(messages);
  const cards = extractResearchCards(messages);
  const [archivePage, setArchivePage] = useState(0);
  const PAGE_SIZE = 5;

  return (
    <div
      className="h-full overflow-y-auto p-3 pb-20 lg:p-4 lg:pb-20"
      style={
        { "--hermes": HERMES_YELLOW, "--hermes-dim": HERMES_DIM, "--hermes-border": HERMES_BORDER } as React.CSSProperties
      }
    >
      <div className="mx-auto flex h-full max-w-6xl flex-col gap-4 lg:flex-row lg:items-start">
        {/* ── Left pane: Dispatch composer ─────────────────────────────── */}
        <div className="glass flex shrink-0 flex-col gap-4 rounded-xl p-4 lg:w-[360px] xl:w-[400px]">
          {/* header */}
          <div className="flex items-center justify-between">
            <div>
              <h2
                className="readout"
                style={{ color: HERMES_YELLOW, letterSpacing: "0.28em" }}
              >
                Research dispatch
              </h2>
              <p className="mt-0.5 text-[0.65rem] text-[var(--muted)]">
                {missionCount} mission{missionCount !== 1 ? "s" : ""} recorded
              </p>
            </div>
            <HermesStatusDot active={hermesActive} />
          </div>

          {/* target */}
          <div className="flex flex-col gap-1.5">
            <label className="readout text-[var(--muted)]">Research target</label>
            <textarea
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  dispatch();
                }
              }}
              rows={4}
              placeholder="What should Hermes investigate? Be specific about scope and sources."
              className="resize-none rounded-lg border border-[var(--line)] bg-black/30 px-3 py-2.5 text-sm text-[var(--text)] placeholder:text-zinc-600 focus:outline-none"
              style={{ focusBorderColor: HERMES_YELLOW } as React.CSSProperties}
            />
          </div>

          {/* depth */}
          <div className="flex flex-col gap-1.5">
            <label className="readout text-[var(--muted)]">Depth</label>
            <PillToggle<Depth>
              options={["Quick", "Standard", "Deep Dive"]}
              value={depth}
              onChange={setDepth}
              accent={HERMES_YELLOW}
            />
          </div>

          {/* format */}
          <div className="flex flex-col gap-1.5">
            <label className="readout text-[var(--muted)]">Output format</label>
            <PillToggle<Format>
              options={["Briefing", "Bullet list", "Full report"]}
              value={format}
              onChange={setFormat}
              accent={HERMES_YELLOW}
            />
          </div>

          {/* dispatch button */}
          <button
            onClick={dispatch}
            disabled={!target.trim() || dispatchState === "sending"}
            className="relative flex items-center justify-center gap-2 overflow-hidden rounded-lg px-4 py-2.5 text-sm font-medium transition-all disabled:cursor-not-allowed disabled:opacity-50"
            style={{
              background:
                dispatchState === "dispatched"
                  ? "rgba(34,197,94,0.18)"
                  : HERMES_DIM,
              border: `1px solid ${
                dispatchState === "dispatched"
                  ? "rgba(34,197,94,0.4)"
                  : dispatchState === "error"
                  ? "rgba(239,68,68,0.4)"
                  : HERMES_BORDER
              }`,
              color:
                dispatchState === "dispatched"
                  ? "rgb(134,239,172)"
                  : dispatchState === "error"
                  ? "rgb(252,165,165)"
                  : HERMES_YELLOW,
            }}
          >
            {dispatchState === "sending" && <SendingSpinner color={HERMES_YELLOW} />}
            {dispatchState === "sending"
              ? "Dispatching..."
              : dispatchState === "dispatched"
              ? "Dispatched"
              : dispatchState === "error"
              ? "Session unreachable"
              : "Dispatch Hermes"}
          </button>

          {/* live Hermes session panel */}
          <div className="rounded-xl overflow-hidden border" style={{ borderColor: HERMES_BORDER }}>
            <button
              className="w-full flex items-center gap-2 px-3 py-2"
              style={{ background: HERMES_DIM }}
              onClick={() => setPaneExpanded((v) => !v)}
            >
              <span className="text-[10px] font-mono font-bold" style={{ color: HERMES_YELLOW }}>
                LIVE SESSION
              </span>
              {paneAlive === null ? (
                <span className="text-[9px] text-[var(--muted)] ml-auto">checking…</span>
              ) : paneAlive ? (
                <span className="flex items-center gap-1 ml-auto">
                  {paneBusy && (
                    <span
                      className="inline-block rounded-full animate-pulse"
                      style={{ width: 6, height: 6, background: HERMES_YELLOW }}
                    />
                  )}
                  <span className="text-[9px] font-mono font-bold" style={{ color: paneBusy ? HERMES_YELLOW : "#4ade80" }}>
                    {paneBusy ? "RESEARCHING" : "IDLE"}
                  </span>
                </span>
              ) : (
                <span className="text-[9px] text-[var(--muted)] ml-auto">offline</span>
              )}
              <span className="text-[var(--muted)] text-[10px] ml-1">{paneExpanded ? "▲" : "▼"}</span>
            </button>

            {paneExpanded && (
              <div
                className="font-mono overflow-y-auto px-3 py-2"
                style={{ fontSize: "10px", lineHeight: 1.55, maxHeight: 220, background: "rgba(0,0,0,0.3)" }}
              >
                {!paneAlive ? (
                  <span style={{ color: "var(--muted)" }}>Hermes has no active session.</span>
                ) : paneLines.length === 0 ? (
                  <span style={{ color: "var(--muted)" }}>Pane empty…</span>
                ) : (
                  paneLines.map((line, i) => {
                    const t = line.trim();
                    return (
                      <div
                        key={i}
                        className="whitespace-pre-wrap break-all"
                        style={{
                          color: t.startsWith("❯")  ? "#22d3ee"
                               : t.startsWith("⏺") ? HERMES_YELLOW
                               : "rgb(113 113 122)",
                        }}
                      >
                        {line}
                      </div>
                    );
                  })
                )}
                <div ref={paneBottomRef} />
              </div>
            )}
          </div>
        </div>

        {/* ── Right pane: Research archive ─────────────────────────────── */}
        <div className="glass flex min-w-0 flex-1 flex-col rounded-xl overflow-hidden">
          {/* header */}
          <div className="flex shrink-0 items-center gap-2 border-b border-[var(--line)] px-4 py-2.5">
            <span className="readout" style={{ color: HERMES_YELLOW }}>
              Research archive
            </span>
            <span
              className="text-[9px] font-mono text-[var(--muted)] ml-1 border border-[var(--line)] rounded px-1.5 py-0.5"
            >
              SAVED TO DISK
            </span>
            <span className="readout ml-auto text-[var(--muted)]">
              {logEntries.length} report{logEntries.length !== 1 ? "s" : ""}
            </span>
          </div>

          {/* entry list */}
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            {logEntries.length === 0 && cards.length === 0 ? (
              <div className="grid h-full min-h-[200px] place-items-center p-8 text-center">
                <div>
                  <p className="text-sm text-[var(--muted)]">
                    No research saved yet - dispatch Hermes above
                  </p>
                  <p className="readout mt-2 text-[var(--muted)]/60">
                    Results are saved to disk automatically
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-2">
                  {/* Paginated log entries */}
                  {logEntries
                    .slice(archivePage * PAGE_SIZE, (archivePage + 1) * PAGE_SIZE)
                    .map((entry, i) => {
                      const globalIdx = archivePage * PAGE_SIZE + i;
                      return (
                        <LogEntryItem
                          key={entry.id}
                          entry={entry}
                          expanded={expandedIdx === globalIdx}
                          onToggle={() =>
                            setExpandedIdx(expandedIdx === globalIdx ? null : globalIdx)
                          }
                          accent={HERMES_YELLOW}
                          onUpdated={fetchLog}
                          onOpenRoundTable={onOpenRoundTable}
                        />
                      );
                    })}
                  {/* Live transcript cards not yet saved - only on page 0 */}
                  {archivePage === 0 &&
                    cards
                      .filter(
                        (c) =>
                          !savedIdsRef.current.has(
                            parseTarget(c.dispatchText).slice(0, 60)
                          )
                      )
                      .map((card, i) => (
                        <ResearchCardItem
                          key={`live-${i}`}
                          card={card}
                          expanded={expandedIdx === logEntries.length + i}
                          onToggle={() => {
                            const idx = logEntries.length + i;
                            setExpandedIdx(expandedIdx === idx ? null : idx);
                          }}
                          accent={HERMES_YELLOW}
                          onOpenRoundTable={onOpenRoundTable ? (ctx) => onOpenRoundTable(ctx) : undefined}
                        />
                      ))}
                </div>

                {/* Pagination controls */}
                {logEntries.length > PAGE_SIZE && (
                  <div className="mt-4 flex items-center justify-between border-t border-[var(--line)] pt-3">
                    <button
                      onClick={() => {
                        setArchivePage((p) => Math.max(0, p - 1));
                        setExpandedIdx(null);
                      }}
                      disabled={archivePage === 0}
                      className="flex items-center gap-1.5 rounded-lg border border-[var(--line)] px-3 py-1.5 text-[10px] font-mono transition-all disabled:cursor-not-allowed disabled:opacity-30"
                      style={{ color: "var(--muted)" }}
                    >
                      ← Prev
                    </button>
                    <span className="text-[9px] font-mono text-[var(--muted)]">
                      page {archivePage + 1} / {Math.ceil(logEntries.length / PAGE_SIZE)}
                    </span>
                    <button
                      onClick={() => {
                        setArchivePage((p) =>
                          Math.min(Math.ceil(logEntries.length / PAGE_SIZE) - 1, p + 1)
                        );
                        setExpandedIdx(null);
                      }}
                      disabled={(archivePage + 1) * PAGE_SIZE >= logEntries.length}
                      className="flex items-center gap-1.5 rounded-lg border border-[var(--line)] px-3 py-1.5 text-[10px] font-mono transition-all disabled:cursor-not-allowed disabled:opacity-30"
                      style={{ color: "var(--muted)" }}
                    >
                      Next →
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Log entry card (persistent, from disk) ─────────────────────────────────
type Rating = "correct" | "partial" | "wrong";
interface Followup { id: string; question: string; answer?: string; timestamp: string; status: string; }
interface LogEntry {
  id: string; target: string; report: string; timestamp: string;
  depth: string; format: string; agent?: string;
  feedback?: { rating: Rating; note?: string; timestamp: string } | null;
  followups?: Followup[];
}

const RATING_META: Record<Rating, { label: string; color: string; bg: string }> = {
  correct: { label: "Correct",  color: "#4ade80", bg: "rgba(74,222,128,0.12)" },
  partial: { label: "Partial",  color: "#fbbf24", bg: "rgba(251,191,36,0.12)"  },
  wrong:   { label: "Wrong",    color: "#f87171", bg: "rgba(248,113,113,0.12)" },
};

function LogEntryItem({
  entry,
  expanded,
  onToggle,
  accent,
  onUpdated,
  onOpenRoundTable,
}: {
  entry: LogEntry;
  expanded: boolean;
  onToggle: () => void;
  accent: string;
  onUpdated: () => void;
  onOpenRoundTable?: (ctx: RtContext) => void;
}) {
  const [rating, setRating] = useState<Rating | null>((entry as LogEntry).feedback?.rating ?? null);
  const [feedbackNote, setFeedbackNote] = useState((entry as LogEntry).feedback?.note ?? "");
  const [showNoteInput, setShowNoteInput] = useState(false);
  const [savingFeedback, setSavingFeedback] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveOk, setSaveOk] = useState(false);

  const [followupText, setFollowupText] = useState("");
  const [sendingFollowup, setSendingFollowup] = useState(false);
  const followupRef = useRef<HTMLInputElement>(null);

  const date = new Date(entry.timestamp).toLocaleDateString("en", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const preview = entry.report
    .replace(/```[\s\S]*?```/g, "[code]")
    .replace(/\n+/g, " ")
    .slice(0, 140);

  const followupCount = (entry as LogEntry).followups?.length ?? 0;

  async function submitFeedback(r: Rating, note?: string) {
    setSavingFeedback(true);
    setSaveError(null);
    setSaveOk(false);
    try {
      const res = await fetch("/api/research", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: entry.id, feedback: { rating: r, note: note ?? "" } }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setSaveError(body.error ?? `Save failed (${res.status})`);
        setRating((entry as LogEntry).feedback?.rating ?? null);
      } else {
        // close note input, flash saved, refresh list
        setShowNoteInput(false);
        setSaveOk(true);
        setTimeout(() => setSaveOk(false), 2500);
        onUpdated();

        // auto-dispatch to the research agent if feedback needs action
        if (r === "wrong" || r === "partial") {
          const agent = (entry as LogEntry).agent ?? "hermes";
          const noteText = note?.trim();
          let dispatch = "";
          if (r === "wrong") {
            dispatch = `[Feedback: wrong] Your previous research on "${entry.target}" was marked incorrect.${noteText ? ` Reason: ${noteText}` : ""} Please redo this research correctly and return a full updated report.`;
          } else {
            dispatch = `[Feedback: partial] Your previous research on "${entry.target}" was only partially correct.${noteText ? ` Gap: ${noteText}` : ""} Please deepen the research to fill the gaps and return a complete updated report.`;
          }
          fetch("/api/chat/send", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message: dispatch, agent }),
          }).catch(() => {/* session may be offline */});
        }
      }
    } catch {
      setSaveError("Network error - try again");
      setRating((entry as LogEntry).feedback?.rating ?? null);
    } finally {
      setSavingFeedback(false);
    }
  }

  function handleRating(r: Rating) {
    setRating(r);
    setSaveError(null);
    if (r === "wrong" || r === "partial") {
      setShowNoteInput(true);
    } else {
      setShowNoteInput(false);
      submitFeedback(r);
    }
  }

  async function submitFollowup() {
    const q = followupText.trim();
    if (!q) return;
    setSendingFollowup(true);
    setFollowupText("");
    const agent = (entry as LogEntry).agent ?? "hermes";
    let followupId: string | null = null;
    try {
      const res = await fetch("/api/research", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: entry.id, followup: { question: q } }),
      });
      if (res.ok) {
        const updated = (await res.json()) as LogEntry;
        followupId = updated.followups?.[updated.followups.length - 1]?.id ?? null;
        onUpdated();
      }
    } catch {/* transient */} finally {
      setSendingFollowup(false);
    }
    // dispatch directly to the research agent (not Atlas relay). If the agent can't be
    // reached (offline, or a cold spawn that never became ready), surface a visible
    // failure on the followup instead of leaving it on "researching…" forever.
    let delivered = false;
    try {
      const send = await fetch("/api/chat/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent,
          message: `[Research followup] Topic: "${entry.target}" | Question: ${q}`,
        }),
      });
      delivered = send.ok;
    } catch {/* network/offline - treated as not delivered below */}
    if (!delivered && followupId) {
      await fetch("/api/research", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: entry.id,
          resolveFollowup: {
            followupId,
            answer: `Could not reach ${agent}. The session is offline or did not start in time. Try again in a moment.`,
          },
        }),
      }).catch(() => {});
      onUpdated();
    }
  }

  return (
    <div
      className="rounded-xl overflow-hidden transition-shadow"
      style={{
        border: `1px solid ${expanded ? HERMES_BORDER : "var(--line)"}`,
        background: expanded ? "rgba(245,197,66,0.03)" : "rgba(255,255,255,0.015)",
        boxShadow: expanded ? `0 0 0 1px ${HERMES_BORDER}` : "none",
      }}
    >
      {/* ── Collapsed header - always visible ─────────────────────── */}
      <button
        className="w-full flex items-start gap-3 px-4 py-3 text-left hover:bg-white/[0.02] transition-colors"
        onClick={onToggle}
        aria-expanded={expanded}
      >
        {/* Hermes avatar pill */}
        <span
          className="mt-0.5 shrink-0 grid place-items-center rounded-full text-[0.5rem] font-bold font-mono"
          style={{
            width: 24,
            height: 24,
            background: HERMES_DIM,
            border: `1.5px solid ${accent}`,
            color: accent,
          }}
        >
          {(entry.agent ?? "H").slice(0, 1).toUpperCase()}
        </span>

        {/* title + meta row */}
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-[var(--text)] leading-snug line-clamp-2">
            {entry.target}
          </p>
          <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
            <span className="text-[9px] font-mono text-[var(--muted)]">{date}</span>
            <span
              className="text-[8.5px] font-mono rounded px-1.5 py-0.5 border"
              style={{ borderColor: `${accent}55`, color: accent }}
            >
              {entry.depth}
            </span>
            {rating && (
              <span
                className="text-[8.5px] font-mono rounded-full px-2 py-0.5"
                style={{
                  color: RATING_META[rating].color,
                  background: RATING_META[rating].bg,
                }}
              >
                {RATING_META[rating].label}
              </span>
            )}
            {followupCount > 0 && (
              <span
                className="text-[8.5px] font-mono rounded px-1.5 py-0.5 border border-[var(--line)]"
                style={{ color: "var(--muted)" }}
              >
                {followupCount} followup{followupCount !== 1 ? "s" : ""}
              </span>
            )}
          </div>
        </div>

        {/* chat + chevron */}
        <div className="flex items-center gap-1.5 shrink-0">
          {onOpenRoundTable && (
            <span
              role="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenRoundTable({
                  title: entry.target,
                  report: entry.report,
                  agents: [entry.agent ?? "hermes"],
                  seedMessage: `Let's discuss the research on "${entry.target}".\n\nReport summary:\n${entry.report.slice(0, 800)}${entry.report.length > 800 ? "\n\n[full report in context]" : ""}`,
                });
              }}
              className="rounded px-2 py-0.5 text-[0.6rem] font-mono cursor-pointer transition-colors hover:bg-white/[0.06]"
              style={{ border: "1px solid var(--line)", color: "var(--muted)" }}
              title="Open in Meeting Room"
            >
              ↗ chat
            </span>
          )}
          <span
            className="text-[9px] font-mono transition-transform"
            style={{ color: "var(--muted)", transform: expanded ? "rotate(180deg)" : "none" }}
          >
            ▼
          </span>
        </div>
      </button>

      {/* preview strip (collapsed only) */}
      {!expanded && (
        <p className="px-4 pb-3 text-[10.5px] text-[var(--muted)] leading-relaxed line-clamp-2 pl-[52px]">
          {preview}…
        </p>
      )}

      {/* ── Expanded body ──────────────────────────────────────────── */}
      {expanded && (
        <div className="px-4 pb-4 pt-1 flex flex-col gap-4">
          {/* left accent line above report */}
          <div
            className="rounded-lg overflow-y-auto"
            style={{
              maxHeight: 500,
              borderLeft: `3px solid ${HERMES_BORDER}`,
              paddingLeft: "0.875rem",
            }}
          >
            <p className="text-[11.5px] text-zinc-300 leading-relaxed whitespace-pre-wrap">
              {entry.report}
            </p>
          </div>

          {/* ── Feedback bar ─────────────────────────────────────── */}
          <div className="flex flex-col gap-2.5">
            <p className="text-[9px] font-mono text-[var(--muted)] uppercase tracking-widest">
              Was this report accurate?
            </p>
            <div className="flex items-center gap-2 flex-wrap">
              {(["correct", "partial", "wrong"] as Rating[]).map((r) => {
                const m = RATING_META[r];
                const active = rating === r;
                return (
                  <button
                    key={r}
                    onClick={() => handleRating(r)}
                    disabled={savingFeedback}
                    className="px-3 py-1.5 rounded-full text-[10px] font-mono font-bold transition-all cursor-pointer"
                    style={{
                      background: active ? m.bg : "transparent",
                      border: `1.5px solid ${active ? m.color : "rgba(255,255,255,0.1)"}`,
                      color: active ? m.color : "var(--muted)",
                      opacity: savingFeedback ? 0.5 : 1,
                    }}
                  >
                    {r === "correct" ? "✓ Correct" : r === "partial" ? "~ Partial" : "✗ Wrong"}
                  </button>
                );
              })}
              {saveOk && (
                <span className="font-mono text-[9px]" style={{ color: "#4ade80" }}>saved ✓</span>
              )}
              {saveError && (
                <span className="font-mono text-[9px]" style={{ color: "#f87171" }}>{saveError}</span>
              )}
            </div>

            {showNoteInput && (
              <div className="flex flex-col gap-2">
                <textarea
                  value={feedbackNote}
                  onChange={(e) => setFeedbackNote(e.target.value)}
                  placeholder={
                    rating === "wrong"
                      ? "What was wrong? (e.g. wrong repo, incorrect URL)"
                      : "What was partially correct?"
                  }
                  rows={2}
                  className="resize-none rounded-lg bg-black/30 px-3 py-2 text-[11px] text-[var(--text)] placeholder:text-zinc-600 focus:outline-none"
                  style={{ border: "1px solid rgba(255,255,255,0.1)" }}
                />
                <div className="flex gap-2 items-center">
                  <button
                    onClick={() => rating && submitFeedback(rating, feedbackNote)}
                    disabled={savingFeedback}
                    className="px-3 py-1.5 rounded-lg text-[10px] font-mono cursor-pointer"
                    style={{
                      background: `${accent}22`,
                      border: `1px solid ${accent}44`,
                      color: accent,
                      opacity: savingFeedback ? 0.5 : 1,
                    }}
                  >
                    {savingFeedback ? "Saving…" : "Save feedback"}
                  </button>
                  <button
                    onClick={() => { setShowNoteInput(false); setRating((entry as LogEntry).feedback?.rating ?? null); }}
                    className="px-3 py-1.5 rounded-lg text-[10px] font-mono cursor-pointer"
                    style={{ color: "var(--muted)" }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {entry.feedback?.note && !showNoteInput && (
              <p
                className="text-[10.5px] text-zinc-400 italic pl-3"
                style={{
                  borderLeft: `2px solid ${rating ? RATING_META[rating].color : "var(--line)"}`,
                }}
              >
                {entry.feedback.note}
              </p>
            )}
          </div>

          {/* ── Followup chat ────────────────────────────────────── */}
          <div className="flex flex-col gap-3">
            <p className="text-[9px] font-mono text-[var(--muted)] uppercase tracking-widest">
              Followup chat
              {followupCount > 0 && (
                <span className="ml-1.5 normal-case text-[8px]">
                  · {followupCount} message{followupCount !== 1 ? "s" : ""}
                </span>
              )}
            </p>

            {/* chat thread */}
            {(entry.followups ?? []).length > 0 && (
              <div className="flex flex-col gap-3">
                {(entry.followups ?? []).map((fu) => (
                  <div key={fu.id} className="flex flex-col gap-1.5">
                    {/* user question - right */}
                    <div className="flex justify-end">
                      <div
                        className="max-w-[80%] rounded-xl rounded-tr-sm px-3 py-2 text-[11px] leading-relaxed"
                        style={{
                          background: "rgba(34,211,238,0.1)",
                          border: "1px solid rgba(34,211,238,0.2)",
                          color: "#22d3ee",
                        }}
                      >
                        {fu.question}
                      </div>
                    </div>
                    {/* Hermes answer - left */}
                    {fu.answer ? (
                      <div className="flex items-start gap-2">
                        <span
                          className="shrink-0 grid place-items-center rounded-full text-[0.45rem] font-bold font-mono mt-0.5"
                          style={{
                            width: 18,
                            height: 18,
                            background: HERMES_DIM,
                            border: `1.5px solid ${accent}`,
                            color: accent,
                          }}
                        >
                          H
                        </span>
                        <div
                          className="max-w-[80%] rounded-xl rounded-tl-sm px-3 py-2 text-[11px] leading-relaxed whitespace-pre-wrap"
                          style={{
                            background: HERMES_DIM,
                            border: `1px solid ${HERMES_BORDER}`,
                            color: "#e4c76b",
                          }}
                        >
                          {fu.answer}
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 pl-7">
                        <span
                          className="inline-block rounded-full animate-pulse"
                          style={{ width: 5, height: 5, background: accent }}
                        />
                        <span
                          className="text-[10px] font-mono animate-pulse"
                          style={{ color: accent }}
                        >
                          {researchingLabel(entry.agent)}
                        </span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* followup input */}
            <div className="flex gap-2 items-center">
              <input
                ref={followupRef}
                value={followupText}
                onChange={(e) => setFollowupText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    submitFollowup();
                  }
                }}
                placeholder="Ask a followup or add context…"
                className="flex-1 rounded-lg px-3 py-2 text-[11px] text-[var(--text)] placeholder:text-zinc-600 focus:outline-none bg-black/30"
                style={{ border: "1px solid rgba(255,255,255,0.1)" }}
              />
              <button
                onClick={submitFollowup}
                disabled={!followupText.trim() || sendingFollowup}
                className="shrink-0 px-3 py-2 rounded-lg text-[10px] font-mono font-bold transition-all disabled:opacity-40"
                style={{
                  background: `${accent}22`,
                  border: `1px solid ${accent}44`,
                  color: accent,
                }}
              >
                {sendingFollowup ? "…" : "Ask"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Sub-components ─────────────────────────────────────────────────────────

function HermesStatusDot({ active }: { active: boolean | null }) {
  if (active === null) {
    return (
      <span className="readout text-[var(--muted)]/50 text-[0.5rem]">checking...</span>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      <span
        className="h-1.5 w-1.5 rounded-full"
        style={{
          background: active ? HERMES_YELLOW : "rgb(113,113,122)",
          boxShadow: active ? `0 0 6px 1px rgba(245,197,66,0.5)` : "none",
        }}
      />
      <span
        className="readout text-[0.5rem]"
        style={{ color: active ? HERMES_YELLOW : "rgb(113,113,122)" }}
      >
        {active ? "HERMES ONLINE" : "HERMES OFFLINE"}
      </span>
    </div>
  );
}

function PillToggle<T extends string>({
  options,
  value,
  onChange,
  accent,
}: {
  options: T[];
  value: T;
  onChange: (v: T) => void;
  accent: string;
}) {
  return (
    <div className="flex gap-1 flex-wrap">
      {options.map((opt) => {
        const active = opt === value;
        return (
          <button
            key={opt}
            onClick={() => onChange(opt)}
            className="rounded-md px-2.5 py-1 text-xs transition-all"
            style={{
              background: active ? `rgba(245,197,66,0.18)` : "rgba(255,255,255,0.04)",
              border: `1px solid ${active ? accent : "var(--line)"}`,
              color: active ? accent : "var(--muted)",
              fontFamily: "var(--font-display), sans-serif",
              letterSpacing: "0.1em",
              textTransform: "uppercase",
            }}
          >
            {opt}
          </button>
        );
      })}
    </div>
  );
}

function SendingSpinner({ color }: { color: string }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth="2.5"
      strokeLinecap="round"
      style={{ animation: "spin 0.8s linear infinite" }}
    >
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      <circle cx="12" cy="12" r="10" strokeOpacity="0.25" />
      <path d="M12 2a10 10 0 0 1 10 10" />
    </svg>
  );
}

// ── Parsing helpers ────────────────────────────────────────────────────────

function parseFindings(text: string): string[] {
  // extract bullet/numbered list items
  const lines = text.split('\n');
  return lines
    .map(l => l.replace(/^[\s•\-\*\d\.]+/, '').trim())
    .filter(l => l.length > 10 && l.length < 300)
    .slice(0, 6);
}

function parseApplied(text: string): string[] {
  // look for lines containing applied/implementation signals
  const signals = /applied|implementing|using|shipped|built|added|updated/i;
  return text.split('\n')
    .filter(l => signals.test(l) && l.trim().length > 10)
    .map(l => l.trim().replace(/^[-•\*]\s*/, ''))
    .slice(0, 3);
}

function parseMaterials(text: string): string[] {
  // extract source/tool mentions
  const matches = text.match(/`[^`]+`|https?:\/\/[^\s)]+|\b(?:GitHub|Notion|PostHog|Linear|docs?\.|npm|PyPI)\S*/g) ?? [];
  return [...new Set(matches)].slice(0, 5);
}

// ── ResearchCardItem ────────────────────────────────────────────────────────

const GRN = "rgba(34,197,94,1)";
const GRN_DIM = "rgba(34,197,94,0.18)";
const GRN_BORDER = "rgba(34,197,94,0.5)";

function ResearchCardItem({
  card,
  expanded,
  onToggle,
  accent,
  onOpenRoundTable,
}: {
  card: ResearchCard;
  expanded: boolean;
  onToggle: () => void;
  accent: string;
  onOpenRoundTable?: (ctx: RtContext) => void;
}) {
  const target = parseTarget(card.dispatchText);
  const hasMore = card.response.length > 400;

  // extract depth/format from dispatch text for display
  const depthMatch = card.dispatchText.match(/Depth:\s*([^|]+)/);
  const formatMatch = card.dispatchText.match(/Format:\s*([^|]+)/);
  const depthLabel = depthMatch ? depthMatch[1].trim() : null;
  const formatLabel = formatMatch ? formatMatch[1].trim() : null;

  // parsed content
  const findings = parseFindings(card.response);
  const applied = parseApplied(card.response);
  const materials = parseMaterials(card.response);
  const sourceCount = materials.length || 1;

  // findings display: show 4, rest behind "show more"
  const [showAllFindings, setShowAllFindings] = useState(false);
  const visibleFindings = showAllFindings ? findings : findings.slice(0, 4);
  const hiddenCount = findings.length - 4;

  return (
    <div
      className="px-4 py-3 transition-colors hover:bg-white/[0.02]"
      style={{ borderLeft: `2px solid ${accent}` }}
    >
      {/* ── Row 1: title + dispatch metadata tags ── */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-[var(--text)]" style={{ fontSize: 15 }}>
            {target}
          </p>
          <div className="mt-0.5 flex flex-wrap gap-1.5">
            {depthLabel && (
              <span
                className="readout px-1.5 py-0.5 rounded text-[0.45rem]"
                style={{
                  background: "rgba(255,255,255,0.04)",
                  border: "1px solid var(--line)",
                  color: "var(--muted)",
                }}
              >
                {depthLabel}
              </span>
            )}
            {formatLabel && (
              <span
                className="readout px-1.5 py-0.5 rounded text-[0.45rem]"
                style={{
                  background: "rgba(255,255,255,0.04)",
                  border: "1px solid var(--line)",
                  color: "var(--muted)",
                }}
              >
                {formatLabel}
              </span>
            )}
          </div>
        </div>

        {/* ↗ Chat + Expand buttons */}
        <div className="flex shrink-0 items-center gap-1.5">
          {onOpenRoundTable && (
            <button
              onClick={() => onOpenRoundTable({
                title: target,
                report: card.response,
                agents: ["hermes"],
                seedMessage: `Let's discuss the research on "${target}". Here's the report:\n\n${card.response.slice(0, 800)}${card.response.length > 800 ? "\n\n[truncated - full report loaded in context]" : ""}`,
              })}
              className="rounded px-2 py-0.5 text-[0.65rem] transition-colors"
              style={{
                background: "rgba(255,255,255,0.04)",
                border: "1px solid var(--line)",
                color: "var(--muted)",
                fontFamily: "var(--font-display), sans-serif",
                letterSpacing: "0.12em",
                textTransform: "uppercase",
              }}
              title="Open in Meeting Room"
            >
              ↗ Chat
            </button>
          )}
          {hasMore && (
            <button
              onClick={onToggle}
              className="rounded px-2 py-0.5 text-[0.65rem] transition-colors"
              style={{
                background: expanded ? HERMES_DIM : "rgba(255,255,255,0.04)",
                border: `1px solid ${expanded ? HERMES_BORDER : "var(--line)"}`,
                color: expanded ? accent : "var(--muted)",
                fontFamily: "var(--font-display), sans-serif",
                letterSpacing: "0.12em",
                textTransform: "uppercase",
              }}
            >
              {expanded ? "Collapse" : "Expand"}
            </button>
          )}
        </div>
      </div>

      {/* ── Row 2: agent avatar + source count + status badge ── */}
      <div className="mt-2 flex items-center gap-2">
        {/* Hermes avatar */}
        <div
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[0.6rem] font-bold"
          style={{
            border: `1.5px solid ${HERMES_YELLOW}`,
            color: HERMES_YELLOW,
            background: HERMES_DIM,
          }}
        >
          H
        </div>
        <span className="text-[0.6rem] text-[var(--muted)]" style={{ fontFamily: "var(--font-display), sans-serif", letterSpacing: "0.08em" }}>
          Hermes
        </span>
        <span className="text-[0.55rem] text-[var(--muted)]/60">
          {sourceCount} source{sourceCount !== 1 ? "s" : ""}
        </span>
        {/* status badge */}
        <div className="ml-auto flex items-center gap-1">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ background: HERMES_YELLOW, boxShadow: `0 0 4px 1px rgba(245,197,66,0.5)` }}
          />
          <span
            className="readout text-[0.45rem]"
            style={{ color: HERMES_YELLOW }}
          >
            COMPLETE
          </span>
        </div>
      </div>

      {/* ── Row 3: progress bar (always 100% - card only exists when response arrived) ── */}
      <div className="mt-2 h-[5px] rounded-[3px] overflow-hidden" style={{ background: "var(--line)" }}>
        <div
          className="h-full rounded-[3px] transition-all"
          style={{ width: "100%", background: HERMES_YELLOW }}
        />
      </div>

      {/* ── Row 4: materials tags ── */}
      {materials.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {materials.map((m, i) => (
            <span
              key={i}
              className="text-[0.55rem] font-mono px-1.5 py-0.5 rounded"
              style={{
                border: "1px solid var(--line)",
                color: "var(--muted)",
              }}
            >
              {m}
            </span>
          ))}
        </div>
      )}

      {/* ── Row 5: two-column findings / applied grid ── */}
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {/* Left: Findings */}
        <div>
          <p
            className="mb-1.5 uppercase tracking-widest"
            style={{ fontSize: "8.5px", fontFamily: "var(--font-mono), ui-monospace, monospace", color: "var(--muted)" }}
          >
            Findings
          </p>
          {findings.length === 0 ? (
            <p className="text-[0.6rem] italic text-[var(--muted)]/50">No structured findings</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {visibleFindings.map((f, i) => (
                <li key={i} className="flex items-start gap-1.5 text-[0.65rem] text-[var(--muted)]">
                  <span
                    className="mt-[3px] inline-block h-1 w-1 shrink-0 rounded-full"
                    style={{ background: HERMES_YELLOW }}
                  />
                  <span className="leading-relaxed">{f}</span>
                </li>
              ))}
              {!showAllFindings && hiddenCount > 0 && (
                <li>
                  <button
                    onClick={() => setShowAllFindings(true)}
                    className="text-[0.55rem] transition-colors"
                    style={{ color: HERMES_YELLOW, fontFamily: "var(--font-display), sans-serif", letterSpacing: "0.08em" }}
                  >
                    +{hiddenCount} more
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>

        {/* Right: Applied */}
        <div>
          <p
            className="mb-1.5 uppercase tracking-widest"
            style={{ fontSize: "8.5px", fontFamily: "var(--font-mono), ui-monospace, monospace", color: "var(--muted)" }}
          >
            Applied
          </p>
          {applied.length === 0 ? (
            <div
              className="rounded-lg px-3 py-2 text-[0.65rem] italic"
              style={{
                border: "1px dashed rgba(255,255,255,0.12)",
                color: "var(--muted)",
              }}
            >
              Not yet applied to active work
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {applied.map((a, i) => (
                <div
                  key={i}
                  className="rounded-lg px-3 py-2 text-[0.65rem] leading-relaxed"
                  style={{
                    border: `1px dashed ${GRN_BORDER}`,
                    color: GRN,
                    background: GRN_DIM,
                  }}
                >
                  <span className="mr-1">→</span>{a}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── Expanded: raw full response ── */}
      {expanded && (
        <div className="mt-3 border-t border-[var(--line)] pt-3">
          <p
            className="text-xs leading-relaxed"
            style={{
              fontFamily: "var(--font-mono), ui-monospace, monospace",
              color: "var(--muted)",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {card.response}
          </p>
        </div>
      )}
    </div>
  );
}
