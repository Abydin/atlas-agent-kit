"use client";
import { useEffect, useRef, useState } from "react";
import type { ViewId } from "@/components/NavRail";
import { matchCommand, matchAgent } from "@/lib/commands";
import { unlockAudio, playBlob, stopAudio } from "@/lib/audioPlayer";
import type { ChatMsg } from "@/lib/bridge";

/* eslint-disable @typescript-eslint/no-explicit-any */

// t-321 bug 2 (typing lag): CommandSpine polls every 1200ms and holds ~20
// useState hooks - including `input` (the controlled <input>) and `messages`
// (up to 40 rendered bubbles + the approval-prompt block) - all in ONE 715-
// line component. Every poll tick calls setMessages with a BRAND-NEW array
// (`d.messages ?? []` off a fresh fetch response is never === the previous
// array, even when the content is byte-identical), and every keystroke calls
// setInput. Because both live in the same component, EITHER one re-runs the
// whole render function and re-diffs the entire panel - up to 40 message
// bubbles, the mode/permission selectors, and the approval-prompt buttons -
// on every single keystroke, which is what "sticky" typing feels like.
// Measured: the poll interval alone forces a full re-render every 1.2s
// regardless of whether anything changed (see the dedupe added in the poll
// effect below); layered under a live keystroke, that's a heavy VDOM diff on
// the critical typing path.
//
// FIRST FIX ATTEMPT (reverted, Athena review): wrapping this panel in
// React.memo did NOT work - ~10 of its props were recreated every parent
// render (`recent` is `messages.slice(-40)`, a new array every render;
// `msgTime` and 8 handlers are plain arrows defined in the render body with
// no useCallback/useMemo anywhere in the file). A keystroke still re-ran the
// whole parent, every one of those props got a new reference, memo's shallow
// compare failed every time, and ChatPanel re-rendered anyway - the
// optimization was fully defeated. Stabilizing all ~10 props would work but
// is expensive and fragile (any new/edited prop silently breaks the memo
// again).
//
// ACTUAL FIX: invert it - isolate the controlled <input> and its own text
// state into the ChatBar leaf below (own useState, calls up via onSubmit
// only). A keystroke now sets state ONLY inside that tiny leaf; it never
// touches CommandSpine's state at all, so the parent (and this panel) simply
// don't re-render while typing - no memo, no prop-stability bookkeeping
// needed. ChatPanel is left as a plain (non-memoized) component: with the
// parent no longer re-rendering per keystroke, memo here would compare props
// that are already unchanged in the only case that matters (typing) and
// would still fail to help on the (rarer, now-deduped) poll-driven renders
// where content genuinely changed - i.e. it wasn't doing real work, so it's
// been removed rather than kept as decoration.
interface ChatPanelProps {
  alive: boolean;
  activeAgent?: string | null;
  mode: "live" | "archive";
  setMode: (m: "live" | "archive") => void;
  permMode: string | null;
  permModes: string[];
  permSwitching: string | null;
  changePermMode: (m: string) => void;
  relaxedMode: (m: string | null) => boolean;
  contextPct: number | null;
  speaking: boolean;
  stopSpeaking: () => void;
  setOpen: (o: boolean) => void;
  modeConfirm: string | null;
  confirmModeSwitch: () => void;
  cancelModeSwitch: () => void;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onScrollPanel: () => void;
  recent: ChatMsg[];
  archive: { ts: string; role: string; text: string }[];
  msgTime: (m: { role: string; text: string; ts?: string }) => string;
  busy: boolean;
  approvalPrompt: { raw: string; options: string[] } | null;
  answering: boolean;
  answerApproval: (choice: string) => void;
  showScrollBtn: boolean;
  scrollToBottom: () => void;
}

function ChatPanel({
  alive,
  activeAgent,
  mode,
  setMode,
  permMode,
  permModes,
  permSwitching,
  changePermMode,
  relaxedMode,
  contextPct,
  speaking,
  stopSpeaking,
  setOpen,
  modeConfirm,
  confirmModeSwitch,
  cancelModeSwitch,
  scrollRef,
  onScrollPanel,
  recent,
  archive,
  msgTime,
  busy,
  approvalPrompt,
  answering,
  answerApproval,
  showScrollBtn,
  scrollToBottom,
}: ChatPanelProps) {
  return (
    <div className="glass mb-2 flex max-h-[60vh] flex-col overflow-hidden rounded-2xl !bg-[#0a0f16]">
      <div className="flex items-center gap-2 border-b border-[var(--line)] px-3 py-2">
        <span className={`h-1.5 w-1.5 rounded-full ${alive ? "bg-[var(--accent)] ping" : "bg-zinc-600"}`} />
        <span className="font-display text-[0.65rem] capitalize tracking-wide text-[var(--text)]">
          {activeAgent ? activeAgent : "Atlas"}
        </span>
        {/* Live = current session thread · Transcripts = full archive (Atlas-only) */}
        {!activeAgent && (
          <div className="flex items-center gap-0.5 rounded-full border border-[var(--line)] bg-black/20 p-0.5 text-[0.6rem]">
            {(["live", "archive"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={`rounded-full px-2.5 py-0.5 font-display tracking-wide transition-colors ${mode === m ? "bg-[var(--accent-dim)] text-[var(--accent)]" : "text-[var(--muted)]"}`}
              >
                {m === "live" ? "Live" : "Transcripts"}
              </button>
            ))}
          </div>
        )}
        {/* t-267: permission-mode selector - Atlas only. The active mode is always
            visible; bypassPermissions / auto get a warning tint (gate is relaxed). */}
        {!activeAgent && permMode && (
          <select
            value={permSwitching ?? permMode}
            disabled={!!permSwitching}
            onChange={(e) => changePermMode(e.target.value)}
            title="Atlas permission mode (changing it restarts the Atlas session)"
            aria-label="Atlas permission mode"
            className={`rounded-full border bg-black/20 px-2 py-0.5 font-display text-[0.6rem] tracking-wide focus:outline-none disabled:opacity-60 ${
              relaxedMode(permSwitching ?? permMode)
                ? "border-amber-500/60 text-amber-400"
                : "border-[var(--line)] text-[var(--muted)]"
            }`}
          >
            {(permModes.length ? permModes : [permMode]).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        )}
        {/* t-289: context-window usage from the TUI status line - hidden entirely
            when the session hasn't printed it yet (fresh/cleared, contextPct null). */}
        {contextPct != null && (
          <span
            className="readout !text-[0.5rem] text-[var(--muted)]"
            title="Context window used"
          >
            ctx {contextPct}%
          </span>
        )}
        {speaking && <span className="readout !text-[0.5rem] text-amber-400/80">speaking</span>}
        <button onClick={() => { stopSpeaking(); setOpen(false); }} className="ml-auto text-zinc-500 hover:text-zinc-200" aria-label="Close">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6 18 18M18 6 6 18" /></svg>
        </button>
      </div>
      {/* t-278: busy-guard confirm - the mode POST came back 409 (Atlas is
          mid-task); nothing was persisted or restarted yet. Selector already
          shows the CURRENT mode (permMode), not modeConfirm, so cancel needs
          no extra revert. */}
      {modeConfirm && (
        <div className="border-t border-amber-500/30 bg-amber-500/10 px-3 py-2">
          <div className="mb-1.5 text-[0.68rem] leading-snug text-amber-200">
            <span className="readout mr-1 !text-[0.5rem] text-amber-400">confirm</span>
            Atlas is mid-task - switch to {modeConfirm} anyway? This interrupts the current turn.
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={confirmModeSwitch}
              className="rounded-full bg-red-500/15 px-3 py-1 text-[0.68rem] text-red-300 transition-colors hover:bg-red-500/25"
            >
              Switch anyway
            </button>
            <button
              type="button"
              onClick={cancelModeSwitch}
              className="rounded-full bg-black/20 px-3 py-1 text-[0.68rem] text-[var(--muted)] transition-colors hover:text-[var(--text)]"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      <div ref={scrollRef} onScroll={onScrollPanel} className="relative min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
        {(mode === "live" ? recent : archive).length === 0 && (
          <div className="grid h-24 place-items-center text-[0.72rem] text-zinc-600">
            {mode === "live" ? "no live thread yet" : "no transcripts yet"}
          </div>
        )}
        {(mode === "live" ? recent : archive).map((m, i) => (
          <div key={i} className={`flex ${m.role === "you" ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[85%] rounded-2xl px-3 py-1.5 text-sm leading-relaxed ${m.role === "you" ? "bg-[var(--accent-dim)] text-[var(--text)]" : "border border-[var(--line)] bg-black/20 text-zinc-200"}`}>
              {m.role === "atlas" && (
                <div className="readout mb-0.5 !text-[0.5rem] capitalize text-[var(--accent)]/80">{activeAgent || "Atlas"}</div>
              )}
              <div className="whitespace-pre-wrap break-words">{m.text}</div>
              {msgTime(m) && (
                <div className="mt-0.5 text-[0.55rem] text-zinc-600">{msgTime(m)}</div>
              )}
            </div>
          </div>
        ))}
        {/* t-267: kill + cold-respawn in flight after a mode change */}
        {mode === "live" && permSwitching && !activeAgent && (
          <div className="flex justify-center">
            <div className="rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-[0.65rem] text-amber-300">
              restarting Atlas in {permSwitching} mode…
            </div>
          </div>
        )}
        {mode === "live" && busy && (
          <div className="flex justify-start">
            <div className="flex items-center gap-2 rounded-2xl border border-[var(--line)] bg-black/20 px-3 py-2">
              <div className="readout !text-[0.5rem] capitalize text-[var(--accent)]/80">{activeAgent || "Atlas"}</div>
              <span className="flex gap-1" aria-label="responding">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)] [animation-delay:0ms]" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)] [animation-delay:150ms]" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)] [animation-delay:300ms]" />
              </span>
              <span className="text-[0.6rem] text-[var(--muted)]">responding…</span>
            </div>
          </div>
        )}
      </div>
      {/* t-265: inline Approve/Deny for a live native permission prompt - typing
          "1. Yes" into the chat would go out as a message, not a menu keypress. */}
      {mode === "live" && approvalPrompt && (
        <div className="border-t border-amber-500/30 bg-amber-500/10 px-3 py-2">
          <div className="mb-1.5 text-[0.68rem] leading-snug text-amber-200">
            <span className="readout mr-1 !text-[0.5rem] text-amber-400">approval needed</span>
            {approvalPrompt.raw}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={answering}
              onClick={() => answerApproval("1")}
              className="rounded-full bg-emerald-500/20 px-3 py-1 text-[0.68rem] font-medium text-emerald-300 transition-colors hover:bg-emerald-500/30 disabled:opacity-50"
            >
              Approve
            </button>
            {(() => {
              const dontAsk = approvalPrompt.options.find((o) => /don'?t ask/i.test(o));
              const digit = dontAsk?.match(/^(\d+)\./)?.[1];
              return dontAsk && digit ? (
                <button
                  type="button"
                  disabled={answering}
                  onClick={() => answerApproval(digit)}
                  className="rounded-full bg-emerald-500/10 px-3 py-1 text-[0.68rem] text-emerald-300/80 transition-colors hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  Approve, don&apos;t ask again
                </button>
              ) : null;
            })()}
            {(() => {
              const opts = approvalPrompt.options;
              const no = opts.find((o) => /^\d+\.\s*No/i.test(o)) ?? opts[opts.length - 1];
              const digit = no?.match(/^(\d+)\./)?.[1] ?? String(opts.length);
              return (
                <button
                  type="button"
                  disabled={answering}
                  onClick={() => answerApproval(digit)}
                  className="rounded-full bg-red-500/15 px-3 py-1 text-[0.68rem] text-red-300 transition-colors hover:bg-red-500/25 disabled:opacity-50"
                >
                  Deny
                </button>
              );
            })()}
          </div>
        </div>
      )}
      {/* scroll-to-bottom button - only when reading history */}
      {showScrollBtn && (
        <div className="flex justify-center pb-1">
          <button
            onClick={scrollToBottom}
            className="flex items-center gap-1.5 rounded-full border border-[var(--line-strong)] bg-black/60 px-3 py-1 text-[0.68rem] text-[var(--muted)] backdrop-blur transition-colors hover:text-[var(--text)]"
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M12 5v14M5 12l7 7 7-7"/></svg>
            latest
          </button>
        </div>
      )}
    </div>
  );
}

// t-321 bug 2: the controlled <input> lives in its OWN leaf with its own local
// `text` state - a keystroke calls setText here only, never CommandSpine's
// setState, so the parent (and the 40-message ChatPanel above) never
// re-render while typing. `onSubmit` is the parent's `submit()` (nav-command
// matching + send-to-session); this leaf clears its own text right after
// calling it. `unlockAudio` is a plain module-level import, not stateful, so
// it's called directly here rather than threaded down as a prop.
//
// Minor, deliberate behavior note vs the old single-component version: the
// old `submit()` called `setInput("")` unconditionally, including for a
// VOICE-triggered send (mic result), which used to also wipe out any
// unrelated text you'd already typed by hand into the box. Now that typing
// and voice-submit are decoupled, a voice send no longer clobbers an
// in-progress typed draft - an improvement, not a regression, but noting it
// since it's an observable difference from before.
function ChatBar({
  listening,
  toggleMic,
  localStt,
  open,
  setOpen,
  approvalPrompt,
  hasMessages,
  activeAgent,
  interim,
  onSubmit,
}: {
  listening: boolean;
  toggleMic: () => void;
  localStt: boolean;
  open: boolean;
  setOpen: (updater: (o: boolean) => boolean) => void;
  approvalPrompt: { raw: string; options: string[] } | null;
  hasMessages: boolean;
  activeAgent?: string | null;
  /** live speech-recognition interim transcript - overrides the typed draft
   *  in the box while listening, same as the pre-extraction behavior. */
  interim: string;
  onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const t = text;
        setText("");
        onSubmit(t);
      }}
      className="glass flex items-center gap-2 rounded-full border-[var(--line-strong)] px-2 py-1.5 shadow-[0_0_0_1px_rgba(45,212,232,0.06),0_8px_32px_rgba(0,0,0,0.7)] !bg-[#0a0f16]"
    >
      <button
        type="button"
        onClick={toggleMic}
        className={`grid h-9 w-9 shrink-0 place-items-center rounded-full transition-colors ${listening ? "bg-[var(--accent)]/20 text-[var(--accent)]" : "text-[var(--muted)] hover:text-[var(--text)]"}`}
        aria-label="Voice"
        title={localStt ? "Speak (local Whisper)" : "Speak"}
      >
        {listening ? (
          <span className="flex items-end gap-[2px]">
            {[0, 1, 2].map((i) => (
              <span key={i} className="w-[2.5px] rounded-full bg-[var(--accent)]" style={{ height: 6 + i * 3, animation: "hum 0.6s ease-in-out infinite", animationDelay: `${i * 0.12}s` }} />
            ))}
          </span>
        ) : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
        )}
      </button>
      {/* conversation toggle - pull up the live thread with Atlas anytime */}
      <button
        type="button"
        onClick={() => { unlockAudio(); setOpen((o) => !o); }}
        className={`relative grid h-9 w-9 shrink-0 place-items-center rounded-full transition-colors ${open ? "text-[var(--accent)]" : "text-[var(--muted)] hover:text-[var(--text)]"}`}
        title="Conversation"
        aria-label="Conversation"
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 11.5a8 8 0 0 1-11.5 7.2L4 20l1.3-4.5A8 8 0 1 1 21 11.5Z" />
        </svg>
        {/* amber = a live approval prompt is waiting behind the closed panel */}
        {!open && approvalPrompt ? (
          <span className="absolute right-2 top-2 h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
        ) : (
          !open && hasMessages && (
            <span className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
          )
        )}
      </button>
      <input
        value={interim || text}
        onChange={(e) => setText(e.target.value)}
        placeholder={
          listening
            ? "listening…"
            : activeAgent
              ? `Talking to ${activeAgent[0].toUpperCase()}${activeAgent.slice(1)} directly…`
              : "Ask Atlas, or say a room - “show me the fleet”"
        }
        className="min-w-0 flex-1 bg-transparent px-1 text-sm text-[var(--text)] placeholder:text-zinc-600 focus:outline-none"
      />
      <button
        type="submit"
        disabled={!text.trim()}
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--accent-dim)] text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/25 disabled:opacity-40"
        aria-label="Send"
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
      </button>
    </form>
  );
}

// The universal command spine - present on every room. Type or speak: a short nav
// phrase navigates; anything else goes to the live Atlas session. Replies from a
// voice input come back spoken. Chat is a slide-up panel, never a page.
export function CommandSpine({
  onNavigate,
  onShowAgent,
  activeAgent,
}: {
  onNavigate: (v: ViewId) => void;
  onShowAgent: (name: string) => void;
  /** When a Agent Profile drawer is open, route the spine straight to that agent's own
   *  session instead of relaying through Atlas - talk to the agent directly. */
  activeAgent?: string | null;
}) {
  // t-321 bug 2: the controlled <input>'s own text state now lives in the
  // ChatBar leaf below (own useState) - NOT here - so a keystroke never
  // triggers a CommandSpine re-render at all.
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [alive, setAlive] = useState(true);
  const [busy, setBusy] = useState(false); // session actively working (from poll d.busy) -> "responding…" indicator
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [interim, setInterim] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [localStt, setLocalStt] = useState(false);
  const [mode, setMode] = useState<"live" | "archive">("live");
  const [archive, setArchive] = useState<{ ts: string; role: string; text: string }[]>([]);
  // t-267: Atlas session --permission-mode. permMode is the CURRENT persisted mode
  // (server-read, never assumed); permSwitching holds the target mode while the
  // kill + cold-respawn round-trip is in flight.
  const [permMode, setPermMode] = useState<string | null>(null);
  const [permModes, setPermModes] = useState<string[]>([]);
  const [permSwitching, setPermSwitching] = useState<string | null>(null);
  // t-278: the busy-guard 409 (Atlas mid-task) - holds the TARGET mode the user
  // must explicitly confirm before it's re-POSTed with force:true. Left null,
  // the selector always shows permMode, so a cancelled/declined switch reverts
  // on its own without extra state to unwind.
  const [modeConfirm, setModeConfirm] = useState<string | null>(null);
  // t-265: a live native permission prompt detected in the active session's pane.
  const [approvalPrompt, setApprovalPrompt] = useState<{ raw: string; options: string[] } | null>(null);
  // t-289: context-window usage parsed from the TUI status line ("Context: N% used").
  // null until the session has printed the segment (fresh/cleared sessions show none).
  const [contextPct, setContextPct] = useState<number | null>(null);
  const [answering, setAnswering] = useState(false);
  const relaxedMode = (m: string | null) => m === "bypassPermissions" || m === "auto";

  useEffect(() => {
    if (open && mode === "archive") {
      fetch("/api/conversations").then((r) => r.json()).then((d) => setArchive(d.turns ?? [])).catch(() => {});
    }
  }, [open, mode]);

  const recRef = useRef<any>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const queueRef = useRef<string[]>([]);
  const spokenRef = useRef("");
  const awaitingRef = useRef(false);
  const youAtSendRef = useRef(0);
  const voiceReplyRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const [showScrollBtn, setShowScrollBtn] = useState(false);

  useEffect(() => {
    fetch("/api/voice/stt").then((r) => r.json()).then((d) => setLocalStt(!!d.available)).catch(() => {});
  }, []);

  // t-267: surface the CURRENT permission mode (refetch when the panel opens so a
  // mode changed elsewhere, e.g. the web terminal Mac, never shows stale here).
  useEffect(() => {
    fetch("/api/atlas/permission-mode")
      .then((r) => r.json())
      .then((d) => {
        if (d.mode) setPermMode(d.mode);
        if (Array.isArray(d.modes)) setPermModes(d.modes);
      })
      .catch(() => {});
  }, [open]);

  // t-278: force:true is only ever sent from confirmModeSwitch below, on an
  // explicit user click - never inferred or defaulted.
  const changePermMode = async (m: string, force = false) => {
    if (!m || m === permMode || permSwitching) return;
    setPermSwitching(m);
    try {
      const r = await fetch("/api/atlas/permission-mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(force ? { mode: m, force: true } : { mode: m }),
      });
      if (r.status === 409) {
        // Busy/pending-prompt guard - nothing was persisted or restarted. Hold the
        // target mode for an explicit confirm instead of applying it.
        setModeConfirm(m);
        setPermSwitching(null);
        return;
      }
      const d = await r.json().catch(() => ({}) as { ok?: boolean; mode?: string; error?: string; warning?: string });
      if (r.ok && d.ok) {
        setPermMode(d.mode ?? m);
        flash(d.warning ? "mode saved, Atlas restarts on next use" : `Atlas restarted in ${d.mode ?? m} mode`);
      } else {
        flash(`mode change failed: ${d.error ?? r.status}`);
      }
    } catch {
      flash("mode change failed: network error");
    }
    setPermSwitching(null);
  };

  const confirmModeSwitch = () => {
    const m = modeConfirm;
    setModeConfirm(null);
    if (m) changePermMode(m, true);
  };

  const cancelModeSwitch = () => setModeConfirm(null);

  // t-265: answer a live native permission prompt with its menu digit (1/2/3...).
  const answerApproval = async (choice: string) => {
    if (answering) return;
    setAnswering(true);
    try {
      const r = await fetch(`/api/agents/${encodeURIComponent(activeAgent ?? "atlas")}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choice }),
      });
      const d = await r.json().catch(() => ({}) as { ok?: boolean });
      if (r.ok && d.ok) setApprovalPrompt(null); // next poll re-detects if it is somehow still live
      else flash("could not answer the prompt");
    } catch {
      flash("could not answer the prompt");
    }
    setAnswering(false);
  };

  // Web Speech (fallback STT)
  useEffect(() => {
    const SR = (window as any).webkitSpeechRecognition || (window as any).SpeechRecognition;
    if (!SR) return;
    const rec = new SR();
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = "en-US";
    rec.onresult = (e: any) => {
      let intr = "";
      let fin = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) fin += t;
        else intr += t;
      }
      setInterim(intr);
      if (fin.trim()) {
        setInterim("");
        submit(fin.trim(), true);
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    return () => {
      try {
        rec.abort();
      } catch {
        /* ignore */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // poll the active session for replies - Atlas's by default, or the open agent's own.
  useEffect(() => {
    let stop = false;
    awaitingRef.current = false; // switching sessions: don't speak a stale pending reply
    setMessages([]); // don't show the previous session's thread while the new one loads
    if (activeAgent) setMode("live"); // an agent has no archive view - always show its live thread
    const qs = activeAgent ? `?agent=${encodeURIComponent(activeAgent)}` : "";
    const tick = async () => {
      try {
        const d = await (await fetch(`/api/chat/transcript${qs}`)).json();
        if (stop) return;
        setAlive(d.alive);
        setBusy(!!d.busy);
        // parseTranscript reads only the visible tmux pane, so mid-generation
        // redraws (input box expands, spinner shows) and a fresh pane right after
        // a mode-change respawn transiently have no complete ❯/⏺ turn → []. Don't
        // blank a populated thread on that transient empty parse (the "chat clears
        // when I send" bug). Real session switches clear via the effect reset above.
        // t-290: a genuine /clear ALSO parses empty, so the guard above used to hold
        // the stale thread forever. The server now discriminates (isClearedPane) and
        // flags it explicitly - honor that flag and blank the thread even though
        // prev.length > 0.
        setMessages((prev) => {
          const next: typeof prev = d.messages ?? [];
          if (next.length > 0) {
            // t-321 bug 2: `next` is a BRAND-NEW array from this poll's fetch response
            // every 1200ms, even when the transcript hasn't changed - returning it
            // unconditionally forced a full re-render every tick regardless of content.
            // Bail out to the SAME array reference (`prev`) when content is unchanged,
            // so setState is a no-op and this component doesn't re-render on an idle
            // poll (only when the transcript actually moves, or `open`/`input` etc.
            // change for other reasons).
            if (
              prev.length === next.length &&
              prev.every((m, i) => m.role === next[i].role && m.text === next[i].text)
            ) {
              return prev;
            }
            return next;
          }
          if (d.cleared) return next; // genuine /clear - show the empty thread
          return prev.length > 0 ? prev : next; // transient empty parse - hold prev
        });
        // t-265: buttons render only while the prompt is actually live in the pane -
        // the server re-detects on every poll, so an answered/vanished prompt clears here.
        setApprovalPrompt(d.approvalPrompt ?? null);
        setContextPct(typeof d.contextPct === "number" ? d.contextPct : null);
        if (awaitingRef.current) {
          const msgs = d.messages ?? [];
          const youNow = msgs.filter((m: any) => m.role === "you").length;
          const last = msgs[msgs.length - 1];
          if (youNow > youAtSendRef.current && !d.busy && last?.role === "atlas" && last.text !== spokenRef.current) {
            awaitingRef.current = false;
            if (voiceReplyRef.current) speak(last.text);
            else spokenRef.current = last.text;
          }
        }
      } catch {
        /* transient */
      }
    };
    tick();
    const id = setInterval(tick, 1200);
    return () => {
      stop = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAgent]);

  // Only auto-scroll when already at the bottom - don't hijack manual scroll
  useEffect(() => {
    if (open && atBottomRef.current) {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
    }
  }, [messages, open]);

  const onScrollPanel = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottomRef.current = atBottom;
    setShowScrollBtn(!atBottom);
  };

  const scrollToBottom = () => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    atBottomRef.current = true;
    setShowScrollBtn(false);
  };

  const flash = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 1400);
  };

  // Sends into whichever session is currently active: Atlas by default, or - when a
  // Agent Profile is open - that agent's own session, talking to it directly.
  const sendToActiveSession = async (text: string, fromVoice: boolean) => {
    setOpen(true);
    voiceReplyRef.current = fromVoice;
    const qs = activeAgent ? `?agent=${encodeURIComponent(activeAgent)}` : "";
    try {
      const d = await (await fetch(`/api/chat/transcript${qs}`)).json();
      youAtSendRef.current = (d.messages ?? []).filter((m: any) => m.role === "you").length;
    } catch {
      youAtSendRef.current = 0;
    }
    awaitingRef.current = true;
    try {
      const r = await fetch("/api/chat/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text, agent: activeAgent ?? null }),
      });
      // t-257: a non-ok response was silently swallowed here - the panel just sat on
      // "no live thread yet" forever. Surface the failure so a dead send is visible.
      if (!r.ok) {
        awaitingRef.current = false;
        const d = await r.json().catch(() => ({}) as { error?: string });
        flash(d?.error === "session-offline" ? "send failed: session offline" : `send failed: ${d?.error ?? r.status}`);
      }
    } catch {
      awaitingRef.current = false;
      flash("send failed: network error");
    }
  };

  const submit = (text: string, fromVoice = false) => {
    const t = text.trim();
    if (!t) return;
    unlockAudio();
    // t-321: clearing the typed draft is now the ChatBar leaf's own job (it
    // clears its local `text` state right after calling this) - this
    // function no longer owns any input-box state.
    // Navigation only applies when no agent is already open - once you're talking to a
    // agent directly, "ares" etc. is just a word in your message, not a nav command.
    if (!activeAgent) {
      const g = matchAgent(t);
      if (g) {
        onShowAgent(g);
        flash(`→ ${g[0].toUpperCase()}${g.slice(1)}`);
        return;
      }
      const cmd = matchCommand(t);
      if (cmd?.view) {
        onNavigate(cmd.view);
        flash(`→ ${cmd.label}`);
        return;
      }
    }
    sendToActiveSession(t, fromVoice);
  };

  // local Whisper capture
  const startLocal = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      chunksRef.current = [];
      mr.ondataavailable = (e) => {
        if (e.data.size) chunksRef.current.push(e.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setListening(false);
        const blob = new Blob(chunksRef.current, { type: mr.mimeType || "audio/webm" });
        if (!blob.size) return;
        setInterim("transcribing…");
        try {
          const d = await (
            await fetch("/api/voice/stt", { method: "POST", headers: { "Content-Type": blob.type }, body: blob })
          ).json();
          setInterim("");
          if (d.text?.trim()) submit(d.text.trim(), true);
        } catch {
          setInterim("");
        }
      };
      mr.start();
      mediaRef.current = mr;
      setListening(true);
    } catch {
      setListening(false);
    }
  };

  const toggleMic = () => {
    unlockAudio();
    if (listening) {
      if (localStt) mediaRef.current?.stop();
      else
        try {
          recRef.current?.stop();
        } catch {
          /* ignore */
        }
      setListening(false);
      return;
    }
    stopSpeaking();
    setInterim("");
    if (localStt) startLocal();
    else
      try {
        recRef.current?.start();
        setListening(true);
      } catch {
        /* ignore */
      }
  };

  const speak = (text: string) => {
    spokenRef.current = text;
    const clean = text.replace(/\s+/g, " ").trim();
    const parts = clean.match(/[^.!?]+[.!?]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [clean];
    const chunks: string[] = [];
    for (const p of parts) {
      if (chunks.length && chunks[chunks.length - 1].length < 24) chunks[chunks.length - 1] += " " + p;
      else chunks.push(p);
    }
    queueRef.current = chunks;
    setSpeaking(true);
    playNext();
  };
  const playNext = async () => {
    const next = queueRef.current.shift();
    if (!next) {
      setSpeaking(false);
      return;
    }
    try {
      const r = await fetch("/api/voice/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: next }),
      });
      if (!r.ok) {
        setSpeaking(false);
        return;
      }
      const a = await playBlob(await r.blob());
      if (!a) {
        setSpeaking(false);
        return;
      }
      a.onended = () => playNext();
      a.onerror = () => setSpeaking(false);
    } catch {
      setSpeaking(false);
    }
  };
  const stopSpeaking = () => {
    queueRef.current = [];
    stopAudio();
    setSpeaking(false);
  };

  const recent = messages.slice(-40);

  // t-266: live transcript messages carry no timestamp (ChatMsg = {role,text};
  // the tmux pane has no per-message time), so stamp each the first time we see
  // it and show that wall-clock time. Archive rows keep their real ts.
  const msgTsRef = useRef<Map<string, number>>(new Map());
  // t-321 bug 4: this path previously showed time only ("10:14"), so two live
  // messages a day (or more) apart were indistinguishable. Prefix with a
  // compact day marker whenever the message isn't from today - "Today" is
  // implicit (bare time), older days say "Yesterday" or "Jul 12".
  function dayPrefix(d: Date): string {
    // t-321 follow-up: always show a date so today's messages aren't bare time.
    // ("Today is implicit" hid the date on the exact messages the user was
    // looking at.) Yesterday stays relative for readability; today + older show
    // the absolute date. NOTE: live messages have no true server timestamp -
    // this reflects when the cockpit first saw the message.
    const now = new Date();
    const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diffDays = Math.round((startOf(now) - startOf(d)) / 86_400_000);
    if (diffDays === 1) return "Yesterday ";
    return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} `;
  }
  function msgTime(m: { role: string; text: string; ts?: string }): string {
    if (m.ts) {
      const d = new Date(m.ts);
      return Number.isNaN(d.getTime()) ? "" : m.ts.slice(0, 16).replace("T", " ");
    }
    const k = `${m.role}|${m.text}`;
    let t = msgTsRef.current.get(k);
    if (!t) {
      t = Date.now();
      msgTsRef.current.set(k, t);
    }
    const d = new Date(t);
    return `${dayPrefix(d)}${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  }

  // z-50: above the Agent Profile backdrop (z-40) - the spine must stay reachable
  // while an agent's drawer is open, since that's how you talk to them directly.
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[72px] z-50 px-3 md:bottom-12 md:px-0">
      <div className="pointer-events-auto mx-auto w-full max-w-2xl">
        {toast && (
          <div className="mb-2 w-fit rounded-full bg-[var(--accent-dim)] px-3 py-1 font-display text-xs tracking-wide text-[var(--accent)]">
            {toast}
          </div>
        )}

        {/* slide-up chat panel - t-257: bg fully opaque; at 0.96 alpha (and with .glass's
            backdrop blur dropped by the production CSS minifier) the Overview's Daily Brief
            text ghosted through the thread sharply, reading as "the bottom section covers
            the chat". */}
        {open && (
          <ChatPanel
            alive={alive}
            activeAgent={activeAgent}
            mode={mode}
            setMode={setMode}
            permMode={permMode}
            permModes={permModes}
            permSwitching={permSwitching}
            changePermMode={changePermMode}
            relaxedMode={relaxedMode}
            contextPct={contextPct}
            speaking={speaking}
            stopSpeaking={stopSpeaking}
            setOpen={setOpen}
            modeConfirm={modeConfirm}
            confirmModeSwitch={confirmModeSwitch}
            cancelModeSwitch={cancelModeSwitch}
            scrollRef={scrollRef}
            onScrollPanel={onScrollPanel}
            recent={recent}
            archive={archive}
            msgTime={msgTime}
            busy={busy}
            approvalPrompt={approvalPrompt}
            answering={answering}
            answerApproval={answerApproval}
            showScrollBtn={showScrollBtn}
            scrollToBottom={scrollToBottom}
          />
        )}

        {/* the bar - always present. t-321: isolated into its own leaf so a
            keystroke never re-renders CommandSpine (see ChatBar above). */}
        <ChatBar
          listening={listening}
          toggleMic={toggleMic}
          localStt={localStt}
          open={open}
          setOpen={setOpen}
          approvalPrompt={approvalPrompt}
          hasMessages={messages.some((m) => m.role === "atlas" || m.role === "you")}
          activeAgent={activeAgent}
          interim={interim}
          onSubmit={submit}
        />
      </div>
    </div>
  );
}
