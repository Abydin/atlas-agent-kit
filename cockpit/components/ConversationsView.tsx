"use client";
import { useEffect, useState } from "react";
import type { ConversationThread, ConversationTurn } from "@/lib/conversations";
import type { DispatchEntry } from "@/lib/dispatchHistory";
import type { Agent } from "@/lib/pantheon";

const ATLAS_COLOR = "var(--accent)";

/** you/atlas bubble - same shape as RoundTableView's Bubble so the two rooms
 * read as one visual language, without importing RoundTable's roster-specific
 * types. */
function TurnBubble({ turn }: { turn: ConversationTurn }) {
  const isYou = turn.role === "you";
  const label = isYou ? "You" : "Atlas";
  const color = isYou ? "var(--text)" : ATLAS_COLOR;
  return (
    <div className={`flex ${isYou ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
          isYou
            ? "bg-[var(--accent-dim)] text-[var(--text)] shadow-[inset_0_0_0_1px_var(--line-strong)]"
            : "border border-[var(--line)] bg-black/20 text-zinc-200"
        }`}
        style={isYou ? {} : { borderColor: `${color}30` }}
      >
        <div className="readout mb-1 !text-[0.5rem]" style={{ color: `${color}${isYou ? "" : "cc"}` }}>
          {label}
          {turn.ts && <span className="ml-2 normal-case tracking-normal text-zinc-600">{fmtTime(turn.ts)}</span>}
        </div>
        <div className="whitespace-pre-wrap break-words">{turn.text || "(empty)"}</div>
      </div>
    </div>
  );
}

/** Council (Round Table) turn bubble - mirrors RoundTableView's Bubble
 * (convener/agent/synthesis roles, per-agent color) since a saved council should
 * read exactly like the live room it was captured from. */
function CouncilBubble({ turn, agents }: { turn: ConversationTurn; agents: Agent[] }) {
  const isConvener = turn.role === "convener";
  const isSynthesis = turn.role === "synthesis";
  const speakerId = turn.speaker ?? (isSynthesis ? "atlas" : isConvener ? "convener" : "agent");
  const agentMeta = agents.find((g) => g.name.toLowerCase() === speakerId);
  const color = isConvener ? "var(--text)" : isSynthesis ? ATLAS_COLOR : agentMeta?.color ?? "#5b6675";
  const label = isConvener ? "You" : isSynthesis ? "Atlas (synthesis)" : agentMeta?.name ?? speakerId;

  return (
    <div className={`flex ${isConvener ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
          isConvener
            ? "bg-[var(--accent-dim)] text-[var(--text)] shadow-[inset_0_0_0_1px_var(--line-strong)]"
            : isSynthesis
              ? "border-2 border-[var(--accent)] bg-black/30 text-zinc-200"
              : "border border-[var(--line)] bg-black/20 text-zinc-200"
        }`}
        style={isConvener ? {} : { borderColor: isSynthesis ? undefined : `${color}30` }}
      >
        <div className="readout mb-1 !text-[0.5rem]" style={{ color: `${color}${isConvener ? "" : "cc"}` }}>
          {label}
          {turn.ts && <span className="ml-2 normal-case tracking-normal text-zinc-600">{fmtTime(turn.ts)}</span>}
        </div>
        <div className="whitespace-pre-wrap break-words">{turn.text || "(empty)"}</div>
      </div>
    </div>
  );
}

function fmtTime(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** One dispatch event - this is what's captured of BACKGROUND (tmux/agent)
 * agent activity: a one-line task label + status, NOT the agent's actual
 * reasoning or output - that path never transits a cockpit request, so it
 * can't be captured the way councils/asks are. Rendered distinctly from the
 * chat bubbles above so it can't be mistaken for a real conversation turn. */
function DispatchRow({ entry, agents }: { entry: DispatchEntry; agents: Agent[] }) {
  const agentColor = agents.find((g) => g.name.toLowerCase() === entry.agent.toLowerCase())?.color ?? "#8b9099";
  const statusColor =
    entry.status === "done" ? "#5ad1a0" : entry.status === "failed" ? "#ef4444" : entry.status === "blocked" ? "#f59e0b" : "#52cdec";
  return (
    <div className="flex items-start gap-3 border-b border-[var(--line)] px-4 py-2.5 last:border-b-0">
      <span
        className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: statusColor, boxShadow: `0 0 5px ${statusColor}` }}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-display text-xs font-semibold capitalize tracking-wide" style={{ color: agentColor }}>
            {entry.agent}
          </span>
          {entry.taskId && <span className="readout !text-[0.55rem] text-zinc-600">{entry.taskId}</span>}
          <span className="readout !text-[0.55rem]" style={{ color: statusColor }}>
            {entry.status}
          </span>
          {entry.ts && <span className="ml-auto text-[0.65rem] text-zinc-600">{fmtTime(entry.ts)}</span>}
        </div>
        {entry.summary && <div className="mt-0.5 truncate text-[0.75rem] text-zinc-400">{entry.summary}</div>}
      </div>
    </div>
  );
}

const TYPE_LABEL: Record<string, string> = {
  council: "Round Table",
  ask: "Ask",
  direct: "Direct",
};

function ThreadCard({
  thread,
  agents,
  onResume,
}: {
  thread: ConversationThread;
  agents: Agent[];
  onResume?: (conversationId: string) => void;
}) {
  // "council" threads get the CouncilBubble treatment (convener/agent/synthesis
  // roles, per-agent color). "ask"/"direct" threads are two-party (you<->atlas)
  // like the flight-recorder threads, just with a title/status header on top
  // - TurnBubble already renders that shape correctly (t-232 Phase 2).
  const hasMeta = thread.type && thread.type !== "atlas";
  const isCouncil = thread.type === "council";
  return (
    <div className="glass card">
      <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--line)] pb-2">
        {hasMeta ? (
          <>
            <span className="readout !text-[0.55rem] text-[var(--accent)]">
              {TYPE_LABEL[thread.type!] ?? thread.type}
            </span>
            <span className="font-display text-xs tracking-wide text-[var(--text)]">
              {thread.title || "(untitled)"}
            </span>
            {thread.status && (
              <span className="readout !text-[0.55rem] text-zinc-500">{thread.status}</span>
            )}
          </>
        ) : (
          <span className="readout !text-[0.55rem] text-zinc-500">
            session {thread.session || "(unlabeled)"}
          </span>
        )}
        <span className="ml-auto readout !text-[0.55rem] text-zinc-600">
          {fmtTime(thread.firstTs)} - {fmtTime(thread.lastTs)}
        </span>
        {isCouncil && onResume && (
          <button
            onClick={() => onResume(thread.session)}
            className="shrink-0 rounded border border-[var(--line)] px-2 py-0.5 text-[9px] font-mono text-[var(--muted)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--accent)]"
            title="Reload this council into Round Table and keep appending to it"
          >
            RESUME
          </button>
        )}
      </div>
      <div className="flex flex-col gap-2 py-1">
        {thread.turns.map((turn, i) =>
          isCouncil ? (
            <CouncilBubble key={`${thread.session}-${i}`} turn={turn} agents={agents} />
          ) : (
            <TurnBubble key={`${thread.session}-${i}`} turn={turn} />
          ),
        )}
      </div>
    </div>
  );
}

export function ConversationsView({
  onResume,
}: {
  onResume?: (conversationId: string) => void;
} = {}) {
  const [threads, setThreads] = useState<ConversationThread[] | null>(null);
  const [dispatches, setDispatches] = useState<DispatchEntry[] | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);

  useEffect(() => {
    fetch("/api/conversations")
      .then((r) => r.json())
      .then((d) => setThreads(Array.isArray(d.threads) ? d.threads : []))
      .catch(() => setThreads([]));
    fetch("/api/reports/dispatches")
      .then((r) => r.json())
      .then((d) => setDispatches(Array.isArray(d.entries) ? d.entries : []))
      .catch(() => setDispatches([]));
    fetch("/api/agents")
      .then((r) => r.json())
      .then((d) => setAgents(Array.isArray(d.agents) ? d.agents : []))
      .catch(() => {});
  }, []);

  return (
    <div className="h-full overflow-y-auto p-6 pb-20">
      <div className="section-head mb-2">
        <h2 className="section-title">Conversations</h2>
        <span className="readout !tracking-normal text-[var(--accent)]">
          {threads === null ? "…" : `${threads.length} thread${threads.length === 1 ? "" : "s"}`}
        </span>
        <span className="rule" />
      </div>

      {/* Honest scope note (narrowed by t-315 Phase 1, extended by t-232 Phase
          2) - you<->Atlas turns, Round Table councils, and Ask-panel
          exchanges are now durable here (councils survive tab close:
          per-round auto-save + an explicit End & Save; Ask threads capture
          per exchange, keyed per task-entity). "Direct agent chat" has no
          surface separate from Round Table that transits a cockpit
          request/response - the one direct-chat UI (Agent Profile's command
          spine) talks to a live tmux pane, which is the same uncapturable
          background-dispatch path as below, so it stays out of scope here
          (Phase 3 territory: a flight-recorder-style scanner over agent
          transcripts, not a cockpit API hook). Background dispatch execution
          (the tmux/agent path) never transits a cockpit request, so it still
          can't be captured as dialogue - only its label (task assigned ->
          status) shows below, and that stays true regardless of phase. */}
      <p className="mb-5 max-w-2xl text-[0.72rem] leading-relaxed text-zinc-500">
        You ↔ Atlas turns, Round Table councils, and Ask-panel exchanges are durable here - a
        council survives closing the tab and can be resumed. Direct agent chat (the command spine
        talking to an agent&apos;s own tmux session) runs the same background-dispatch path as below,
        so it <span className="text-zinc-400">still isn&apos;t captured as dialogue</span> - only
        the dispatch ledger (task assigned → status) shows below, as labels, not dialogue.
      </p>

      {threads === null ? (
        <div className="grid h-40 place-items-center text-sm text-[var(--muted)]">Loading…</div>
      ) : threads.length === 0 ? (
        <div className="grid h-40 place-items-center text-center">
          <p className="max-w-sm text-sm text-[var(--muted)]">
            No conversations recorded yet. Run <code>flight_recorder.py scan</code> for you ↔ Atlas
            history, or start a Round Table council.
          </p>
        </div>
      ) : (
        <div className="mb-8 flex flex-col gap-6">
          {threads.map((thread) => (
            <ThreadCard
              key={`${thread.type ?? "atlas"}-${thread.session || "no-session"}`}
              thread={thread}
              agents={agents}
              onResume={onResume}
            />
          ))}
        </div>
      )}

      <div className="section-head mb-2">
        <h3 className="section-title !text-sm">Agent dispatch events</h3>
        <span className="readout !tracking-normal text-zinc-600">
          {dispatches === null ? "…" : `${dispatches.length}`}
        </span>
        <span className="rule" />
      </div>

      {dispatches === null ? (
        <div className="grid h-24 place-items-center text-sm text-[var(--muted)]">Loading…</div>
      ) : dispatches.length === 0 ? (
        <div className="grid h-24 place-items-center text-center">
          <p className="max-w-sm text-sm text-[var(--muted)]">No dispatch events recorded yet.</p>
        </div>
      ) : (
        <div className="glass card !p-0">
          {dispatches.slice(0, 100).map((entry) => (
            <DispatchRow key={entry.dispatchId} entry={entry} agents={agents} />
          ))}
        </div>
      )}
    </div>
  );
}
