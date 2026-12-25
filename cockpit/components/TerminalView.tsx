"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const TTYD_URL =
  process.env.NEXT_PUBLIC_TTYD_URL || "http://127.0.0.1:7681";

interface SessionInfo {
  session: string;
  agentId: string;
  name: string;
  color: string;
  activity: number;
}

interface PaneData {
  alive: boolean;
  busy: boolean;
  lines: string[];
}

/** Human-readable idle age from a unix-seconds "last activity" timestamp. */
function idleAge(activitySec: number): string {
  const deltaSec = Math.max(0, Math.floor(Date.now() / 1000) - activitySec);
  if (deltaSec < 60) return `${deltaSec}s`;
  const deltaMin = Math.floor(deltaSec / 60);
  if (deltaMin < 60) return `${deltaMin}m`;
  const deltaHr = Math.floor(deltaMin / 60);
  if (deltaHr < 24) return `${deltaHr}h`;
  return `${Math.floor(deltaHr / 24)}d`;
}

// ── Session tab strip ─────────────────────────────────────────────────────────
function SessionTab({
  info,
  active,
  alive,
  busy,
  onClick,
  onClose,
}: {
  info: SessionInfo;
  active: boolean;
  alive: boolean | null;
  busy: boolean;
  onClick: () => void;
  onClose?: (info: SessionInfo) => void;
}) {
  const dot = alive === null ? "#71717a" : busy ? info.color : alive ? "#4ade80" : "#3f3f46";
  // atlas is the human's own session - the kill route refuses it outright, so
  // there's no close control for it in the UI either (protected infrastructure).
  const closable = info.agentId !== "atlas" && onClose;

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        borderRadius: 8,
        background: active ? `${info.color}18` : "transparent",
        border: `1px solid ${active ? info.color : "var(--line)"}`,
        transition: "border-color 0.15s, background 0.15s",
      }}
    >
      <button
        onClick={onClick}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "7px 8px 7px 12px",
          background: "transparent",
          border: "none",
          cursor: "pointer",
          flex: 1,
          minWidth: 0,
          textAlign: "left",
        }}
      >
        {/* status dot */}
        <span
          style={{
            width: 7,
            height: 7,
            borderRadius: "50%",
            background: dot,
            flexShrink: 0,
            boxShadow: busy ? `0 0 6px ${info.color}` : undefined,
          }}
        />
        <span
          style={{
            fontFamily: "var(--font-display)",
            fontWeight: active ? 600 : 500,
            fontSize: 13,
            color: active ? info.color : "#c3c8d0",
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {info.name}
        </span>
        {alive && (
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: 9,
              color: busy ? info.color : "#71717a",
              letterSpacing: "0.04em",
              flexShrink: 0,
            }}
          >
            {busy ? "WORKING" : `IDLE ${idleAge(info.activity)}`}
          </span>
        )}
        {alive === false && (
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 9, color: "#3f3f46" }}>
            OFFLINE
          </span>
        )}
      </button>
      {closable && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            if (window.confirm(`Close ${info.name}'s session (${info.session})? This ends its tmux session.`)) {
              onClose!(info);
            }
          }}
          title={`Close ${info.session}`}
          aria-label={`Close ${info.session}`}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: 20,
            height: 20,
            marginRight: 6,
            flexShrink: 0,
            borderRadius: 5,
            border: "none",
            background: "transparent",
            color: "#71717a",
            cursor: "pointer",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            lineHeight: 1,
          }}
          className="hover:bg-red-500/20 hover:text-red-400"
        >
          ×
        </button>
      )}
    </div>
  );
}

// ── Pane view for a single session ────────────────────────────────────────────
function PaneView({ info }: { info: SessionInfo }) {
  const [pane, setPane] = useState<PaneData | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const fetchPane = useCallback(async () => {
    try {
      const r = await fetch(`/api/agents/${info.agentId}/pane`);
      if (!r.ok) return;
      const d = await r.json() as PaneData;
      setPane(d);
    } catch {
      // silent
    }
  }, [info.agentId]);

  useEffect(() => {
    fetchPane();
    const id = setInterval(fetchPane, 3000);
    return () => clearInterval(id);
  }, [fetchPane]);

  // Auto-scroll to bottom when lines update
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [pane?.lines]);

  if (!pane) {
    return (
      <div
        className="flex h-full items-center justify-center"
        style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "rgba(113,113,122,0.6)" }}
      >
        loading pane…
      </div>
    );
  }

  if (!pane.alive) {
    return (
      <div
        className="flex h-full items-center justify-center"
        style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)" }}
      >
        session offline
      </div>
    );
  }

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto p-3" style={{ scrollBehavior: "smooth" }}>
      {pane.lines.length === 0 ? (
        <div
          style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "rgba(113,113,122,0.5)" }}
        >
          empty pane
        </div>
      ) : (
        pane.lines.map((line, i) => {
          const t = line.trim();
          let color = "#5a6472";
          if (t.startsWith("❯")) color = "#22d3ee";
          else if (t.startsWith("⏺")) color = info.color;
          else if (t.startsWith("✻") || t.startsWith("·")) color = "#3d4450";

          return (
            <div
              key={i}
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 11.5,
                lineHeight: 1.65,
                color,
                whiteSpace: "pre-wrap",
                wordBreak: "break-all",
              }}
            >
              {line || "\u00a0"}
            </div>
          );
        })
      )}
    </div>
  );
}

// ── Session alive/busy state (polled separately for sidebar) ──────────────────
function useSessionState(agentId: string) {
  const [alive, setAlive] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  const poll = useCallback(async () => {
    try {
      const r = await fetch(`/api/agents/${agentId}/pane`);
      if (!r.ok) return;
      const d = await r.json();
      setAlive(d.alive);
      setBusy(d.busy);
    } catch {
      // silent
    }
  }, [agentId]);

  useEffect(() => {
    poll();
    const id = setInterval(poll, 5000);
    return () => clearInterval(id);
  }, [poll]);

  return { alive, busy };
}

// ── Sidebar entry that manages its own alive/busy state ───────────────────────
function SidebarEntry({
  info,
  active,
  onClick,
  onClose,
}: {
  info: SessionInfo;
  active: boolean;
  onClick: () => void;
  onClose: (info: SessionInfo) => void;
}) {
  const { alive, busy } = useSessionState(info.agentId);
  return (
    <SessionTab info={info} active={active} alive={alive} busy={busy} onClick={onClick} onClose={onClose} />
  );
}

// ── Main view ─────────────────────────────────────────────────────────────────
export function TerminalView() {
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  const fetchSessions = useCallback(async () => {
    try {
      const r = await fetch("/api/terminal/sessions");
      if (!r.ok) return;
      const d = await r.json() as { sessions: SessionInfo[] };
      setSessions((prev) => {
        // only update if the session list changed (avoid resetting active)
        const prevNames = prev.map((s) => s.session).join(",");
        const nextNames = d.sessions.map((s) => s.session).join(",");
        if (prevNames === nextNames) return prev;
        return d.sessions;
      });
      setActiveId((prev) => {
        if (prev && d.sessions.find((s) => s.session === prev)) return prev;
        return d.sessions[0]?.session ?? null;
      });
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    fetchSessions();
    const id = setInterval(fetchSessions, 10_000);
    return () => clearInterval(id);
  }, [fetchSessions]);

  const closeSession = useCallback(
    async (info: SessionInfo) => {
      try {
        const r = await fetch(`/api/terminal/sessions/${encodeURIComponent(info.session)}/close`, {
          method: "POST",
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.closed) {
          window.alert(`Could not close ${info.name}: ${d.reason ?? `HTTP ${r.status}`}`);
          return;
        }
      } catch {
        window.alert(`Could not close ${info.name}: request failed`);
        return;
      }
      // optimistic removal so the tab disappears immediately; the next poll
      // reconciles against the real tmux session list either way.
      setSessions((prev) => prev.filter((s) => s.session !== info.session));
      setActiveId((prev) => (prev === info.session ? null : prev));
      fetchSessions();
    },
    [fetchSessions]
  );

  const active = sessions.find((s) => s.session === activeId) ?? null;

  return (
    <div className="flex h-full w-full flex-col p-3 pb-20 lg:p-4 lg:pb-20">
      <div className="glass flex min-h-0 flex-1 overflow-hidden rounded-xl" style={{ border: "1px solid var(--line)" }}>

        {/* ── Sidebar: session list ── */}
        <div
          style={{
            width: 180,
            flexShrink: 0,
            borderRight: "1px solid var(--line)",
            display: "flex",
            flexDirection: "column",
            background: "rgba(7,11,17,0.6)",
          }}
        >
          {/* Sidebar header */}
          <div
            className="flex items-center gap-2 px-3 py-2.5"
            style={{ borderBottom: "1px solid var(--line)" }}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] ping" />
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: "var(--muted)",
              }}
            >
              Sessions
            </span>
            <span
              style={{
                marginLeft: "auto",
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                color: "var(--muted)",
              }}
            >
              {sessions.length}
            </span>
          </div>

          {/* Session tabs */}
          <div className="flex flex-col gap-1.5 overflow-y-auto p-2 flex-1">
            {sessions.length === 0 && (
              <div
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 10,
                  color: "rgba(113,113,122,0.5)",
                  padding: "8px 4px",
                }}
              >
                no sessions
              </div>
            )}
            {sessions.map((info) => (
              <SidebarEntry
                key={info.session}
                info={info}
                active={info.session === activeId}
                onClick={() => setActiveId(info.session)}
                onClose={closeSession}
              />
            ))}
          </div>

          {/* ttyd link */}
          <div
            style={{ borderTop: "1px solid var(--line)", padding: "8px 10px" }}
          >
            <a
              href={TTYD_URL}
              target="_blank"
              rel="noreferrer"
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                color: "var(--accent)",
                opacity: 0.7,
                display: "flex",
                alignItems: "center",
                gap: 4,
                textDecoration: "none",
              }}
              className="hover:opacity-100 transition-opacity"
            >
              interactive ↗
            </a>
          </div>
        </div>

        {/* ── Pane area ── */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#070b11]">
          {/* Pane header */}
          <div
            className="flex items-center gap-2 px-4 py-2.5 flex-shrink-0"
            style={{ borderBottom: "1px solid var(--line)" }}
          >
            {active ? (
              <>
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: active.color }}
                />
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 10,
                    letterSpacing: "0.06em",
                    color: "var(--muted)",
                    textTransform: "uppercase",
                  }}
                >
                  {active.name} · {active.session}
                </span>
              </>
            ) : (
              <span
                style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--muted)" }}
              >
                select a session
              </span>
            )}
            <span
              style={{
                marginLeft: "auto",
                fontFamily: "var(--font-mono)",
                fontSize: 9,
                color: "rgba(113,113,122,0.5)",
              }}
            >
              live · 3s
            </span>
          </div>

          {/* Pane content */}
          <div className="min-h-0 flex-1 overflow-hidden">
            {active ? (
              // key forces remount (reset scroll) on session change
              <PaneView key={active.session} info={active} />
            ) : (
              <div
                className="flex h-full items-center justify-center"
                style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "rgba(113,113,122,0.4)" }}
              >
                no session selected
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
