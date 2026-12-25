"use client";
import { useEffect, useRef, useState } from "react";
import type { Agent } from "@/lib/pantheon";
import { parseProjectCommand, findTaskIdMentions } from "@/lib/projectCommand";
import { usePersistentState } from "@/lib/clientHooks";

const RT_MESSAGES_KEY = "atlas-agent-kit.roundtable.chat.v1";
const RT_PARTICIPANTS_KEY = "atlas-agent-kit.roundtable.participants.v1";
const RT_CONVERSATION_ID_KEY = "atlas-agent-kit.roundtable.conversationId.v1";

/** Client-side conversationId mint (t-315 Phase 1) - same shape as the
 * server's newConversationId in lib/conversationStore.ts, duplicated here
 * because that module pulls in node:fs and isn't importable client-side.
 * Minted at first send, not at mount, per the capture design. */
function mintConversationId(): string {
  return `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

type RtMsg = {
  id: string;
  role: "convener" | "agent" | "synthesis";
  agent: string;
  text: string;
  ts: number;
  pending?: boolean;
  performed?: boolean;
  /** True while a perform-mode summon is running off-table (t-335) - swaps the pending
   * bubble's copy from "thinking…" to "working off-table…". */
  working?: boolean;
};

/** Wire shape of app/api/roundtable's NDJSON stream (t-335). Duplicated here (rather
 * than imported from lib/roundtableStream.ts) because that module pulls in node-only
 * deps (fs, child_process via lib/pantheon/lib/model) that must never reach the client
 * bundle - the same reason mintConversationId above duplicates its server counterpart. */
type RoundStreamEvent =
  | { type: "plan"; agenda: string; speakers: string[] }
  | { type: "turn"; index: number; agent: string; text: string; ok: boolean }
  | { type: "invited"; agents: string[] }
  | { type: "perform_dropped"; agent: string; text: string }
  | { type: "perform_start"; agent: string; reason: string }
  | { type: "perform_result"; agent: string; ok: boolean; text: string }
  | { type: "synthesis"; agent: "atlas"; text: string; modelPath: string; capped: boolean }
  | { type: "heartbeat"; ts: number }
  | {
      type: "done";
      agenda: string;
      invited: string[];
      performed: { agent: string; ok: boolean }[];
      modelPath: string;
      capped: boolean;
    }
  | { type: "error"; error: string };

// Atlas is the coordinator - not in the pantheon roster, always synthesises.
const ATLAS_COLOR = "var(--accent)";
const ATLAS_ENTRY: Agent = { name: "Atlas", status: "coordinator", role: "Orchestrator", color: ATLAS_COLOR };

function agentColor(id: string, agents: Agent[]): string {
  if (id === "atlas") return ATLAS_COLOR;
  return agents.find((g) => g.name.toLowerCase() === id)?.color ?? "#5b6675";
}

function agentLabel(id: string, agents: Agent[]): string {
  if (id === "atlas") return "Atlas";
  return agents.find((g) => g.name.toLowerCase() === id)?.name ?? id;
}

/* ---- Roster chip (mobile top row) ---------------------------------------- */
function RosterChip({
  id,
  agents,
  onRemove,
}: {
  id: string;
  agents: Agent[];
  onRemove: (id: string) => void;
}) {
  const color = agentColor(id, agents);
  const label = agentLabel(id, agents);
  return (
    <div
      className="flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-black/30 px-2.5 py-1 text-[0.7rem]"
      style={{ borderColor: `${color}40` }}
    >
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: color, boxShadow: `0 0 5px ${color}` }}
      />
      <span className="font-display tracking-wide" style={{ color }}>
        {label}
      </span>
      {id !== "atlas" && (
        <button
          onClick={() => onRemove(id)}
          className="ml-0.5 grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full text-[var(--muted)] transition-colors hover:text-[var(--text)]"
          title={`Remove ${label}`}
        >
          ×
        </button>
      )}
    </div>
  );
}

/* ---- Roster row (desktop left rail) --------------------------------------- */
function RosterRow({
  id,
  agents,
  onRemove,
}: {
  id: string;
  agents: Agent[];
  onRemove: (id: string) => void;
}) {
  const color = agentColor(id, agents);
  const label = agentLabel(id, agents);
  return (
    <div className="group flex items-center gap-2 rounded-lg px-3 py-2 transition-colors hover:bg-white/[0.03]">
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ background: color, boxShadow: `0 0 7px ${color}` }}
      />
      <span className="flex-1 font-display text-sm tracking-wide" style={{ color }}>
        {label}
      </span>
      {id !== "atlas" && (
        <button
          onClick={() => onRemove(id)}
          className="hidden h-5 w-5 shrink-0 place-items-center rounded text-[var(--muted)] transition-colors hover:text-[var(--text)] group-hover:grid"
          title={`Remove ${label}`}
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  );
}

/* ---- Message bubble ------------------------------------------------------- */
function Bubble({ msg, agents }: { msg: RtMsg; agents: Agent[] }) {
  const isConvener = msg.role === "convener";
  const isSynthesis = msg.role === "synthesis";
  const color = isConvener ? "var(--text)" : agentColor(msg.agent, agents);
  const label = isConvener ? "You" : agentLabel(msg.agent, agents);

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
        <div
          className="readout mb-1 !text-[0.5rem]"
          style={{ color: `${color}${isConvener ? "" : "cc"}` }}
        >
          {isSynthesis ? "Atlas (synthesis)" : label}
          {msg.performed && (
            <span className="ml-1.5 rounded-full border border-[var(--line)] px-1.5 py-0.5 text-[0.6rem] text-[var(--muted)]">
              performed off-table
            </span>
          )}
          {msg.pending && (
            <span className="ml-1 animate-pulse opacity-60">
              {msg.working ? "working off-table…" : "thinking…"}
            </span>
          )}
        </div>
        {!msg.pending && (
          <div className="whitespace-pre-wrap break-words">{msg.text}</div>
        )}
      </div>
    </div>
  );
}

/* ---- Project context panel ----------------------------------------------- */
function ProjectContextPanel({
  value,
  onChange,
  source,
  onSourceChange,
}: {
  value: string;
  onChange: (v: string) => void;
  source: "board" | "idea" | "pasted";
  onSourceChange: (s: "board" | "idea" | "pasted") => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="shrink-0 border-b border-[var(--line)]">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-4 py-2 text-[0.72rem] text-[var(--muted)] transition-colors hover:text-[var(--text)]"
      >
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d={open ? "M5 15l7-7 7 7" : "M19 9l-7 7-7-7"} />
        </svg>
        <span className="readout">Project context</span>
        {value.trim() && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />}
      </button>
      {open && (
        <div className="px-4 pb-3">
          <textarea
            value={value}
            onChange={(e) => onChange(e.target.value)}
            rows={4}
            placeholder="Paste project context, architecture notes, or goals - sent to every agent in the round…"
            className="w-full resize-none rounded-lg border border-[var(--line)] bg-black/30 px-3 py-2 text-[0.75rem] text-[var(--text)] placeholder:text-zinc-600 focus:border-[var(--line-strong)] focus:outline-none"
          />
          <div className="mt-2 flex items-center gap-1.5">
            <span className="readout text-[var(--muted)]">topic source</span>
            {(["board", "idea", "pasted"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => onSourceChange(s)}
                className={`rounded-md px-2 py-0.5 text-[10px] font-mono transition-colors ${
                  source === s
                    ? "border border-[var(--accent)] text-[var(--accent)]"
                    : "border border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---- Add-Agent dropdown ----------------------------------------------------- */
function AddAgentMenu({
  agents,
  participants,
  onAdd,
  onClose,
}: {
  agents: Agent[];
  participants: string[];
  onAdd: (id: string) => void;
  onClose: () => void;
}) {
  const available = agents.filter(
    (g) => !participants.includes(g.name.toLowerCase()) && g.name.toLowerCase() !== "atlas",
  );
  if (available.length === 0) return null;

  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div className="absolute bottom-full left-0 right-0 z-40 mb-1 max-h-80 overflow-y-auto glass rounded-xl border border-[var(--line)] p-1.5 shadow-xl">
        {available.map((g) => (
          <button
            key={g.name}
            onClick={() => { onAdd(g.name.toLowerCase()); onClose(); }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors hover:bg-white/[0.05]"
          >
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ background: g.color, boxShadow: `0 0 5px ${g.color}` }}
            />
            <span className="font-display tracking-wide" style={{ color: g.color }}>
              {g.name}
            </span>
            <span className="ml-auto text-[0.68rem] text-[var(--muted)]">{g.role}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/* ---- Save-title popover (replaces window.prompt - t-318) ------------------ */
function SaveTitlePopover({
  value,
  onChange,
  onConfirm,
  onCancel,
}: {
  value: string;
  onChange: (v: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onCancel} />
      <div className="absolute left-1/2 top-full z-40 mt-1.5 w-64 max-w-[calc(100vw-2rem)] -translate-x-1/2 glass rounded-xl border border-[var(--line)] p-2.5 shadow-xl">
        <label className="readout mb-1.5 block text-[var(--muted)]">Name this council</label>
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); onConfirm(); }
            if (e.key === "Escape") { e.preventDefault(); onCancel(); }
          }}
          placeholder="Session title…"
          className="w-full rounded-lg border border-[var(--line)] bg-black/30 px-2.5 py-1.5 text-[0.75rem] text-[var(--text)] placeholder:text-zinc-600 focus:border-[var(--line-strong)] focus:outline-none"
        />
        <div className="mt-2 flex justify-end gap-1.5">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-[var(--line)] px-2.5 py-1 text-[10px] font-mono text-[var(--muted)] transition-colors hover:text-[var(--text)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-md border border-[var(--accent)]/40 bg-[var(--accent-dim)] px-2.5 py-1 text-[10px] font-mono text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/25"
          >
            Save
          </button>
        </div>
      </div>
    </>
  );
}

/* ---- Main component ------------------------------------------------------- */
interface RtContext {
  title: string;
  report: string;
  agents: string[];
  seedMessage: string;
}

export function RoundTableView({
  context,
  prefill,
  onContextConsumed,
  resumeId,
  onResumeConsumed,
}: {
  context?: RtContext;
  prefill?: string;
  onContextConsumed?: () => void;
  resumeId?: string;
  onResumeConsumed?: () => void;
} = {}) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [participants, setParticipants] = usePersistentState<string>(
    RT_PARTICIPANTS_KEY,
    () => context?.agents ?? [],
    { skipStorage: !!context || !!resumeId },
  );
  const [messages, setMessages, clearMessages] = usePersistentState<RtMsg>(
    RT_MESSAGES_KEY,
    () =>
      context
        ? [{
            id: `seed-${Date.now()}`,
            role: "synthesis",
            agent: "atlas",
            text: `Research context loaded: **${context.title}**\n\n${context.report.slice(0, 600)}${context.report.length > 600 ? "\n\n*[full report - scroll to read]*" : ""}`,
            ts: Date.now(),
          }]
        : [],
    { skipStorage: !!context || !!resumeId },
  );
  const [input, setInput] = useState(prefill ?? (context ? `Let's discuss: ${context.title}` : ""));
  const [projectContext, setProjectContext] = useState(context?.report ?? "");
  const [topicSource, setTopicSource] = useState<"board" | "idea" | "pasted">("board");
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [lastSpeakers, setLastSpeakers] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const isFirstRound = useRef(true);
  // Cancels an in-flight round's NDJSON stream on unmount or when a new round starts
  // before the previous one settled (t-335).
  const roundAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => roundAbortRef.current?.abort(), []);

  // ---- Durable conversation capture (t-315 Phase 1) ------------------------
  // sessionStorage above is a DERIVED cache; logs/conversations.jsonl (via
  // /api/conversations) is authoritative. One-way flow: user action -> POST
  // per round -> store; store -> (resume) -> sessionStorage. This component
  // never reconstructs the store from sessionStorage - see the design's
  // "drift trap" note.
  const conversationIdRef = useRef<string>("");
  const roundRef = useRef(0);
  const metaPostedRef = useRef(false);
  const [saveNotice, setSaveNotice] = useState<"idle" | "not-saved">("idle");
  const [savedAs, setSavedAs] = useState<string | null>(null);
  const [showSaveTitle, setShowSaveTitle] = useState(false);
  const [saveTitleDraft, setSaveTitleDraft] = useState("");

  const persistConversationId = (id: string) => {
    conversationIdRef.current = id;
    if (typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(RT_CONVERSATION_ID_KEY, id);
    } catch {
      // storage unavailable - the ref still holds it for this tab session
    }
  };

  // Rehydrate a cached conversationId (tab-scoped) unless we're about to
  // resume a specific saved thread, which always wins over the cache.
  useEffect(() => {
    if (typeof window === "undefined" || resumeId) return;
    try {
      const cached = window.sessionStorage.getItem(RT_CONVERSATION_ID_KEY);
      if (cached) conversationIdRef.current = cached;
    } catch {
      // ignore
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Resume: GET the saved conversation, seed participants+messages from the
  // STORE (never merged with whatever stale cache was sitting in
  // sessionStorage), continue appending under the same conversationId, and
  // flip status back to live. One-shot - consumed like `context`.
  useEffect(() => {
    if (!resumeId) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/conversations?id=${encodeURIComponent(resumeId)}`);
        const data = await res.json();
        if (!alive || !data.ok || !data.thread) return;
        const thread = data.thread as {
          turns: { role: string; text: string; ts: string; speaker?: string; round?: number }[];
          participants?: string[];
        };
        const rebuilt: RtMsg[] = thread.turns.map((t, i) => ({
          id: `resume-${i}-${t.ts}`,
          role: (t.role === "convener" || t.role === "synthesis" ? t.role : "agent") as RtMsg["role"],
          agent: t.speaker ?? (t.role === "synthesis" ? "atlas" : "convener"),
          text: t.text,
          ts: Date.parse(t.ts) || Date.now(),
        }));
        const maxRound = thread.turns.reduce((m, t) => Math.max(m, t.round ?? 0), 0);

        persistConversationId(resumeId);
        metaPostedRef.current = true;
        roundRef.current = maxRound;
        isFirstRound.current = false;
        setParticipants(thread.participants ?? []);
        setMessages(rebuilt);

        // status -> live (best-effort; a resumed thread should read as "in
        // progress" again even if it was previously saved/ended).
        fetch("/api/conversations", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId: resumeId, action: "save", status: "live" }),
        }).catch(() => {});
      } catch {
        // best-effort - resume failing leaves an empty Round Table, not a crash
      } finally {
        onResumeConsumed?.();
      }
    })();
    return () => {
      alive = false;
    };
    // Only ever run once per mount, mirroring the `context` one-shot effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeId]);

  /** Best-effort per-round append to the durable store. Never awaited by the
   * caller and never throws into the chat flow - a save failure surfaces as
   * a small "not saved" indicator, it never blocks or corrupts the UI. */
  const persistRound = (roundMsgs: RtMsg[]) => {
    if (!conversationIdRef.current) persistConversationId(mintConversationId());
    roundRef.current += 1;
    const round = roundRef.current;
    const isFirstPost = !metaPostedRef.current;
    metaPostedRef.current = true;

    const body: Record<string, unknown> = {
      conversationId: conversationIdRef.current,
      type: "council",
      turns: roundMsgs.map((m) => ({ role: m.role, speaker: m.agent, text: m.text, round })),
    };
    if (isFirstPost) {
      body.meta = {
        title: roundMsgs[0]?.text.slice(0, 80) || "Round Table",
        participants,
      };
    }

    fetch("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then((r) => r.json())
      .then((d) => setSaveNotice(d?.ok ? "idle" : "not-saved"))
      .catch(() => setSaveNotice("not-saved"));
  };

  const defaultSaveTitle = () => {
    const firstConvener = messages.find((m) => m.role === "convener");
    return firstConvener?.text.slice(0, 80) || "Round Table session";
  };

  // Opens the in-app title popover (t-318 - replaces the blocking
  // window.prompt() that used to freeze the whole SPA until dismissed).
  const openEndAndSave = () => {
    if (!conversationIdRef.current || sending) return;
    setSaveTitleDraft(defaultSaveTitle());
    setShowSaveTitle(true);
  };

  const endAndSave = async (titleInput: string) => {
    if (!conversationIdRef.current) return;
    const defaultTitle = defaultSaveTitle();
    const title = titleInput.trim() || defaultTitle;
    try {
      const res = await fetch("/api/conversations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: conversationIdRef.current,
          action: "save",
          title,
          status: "saved",
        }),
      });
      const d = await res.json();
      if (d.ok) {
        setSavedAs(d.meta?.title ?? title);
        setSaveNotice("idle");
      } else {
        setSaveNotice("not-saved");
      }
    } catch {
      setSaveNotice("not-saved");
    }
  };

  // A `context` (research report handed off into Round Table) is a ONE-SHOT
  // seed, not persistent state: it's already been read into `participants`/
  // `messages` above via the lazy initializers. If we don't tell the parent
  // to clear it, `context` stays truthy in page.tsx across every future nav
  // away-and-back, and `skipStorage: !!context` re-seeds (and, via the
  // storage-write effect, overwrites) the real conversation on every remount
  // - this was the cause of "Round Table clears when you leave and return"
  // (t-312): the clear only reproduced after using "Open in Meeting Room"
  // once, because after that `context` never went back to undefined.
  useEffect(() => {
    if (context) onContextConsumed?.();
    // Only ever run once per mount - consuming a fresh context should not
    // re-fire just because callback identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load agents roster once
  useEffect(() => {
    fetch("/api/agents")
      .then((r) => r.json())
      .then((d) => setAgents(d.agents ?? []))
      .catch(() => setAgents([]));
  }, []);

  // Auto-scroll on new messages
  useEffect(() => {
    if (atBottomRef.current) {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
    }
  }, [messages]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  // Auto-follow suggestion chip (§3c): bare t-\d+ mentions in the newest
  // message surface a dismissible "project it?" chip. Never auto-switches
  // the projector - only a click does. Dismissed/accepted ids are tracked
  // per-session so the chip doesn't reappear for the same mention.
  const [dismissedSuggestions, setDismissedSuggestions] = useState<Set<string>>(new Set());
  const lastMsg = messages[messages.length - 1];
  const suggestedTaskId =
    lastMsg && !lastMsg.pending
      ? findTaskIdMentions(lastMsg.text).find((id) => !dismissedSuggestions.has(id))
      : undefined;

  const addParticipant = (id: string) => {
    if (!participants.includes(id)) setParticipants((p) => [...p, id]);
  };

  const removeParticipant = (id: string) => {
    setParticipants((p) => p.filter((x) => x !== id));
  };

  const projectSlide = async (payload: {
    type: string;
    ref: string;
    title: string;
    snapshot: unknown;
    projectedBy: string;
  }) => {
    try {
      await fetch("/api/projectors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: "roundtable", ...payload }),
      });
    } catch {}
  };

  const send = async () => {
    const text = input.trim();
    if (!text || sending) return;

    // /project ... is intercepted before it ever becomes a chat message -
    // it never reaches the agents. See docs/projector-design.md §3(a).
    const projectCmd = parseProjectCommand(text);
    if (projectCmd) {
      setInput("");
      setSendError(null);
      const title =
        projectCmd.type === "task" ? projectCmd.ref
        : projectCmd.type === "report" ? `Report: ${projectCmd.ref}`
        : projectCmd.type === "agent" ? `${projectCmd.ref} - profile`
        : projectCmd.type === "image" ? "Image"
        : projectCmd.type === "video" ? "Video"
        : projectCmd.type === "link" ? "Link"
        : projectCmd.type === "pdf" ? "PDF"
        : projectCmd.type === "code" ? "code snippet"
        : projectCmd.ref.split("\n")[0].slice(0, 60) || "Note";
      const snapshot =
        projectCmd.type === "image" || projectCmd.type === "pdf" ? { src: projectCmd.ref }
        : projectCmd.type === "link" || projectCmd.type === "video" ? { url: projectCmd.ref }
        : projectCmd.type === "code" ? { lang: "text", content: projectCmd.ref }
        : projectCmd.type === "markdown" ? projectCmd.ref
        : { id: projectCmd.ref };
      await projectSlide({
        type: projectCmd.type,
        ref: projectCmd.ref,
        title,
        snapshot,
        projectedBy: "owner",
      });
      return;
    }

    // Cancel a still-running previous round's stream before starting a new one.
    roundAbortRef.current?.abort();
    const controller = new AbortController();
    roundAbortRef.current = controller;

    atBottomRef.current = true;
    setInput("");
    setSendError(null);
    setSending(true);

    const convenerMsg: RtMsg = {
      id: `convener-${Date.now()}`,
      role: "convener",
      agent: "convener",
      text,
      ts: Date.now(),
    };
    setMessages((m) => [...m, convenerMsg]);

    // A "round starting…" placeholder, dropped as soon as the `plan` event lands and
    // replaced with one pending bubble per speaker (t-335 - the server streams every
    // turn now instead of returning one JSON blob at the end).
    const roundId = Date.now();
    const roundPlaceholderId = `round-${roundId}`;
    setMessages((m) => [
      ...m,
      { id: roundPlaceholderId, role: "synthesis", agent: "atlas", text: "", ts: Date.now(), pending: true },
    ]);

    const participantIds = participants.filter((id) => id !== "atlas");

    // Bookkeeping for the best-effort durable append at the end - mirrors the shape of
    // the messages actually rendered into the thread (speak turns, perform notices,
    // invite notes), in the order they were RENDERED (completion order), not plan order.
    const roundReplies: RtMsg[] = [];
    const spokeAgents: string[] = [];
    let synthMsg: RtMsg | null = null;
    let sawTerminal = false;

    const dropPlaceholder = () => setMessages((m) => m.filter((x) => x.id !== roundPlaceholderId));

    try {
      const res = await fetch("/api/roundtable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: text,
          participants: participantIds,
          lastSpeakers,
          firstRound: isFirstRound.current,
          topicSource,
          projectContext,
        }),
        signal: controller.signal,
      });
      if (!res.body) throw new Error("round stream had no body");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      const handleEvent = (evt: RoundStreamEvent) => {
        switch (evt.type) {
          case "plan": {
            dropPlaceholder();
            const slots: RtMsg[] = evt.speakers.map((agent, i) => ({
              id: `slot-${roundId}-${i}`,
              role: "agent",
              agent,
              text: "",
              ts: Date.now(),
              pending: true,
            }));
            setMessages((m) => [...m, ...slots]);
            roundReplies.push(...slots);
            break;
          }
          case "turn": {
            spokeAgents.push(evt.agent);
            setMessages((m) =>
              m.map((x) =>
                x.id === `slot-${roundId}-${evt.index}` ? { ...x, text: evt.text, pending: false } : x,
              ),
            );
            const slotIdx = roundReplies.findIndex((r) => r.id === `slot-${roundId}-${evt.index}`);
            if (slotIdx >= 0) roundReplies[slotIdx] = { ...roundReplies[slotIdx], text: evt.text, pending: false };
            break;
          }
          case "perform_start": {
            const bubble: RtMsg = {
              id: `perf-${roundId}-${evt.agent}`,
              role: "agent",
              agent: evt.agent,
              text: "",
              ts: Date.now(),
              pending: true,
              working: true,
            };
            setMessages((m) => [...m, bubble]);
            roundReplies.push(bubble);
            break;
          }
          case "perform_result": {
            spokeAgents.push(evt.agent);
            setMessages((m) =>
              m.map((x) =>
                x.id === `perf-${roundId}-${evt.agent}`
                  ? { ...x, text: evt.text, pending: false, working: false, performed: true }
                  : x,
              ),
            );
            const perfIdx = roundReplies.findIndex((r) => r.id === `perf-${roundId}-${evt.agent}`);
            if (perfIdx >= 0) {
              roundReplies[perfIdx] = {
                ...roundReplies[perfIdx],
                text: evt.text,
                pending: false,
                performed: true,
              };
            }
            break;
          }
          case "perform_dropped": {
            const bubble: RtMsg = {
              id: `perf-dropped-${roundId}-${evt.agent}`,
              role: "agent",
              agent: evt.agent,
              text: evt.text,
              ts: Date.now(),
            };
            setMessages((m) => [...m, bubble]);
            roundReplies.push(bubble);
            break;
          }
          case "invited": {
            // Phase 2: seat speak-mode invited agents for the next round, and drop a
            // small facilitator note so the summons is visible in the thread.
            const invited = evt.agents.filter((g) => g !== "atlas" && !participants.includes(g));
            if (invited.length) {
              setParticipants((p) => [...p, ...invited.filter((g) => !p.includes(g))]);
              const note: RtMsg = {
                id: `invite-note-${roundId}`,
                role: "synthesis",
                agent: "atlas",
                text: `${invited.join(", ")} invited to the table`,
                ts: Date.now(),
              };
              setMessages((m) => [...m, note]);
              roundReplies.push(note);
            }
            break;
          }
          case "synthesis": {
            synthMsg = {
              id: `synthesis-final-${roundId}`,
              role: "synthesis",
              agent: "atlas",
              text: evt.text,
              ts: Date.now(),
            };
            dropPlaceholder();
            setMessages((m) => [...m, synthMsg as RtMsg]);
            break;
          }
          case "done": {
            sawTerminal = true;
            isFirstRound.current = false;
            // Recency for the next round's planner: most-recent speaker first, in the
            // order turns were actually RENDERED (completion order), not plan order.
            // Source is spoken+performed agents only (turn + perform_result, excluding
            // perform_dropped) in completion order - intentional, not a regression.
            setLastSpeakers([...spokeAgents].reverse());
            break;
          }
          case "error": {
            sawTerminal = true;
            synthMsg = {
              id: `synthesis-final-${roundId}`,
              role: "synthesis",
              agent: "atlas",
              text: `(Round failed: ${evt.error})`,
              ts: Date.now(),
            };
            dropPlaceholder();
            setMessages((m) => [...m, synthMsg as RtMsg]);
            break;
          }
          case "heartbeat":
            break;
        }
      };

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          try {
            handleEvent(JSON.parse(line) as RoundStreamEvent);
          } catch (err) {
            // Malformed line skipped defensively - never tears down the stream over one
            // bad event.
            console.warn("[roundtable] skipped malformed stream line:", line, err);
          }
        }
      }
      if (buf.trim()) {
        try {
          handleEvent(JSON.parse(buf) as RoundStreamEvent);
        } catch (err) {
          console.warn("[roundtable] skipped malformed stream line:", buf, err);
        }
      }

      // The reader EOF'd without a terminal event (done/error) - finalize anyway so
      // the UI never hangs in "sending".
      if (!sawTerminal) {
        dropPlaceholder();
        synthMsg = {
          id: `synthesis-final-${roundId}`,
          role: "synthesis",
          agent: "atlas",
          text: "(Round ended unexpectedly)",
          ts: Date.now(),
        };
        setMessages((m) => [...m, synthMsg as RtMsg]);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        // A clean cancel (unmount or a newer round superseding this one) - no error
        // bubble, the newer round (or nothing, on unmount) owns the thread now. If a
        // newer round already replaced this one's controller, this superseded send
        // must never touch shared UI state (t-335 fast-follow item 1).
        if (roundAbortRef.current !== controller) return;
        setSending(false);
        return;
      }
      dropPlaceholder();
      synthMsg = {
        id: `synthesis-final-${roundId}`,
        role: "synthesis",
        agent: "atlas",
        text: `(Round failed: ${err instanceof Error ? err.message : String(err)})`,
        ts: Date.now(),
      };
      setMessages((m) => [...m, synthMsg as RtMsg]);
    }

    // A superseded send (a newer round already replaced this controller) never
    // mutates shared UI state - it is not this round's job to finalize (t-335
    // fast-follow item 1).
    if (roundAbortRef.current !== controller) return;

    // Best-effort durable append, same safety net as before.
    persistRound([convenerMsg, ...roundReplies, ...(synthMsg ? [synthMsg] : [])]);

    setSending(false);
  };

  // Roster display: Atlas always first (synthesis only, not selectable)
  const rosterAgents = [
    ATLAS_ENTRY,
    ...agents.filter(
      (g) =>
        participants.includes(g.name.toLowerCase()) &&
        g.name.toLowerCase() !== "atlas",
    ),
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden lg:flex-row">
      {/* ---- MOBILE: top chip row ----------------------------------------- */}
      <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--line)] px-3 py-2 lg:hidden">
        {rosterAgents.map((g) => (
          <RosterChip
            key={g.name}
            id={g.name.toLowerCase()}
            agents={agents}
            onRemove={removeParticipant}
          />
        ))}
        <div className="relative ml-1 shrink-0">
          <button
            onClick={() => setShowAddMenu((v) => !v)}
            className="flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-black/30 px-2.5 py-1 text-[0.7rem] text-[var(--muted)] transition-colors hover:text-[var(--text)]"
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
            Add
          </button>
          {showAddMenu && (
            <AddAgentMenu
              agents={agents}
              participants={participants}
              onAdd={addParticipant}
              onClose={() => setShowAddMenu(false)}
            />
          )}
        </div>
      </div>

      {/* ---- DESKTOP: left roster rail ------------------------------------- */}
      <aside className="hidden w-52 shrink-0 flex-col border-r border-[var(--line)] lg:flex">
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--line)] px-4 py-3">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--muted)]">
            <circle cx="12" cy="12" r="9" />
            <circle cx="12" cy="4" r="1.5" fill="currentColor" />
            <circle cx="20" cy="12" r="1.5" fill="currentColor" />
            <circle cx="12" cy="20" r="1.5" fill="currentColor" />
            <circle cx="4" cy="12" r="1.5" fill="currentColor" />
          </svg>
          <span className="readout">present</span>
          <span className="readout ml-auto text-[var(--accent)]">{rosterAgents.length}</span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto py-2">
          {rosterAgents.map((g) => (
            <RosterRow
              key={g.name}
              id={g.name.toLowerCase()}
              agents={agents}
              onRemove={removeParticipant}
            />
          ))}
        </div>

        <div className="relative shrink-0 border-t border-[var(--line)] p-2">
          <button
            onClick={() => setShowAddMenu((v) => !v)}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[0.75rem] text-[var(--muted)] transition-colors hover:bg-white/[0.03] hover:text-[var(--text)]"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
            <span className="font-display tracking-wide">Add to roster</span>
          </button>
          {showAddMenu && (
            <AddAgentMenu
              agents={agents}
              participants={participants}
              onAdd={addParticipant}
              onClose={() => setShowAddMenu(false)}
            />
          )}
        </div>
      </aside>

      {/* ---- CENTER: thread + composer ------------------------------------- */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ProjectContextPanel
          value={projectContext}
          onChange={setProjectContext}
          source={topicSource}
          onSourceChange={setTopicSource}
        />

        <div className="flex min-h-0 flex-1 flex-col p-3 pb-20 lg:p-4 lg:pb-20">
          <div className="glass flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl">
            {/* header */}
            <div className="flex shrink-0 items-center gap-2 border-b border-[var(--line)] px-4 py-2.5">
              <span className={`h-1.5 w-1.5 rounded-full bg-[var(--accent)] ${sending ? "ping" : ""}`} />
              <span className="font-display tracking-wide text-sm text-[var(--text)]">Round Table</span>
              <span className="ml-1 grid h-4 w-4 place-items-center rounded-full bg-[var(--accent-dim)] text-[0.6rem] font-display text-[var(--accent)] shadow-[inset_0_0_0_1px_var(--line-strong)]">
                {rosterAgents.length}
              </span>
              {sending && (
                <span className="ml-auto readout animate-pulse text-[var(--muted)]">round in progress…</span>
              )}
              {saveNotice === "not-saved" && (
                <span
                  className={`shrink-0 rounded border border-amber-500/40 px-1.5 py-0.5 text-[9px] font-mono text-amber-500/80 ${sending ? "" : "ml-auto"}`}
                  title="Last round failed to save to the durable conversations store - the chat itself is unaffected"
                >
                  not saved
                </span>
              )}
              {savedAs && (
                <span className="shrink-0 text-[9px] font-mono text-[var(--muted)]" title={`Saved as "${savedAs}"`}>
                  saved · {savedAs.slice(0, 24)}
                </span>
              )}
              {messages.length > 0 && (
                <div className={`relative shrink-0 ${sending || saveNotice === "not-saved" || savedAs ? "" : "ml-auto"}`}>
                  <button
                    onClick={openEndAndSave}
                    disabled={sending || !conversationIdRef.current}
                    className="rounded border border-[var(--line)] px-2 py-0.5 text-[9px] font-mono text-[var(--muted)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--accent)] disabled:opacity-40"
                    title="Name and save this council"
                  >
                    END &amp; SAVE
                  </button>
                  {showSaveTitle && (
                    <SaveTitlePopover
                      value={saveTitleDraft}
                      onChange={setSaveTitleDraft}
                      onConfirm={() => {
                        setShowSaveTitle(false);
                        endAndSave(saveTitleDraft);
                      }}
                      onCancel={() => setShowSaveTitle(false)}
                    />
                  )}
                </div>
              )}
              {messages.length > 0 && (
                <button
                  onClick={() => {
                    if (!confirm("Clear this Round Table conversation?")) return;
                    clearMessages();
                    conversationIdRef.current = "";
                    roundRef.current = 0;
                    metaPostedRef.current = false;
                    isFirstRound.current = true;
                    setSaveNotice("idle");
                    setSavedAs(null);
                    if (typeof window !== "undefined") {
                      try { window.sessionStorage.removeItem(RT_CONVERSATION_ID_KEY); } catch {}
                    }
                  }}
                  className="shrink-0 rounded border border-[var(--line)] px-2 py-0.5 text-[9px] font-mono text-[var(--muted)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--accent)]"
                  title="Clear conversation"
                >
                  CLEAR
                </button>
              )}
            </div>

            {/* thread */}
            <div
              ref={scrollRef}
              onScroll={onScroll}
              className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4"
            >
              {messages.length === 0 ? (
                <div className="grid h-full place-items-center text-center">
                  <div className="max-w-xs">
                    <p className="text-sm text-[var(--muted)]">
                      The table is set. Add agents to the roster, then send a topic to open the session.
                    </p>
                    <p className="mt-1 text-[0.68rem] text-zinc-600">
                      Each agent responds in character. Atlas synthesizes at the end.
                    </p>
                  </div>
                </div>
              ) : (
                messages.map((m) => <Bubble key={m.id} msg={m} agents={agents} />)
              )}
            </div>

            {/* auto-follow suggestion chip - never auto-switches, one click to accept */}
            {suggestedTaskId && (
              <div className="flex shrink-0 items-center gap-2 border-t border-[var(--line)] px-3 py-2">
                <span className="text-[11px]" style={{ color: "var(--muted)" }}>
                  {suggestedTaskId} mentioned - project it?
                </span>
                <button
                  onClick={() => {
                    projectSlide({ type: "task", ref: suggestedTaskId, title: suggestedTaskId, snapshot: { id: suggestedTaskId }, projectedBy: "owner" });
                    setDismissedSuggestions((s) => new Set(s).add(suggestedTaskId));
                  }}
                  className="rounded-md px-2 py-1 text-[10px] font-mono transition-colors"
                  style={{ border: "1px solid var(--accent)", color: "var(--accent)" }}
                >
                  project
                </button>
                <button
                  onClick={() => setDismissedSuggestions((s) => new Set(s).add(suggestedTaskId))}
                  className="ml-auto text-[var(--muted)] hover:text-[var(--text)] text-sm leading-none"
                  title="Dismiss"
                >
                  ×
                </button>
              </div>
            )}

            {/* composer */}
            <form
              onSubmit={(e) => { e.preventDefault(); send(); }}
              className="flex shrink-0 items-end gap-2 border-t border-[var(--line)] p-2.5"
            >
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
                }}
                rows={1}
                placeholder="Pose a topic - all agents respond, Atlas synthesizes"
                disabled={sending}
                className="max-h-32 min-h-[2.4rem] flex-1 resize-none rounded-lg border border-[var(--line)] bg-black/30 px-3 py-2 text-sm text-[var(--text)] placeholder:text-zinc-600 focus:border-[var(--line-strong)] focus:outline-none disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={!input.trim() || sending}
                className="grid h-[2.4rem] w-[2.4rem] shrink-0 place-items-center rounded-lg bg-[var(--accent-dim)] text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/25 disabled:opacity-40"
                title="Start round"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
              </button>
            </form>
            {sendError && (
              <div className="px-4 pb-2 text-[0.7rem] text-amber-500/80">
                {sendError}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
