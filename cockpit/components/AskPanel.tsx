"use client";

import { useEffect, useRef, useState } from "react";
import { usePersistentState } from "@/lib/clientHooks";

/* ---------- types ---------------------------------------------------------- */

interface AskMessage {
  role: "user" | "atlas";
  text: string;
}

const ASK_CONVERSATION_ID_PREFIX = "atlas-agent-kit.askAtlas.conversationId.v1";

/** Client-side conversationId mint (t-232 Phase 2) - same shape as the
 * server's newConversationId in lib/conversationStore.ts, duplicated here
 * because that module pulls in node:fs and isn't importable client-side
 * (mirrors RoundTableView's mintConversationId). */
function mintConversationId(): string {
  return `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface AskPanelProps {
  entityType: "task"; // v1: task only; v2+ will add project | agent | milestone | feed-event
  entityId: string;
  entityLabel: string;
  accentColor?: string;
  /** Optional: agent to hand off to on escalate (falls back to "atlas") */
  escalateAgent?: string;
  onEscalate?: (agent: string, question: string) => void;
  onClose: () => void;
}

/* ---------- sub-components ------------------------------------------------- */

function Bubble({ msg, accentColor }: { msg: AskMessage; accentColor: string }) {
  const you = msg.role === "user";
  return (
    <div className={`flex ${you ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
          you
            ? "bg-[var(--accent-dim)] text-[var(--text)] shadow-[inset_0_0_0_1px_var(--line-strong)]"
            : "border border-[var(--line)] bg-black/20 text-zinc-200"
        }`}
      >
        {!you && (
          <div
            className="readout mb-1 !text-[0.5rem]"
            style={{ color: `${accentColor}cc` }}
          >
            Atlas
          </div>
        )}
        <div className="whitespace-pre-wrap break-words">{msg.text}</div>
      </div>
    </div>
  );
}

function Typing() {
  return (
    <div className="flex justify-start">
      <div className="flex items-center gap-1 rounded-2xl border border-[var(--line)] bg-black/20 px-4 py-3">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]/70"
            style={{
              animation: "blip 1s ease-in-out infinite",
              animationDelay: `${i * 0.18}s`,
            }}
          />
        ))}
      </div>
    </div>
  );
}

/* ---------- main panel ----------------------------------------------------- */

export function AskPanel({
  entityType,
  entityId,
  entityLabel,
  accentColor = "var(--accent)",
  escalateAgent,
  onEscalate,
  onClose,
}: AskPanelProps) {
  const [messages, setMessages, clearMessages] = usePersistentState<AskMessage>(
    `atlas-agent-kit.askAtlas.chat.v1:${entityType}:${entityId}`,
    () => [],
  );
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // ---- Durable conversation capture (t-232 Phase 2) -------------------------
  // Mirrors RoundTableView's per-round capture (t-315 Phase 1): sessionStorage
  // above is a DERIVED cache; logs/conversations.jsonl (via /api/conversations)
  // is authoritative. Best-effort, fire-and-forget - a save failure never
  // blocks or breaks the Ask exchange itself. conversationId is minted once
  // per task-entity and persisted alongside the existing per-entity
  // sessionStorage message cache, so reopening the panel for the same task
  // keeps appending to the same thread instead of forking a new one.
  const conversationIdRef = useRef<string>("");
  const metaPostedRef = useRef(false);

  useEffect(() => {
    metaPostedRef.current = false;
    if (typeof window === "undefined") {
      conversationIdRef.current = mintConversationId();
      return;
    }
    const key = `${ASK_CONVERSATION_ID_PREFIX}:${entityType}:${entityId}`;
    try {
      const cached = window.sessionStorage.getItem(key);
      if (cached) {
        conversationIdRef.current = cached;
      } else {
        const id = mintConversationId();
        window.sessionStorage.setItem(key, id);
        conversationIdRef.current = id;
      }
    } catch {
      conversationIdRef.current = mintConversationId();
    }
  }, [entityType, entityId]);

  /** Best-effort append of one {you, atlas} turn pair. Never awaited by the
   * caller, never throws into the chat flow. */
  const persistAskTurn = (youText: string, atlasText: string) => {
    if (!conversationIdRef.current) return;
    const isFirstPost = !metaPostedRef.current;
    metaPostedRef.current = true;

    const body: Record<string, unknown> = {
      conversationId: conversationIdRef.current,
      type: "ask",
      turns: [
        { role: "you", speaker: "you", text: youText },
        { role: "atlas", speaker: "atlas", text: atlasText },
      ],
    };
    if (isFirstPost) {
      body.meta = {
        title: youText.slice(0, 80) || entityLabel,
        participants: ["you", "atlas"],
      };
    }

    fetch("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => {
      // best-effort - a lost POST never blocks or breaks the Ask exchange
    });
  };

  // auto-scroll to bottom on new messages
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  // focus input on mount
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  async function send() {
    const text = input.trim();
    if (!text || busy) return;

    const userMsg: AskMessage = { role: "user", text };
    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    setInput("");
    setBusy(true);
    setError(null);

    // Build turns array for multi-turn context
    const turns = nextMessages.map((m) => ({
      role: m.role === "user" ? ("user" as const) : ("assistant" as const),
      content: m.text,
    }));

    try {
      const r = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entityType, entityId, messages: turns }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        setError(d.error ?? `HTTP ${r.status}`);
        setBusy(false);
        return;
      }
      const d = await r.json();
      const atlasText = d.answer ?? "(no answer)";
      setMessages((prev) => [...prev, { role: "atlas", text: atlasText }]);
      persistAskTurn(text, atlasText);
    } catch (err) {
      setError(err instanceof Error ? err.message : "network error");
    } finally {
      setBusy(false);
    }
  }

  function handleEscalate() {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const question = lastUser?.text ?? input.trim() ?? entityLabel;
    const agent = escalateAgent ?? "atlas";
    if (onEscalate) {
      onEscalate(agent, question);
    } else {
      // Fallback: POST to existing chat/send and let the parent handle navigation
      const msg = `Regarding task ${entityId}: ${question}`;
      fetch("/api/chat/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent, message: msg }),
      }).catch(() => null);
    }
    onClose();
  }

  return (
    /* backdrop */
    <div
      className="fixed inset-0 z-50 flex items-end justify-end"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />

      {/* panel */}
      <div
        className="relative z-10 flex flex-col border-l border-t border-[var(--line)] bg-[var(--bg)] rounded-tl-2xl"
        style={{ width: "min(520px, 100vw)", height: "80vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* header */}
        <div className="flex shrink-0 items-center gap-3 border-b border-[var(--line)] px-4 py-3">
          <span
            className="readout !text-[0.55rem] font-bold"
            style={{ color: accentColor }}
          >
            ASK
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12px] font-semibold text-[var(--text)]">
              {entityLabel}
            </p>
            <p className="font-mono text-[9px] text-[var(--muted)]">
              {entityType} · {entityId}
            </p>
          </div>

          {/* clear button */}
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => { if (confirm("Clear this conversation?")) clearMessages(); }}
              className="shrink-0 rounded border border-[var(--line)] px-2 py-1 text-[9px] font-mono text-[var(--muted)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--accent)]"
              title="Clear conversation"
            >
              CLEAR
            </button>
          )}

          {/* escalate button */}
          {(onEscalate ?? escalateAgent) && (
            <button
              type="button"
              onClick={handleEscalate}
              className="shrink-0 rounded border border-[var(--line)] px-2 py-1 text-[9px] font-mono text-[var(--muted)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--accent)]"
              title={`Escalate to ${escalateAgent ?? "atlas"}`}
            >
              ESCALATE → {(escalateAgent ?? "atlas").toUpperCase()}
            </button>
          )}

          <button
            onClick={onClose}
            className="ml-1 text-lg leading-none text-[var(--muted)] transition-colors hover:text-[var(--text)]"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* transcript */}
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4"
        >
          {messages.length === 0 && !busy && (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <p className="text-xs text-[var(--muted)]">
                Ask anything about this {entityType}.
              </p>
              <p className="text-[10px] text-zinc-600">
                Answers are grounded in the task context.
              </p>
            </div>
          )}
          {messages.map((m, i) => (
            <Bubble key={i} msg={m} accentColor={accentColor} />
          ))}
          {busy && <Typing />}
          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-red-900/40 bg-red-950/20 px-3 py-2 text-xs text-red-400">
              <span>Error: {error}</span>
              <button
                onClick={() => { setError(null); send(); }}
                className="ml-auto shrink-0 text-[9px] text-red-400 underline hover:no-underline"
              >
                retry
              </button>
            </div>
          )}
        </div>

        {/* composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
          className="flex shrink-0 items-end gap-2 border-t border-[var(--line)] p-2.5"
        >
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            rows={2}
            placeholder={`Ask about ${entityLabel}…`}
            disabled={busy}
            className="min-h-0 flex-1 resize-none rounded-xl border border-[var(--line)] bg-black/20 px-3 py-2 text-xs text-[var(--text)] placeholder-[var(--muted)] outline-none transition-colors focus:border-[var(--accent)]/50 disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={busy || !input.trim()}
            className="shrink-0 self-end rounded-xl border border-[var(--line)] px-3 py-2 text-[10px] font-display tracking-wide text-[var(--accent)] transition-all hover:border-[var(--accent)] disabled:opacity-30"
          >
            {busy ? "…" : "ASK"}
          </button>
        </form>
      </div>
    </div>
  );
}
