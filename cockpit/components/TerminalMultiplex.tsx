"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// ── Types (SessionRecord shape from Task 1) ────────────────────────────────
type SessionKind = "atlas" | "agent" | "roundtable" | "research" | "dispatch";
type SessionStatus = "live" | "idle" | "reaped";

interface SessionRecord {
  id: string;
  kind: SessionKind;
  label: string;
  tmuxName: string | null;
  status: SessionStatus;
  mode: "watch" | "interactive";
  taskId?: string;
  createdAt: number;
  lastActivity: number;
}

interface StreamData {
  id: string;
  alive: boolean;
  lines: string;
}

// ── Kind display order + color (matches the pantheon palette used elsewhere) ─
const KIND_ORDER: SessionKind[] = ["atlas", "roundtable", "agent", "research", "dispatch"];

const KIND_LABEL: Record<SessionKind, string> = {
  atlas: "Atlas",
  roundtable: "Round Table",
  agent: "Agents",
  research: "Research",
  dispatch: "Dispatches",
};

const KIND_COLOR: Record<SessionKind, string> = {
  atlas: "#22d3ee",
  roundtable: "#f0abfc",
  agent: "#818cf8",
  research: "#fbbf24",
  dispatch: "#4ade80",
};

const AGENT_COLORS: Record<string, string> = {
  atlas: "#22d3ee",
  zeus: "#f59e0b",
  hephaestus: "#fb923c",
  athena: "#818cf8",
  hermes: "#fbbf24",
  aphrodite: "#f472b6",
  apollo: "#38bdf8",
  hestia: "#4ade80",
  mnemosyne: "#a78bfa",
  phobos: "#f87171",
  ares: "#ef4444",
  pheme: "#e879f9",
  asclepius: "#34d399",
  calliope: "#c084fc",
  auxesis: "#6ee7b7",
  plutus: "#facc15",
};

/** Color for a row: agents get their own hue by label/id, everything else its kind color. */
function colorFor(rec: SessionRecord): string {
  if (rec.kind === "agent") {
    const key = rec.id.replace(/^agent-/, "").toLowerCase();
    return AGENT_COLORS[key] ?? KIND_COLOR.agent;
  }
  return KIND_COLOR[rec.kind];
}

/** Human-readable age from a unix-milliseconds timestamp. */
function idleAge(ms: number): string {
  const deltaSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (deltaSec < 5) return "now";
  if (deltaSec < 60) return `${deltaSec}s`;
  const deltaMin = Math.floor(deltaSec / 60);
  if (deltaMin < 60) return `${deltaMin}m`;
  const deltaHr = Math.floor(deltaMin / 60);
  if (deltaHr < 24) return `${deltaHr}h`;
  return `${Math.floor(deltaHr / 24)}d`;
}

function statusDotColor(rec: SessionRecord): string {
  if (rec.status === "reaped") return "#3f3f46";
  if (rec.status === "live") return colorFor(rec);
  return "#71717a"; // idle
}

const INTERACTIVE_KINDS: SessionKind[] = ["atlas", "agent", "roundtable", "research"];

// ── Data hook: poll the registry every ~5s ─────────────────────────────────
function useSessionList() {
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/sessions");
      if (!r.ok) return;
      const d = (await r.json()) as { sessions: SessionRecord[] };
      setSessions(d.sessions ?? []);
    } catch {
      // silent - next poll will retry
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [load]);

  return { sessions, loaded };
}

// ── Data hook: poll the active session's pane every ~2.5s ─────────────────
function useSessionStream(id: string | null) {
  const [data, setData] = useState<StreamData | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const r = await fetch(`/api/sessions/${encodeURIComponent(id)}/stream`);
      if (!r.ok) return;
      setData((await r.json()) as StreamData);
    } catch {
      // silent - next poll will retry
    }
  }, [id]);

  useEffect(() => {
    setData(null);
    if (!id) return;
    load();
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  }, [id, load]);

  return data;
}

// ── Left rail: one row ──────────────────────────────────────────────────────
function SessionRow({
  rec,
  active,
  onClick,
}: {
  rec: SessionRecord;
  active: boolean;
  onClick: () => void;
}) {
  const color = colorFor(rec);
  const dot = statusDotColor(rec);
  const reaped = rec.status === "reaped";
  const pulsing = rec.kind === "dispatch" && rec.status === "live";

  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded-md px-2.5 py-[7px] text-left transition-colors"
      style={{
        background: active ? `${color}16` : "transparent",
        border: `1px solid ${active ? `${color}55` : "transparent"}`,
        opacity: reaped ? 0.55 : 1,
      }}
    >
      <span
        className={pulsing ? "ping" : undefined}
        style={{
          width: 6,
          height: 6,
          borderRadius: "50%",
          background: dot,
          flexShrink: 0,
          boxShadow: rec.status === "live" ? `0 0 5px ${color}` : undefined,
        }}
      />
      <span
        className="flex-1 truncate"
        style={{
          fontFamily: "var(--font-display)",
          fontWeight: active ? 600 : 500,
          fontSize: 12.5,
          color: reaped ? "var(--muted)" : active ? color : "#c3c8d0",
          textDecoration: reaped ? "line-through" : "none",
          textDecorationColor: "rgba(113,113,122,0.5)",
        }}
      >
        {rec.label}
      </span>
      <span
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: 9,
          color: reaped ? "#52525b" : "rgba(113,113,122,0.85)",
          flexShrink: 0,
          letterSpacing: "0.02em",
        }}
      >
        {reaped ? "reaped" : idleAge(rec.lastActivity)}
      </span>
    </button>
  );
}

// ── Left rail: kind section ─────────────────────────────────────────────────
function KindSection({
  kind,
  records,
  activeId,
  onSelect,
}: {
  kind: SessionKind;
  records: SessionRecord[];
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  if (records.length === 0) return null;
  return (
    <div className="mb-1">
      <div
        className="flex items-center gap-1.5 px-2.5 py-1"
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: 9.5,
          letterSpacing: "0.09em",
          textTransform: "uppercase",
          color: KIND_COLOR[kind],
          opacity: 0.75,
        }}
      >
        {KIND_LABEL[kind]}
        <span style={{ color: "var(--muted)", opacity: 0.7 }}>{records.length}</span>
      </div>
      <div className="flex flex-col gap-[3px] px-1.5">
        {records.map((rec) => (
          <SessionRow key={rec.id} rec={rec} active={rec.id === activeId} onClick={() => onSelect(rec.id)} />
        ))}
      </div>
    </div>
  );
}

// ── Main pane: live output for the active session ───────────────────────────
function StreamPane({ rec }: { rec: SessionRecord }) {
  const data = useSessionStream(rec.id);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [data?.lines]);

  if (!data) {
    return (
      <div
        className="flex h-full items-center justify-center"
        style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "rgba(113,113,122,0.6)" }}
      >
        connecting…
      </div>
    );
  }

  if (!data.alive) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1">
        <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted)" }}>
          session ended
        </span>
        <span style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, color: "rgba(113,113,122,0.55)" }}>
          no live output for this pane
        </span>
      </div>
    );
  }

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto px-4 py-3" style={{ scrollBehavior: "smooth" }}>
      <pre
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: 11.5,
          lineHeight: 1.6,
          color: "#c3c8d0",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          margin: 0,
        }}
      >
        {data.lines || "(empty pane)"}
      </pre>
    </div>
  );
}

// ── Main view ─────────────────────────────────────────────────────────────
export function TerminalMultiplex() {
  const { sessions, loaded } = useSessionList();
  const [activeId, setActiveId] = useState<string | null>(null);

  // default-select atlas (or the first session) once the registry first loads
  useEffect(() => {
    if (!loaded || activeId) return;
    const atlas = sessions.find((s) => s.kind === "atlas");
    setActiveId(atlas?.id ?? sessions[0]?.id ?? null);
  }, [loaded, sessions, activeId]);

  const grouped = useMemo(() => {
    const map = new Map<SessionKind, SessionRecord[]>();
    for (const kind of KIND_ORDER) map.set(kind, []);
    for (const rec of sessions) {
      if (!map.has(rec.kind)) map.set(rec.kind, []);
      map.get(rec.kind)!.push(rec);
    }
    // within a kind: live first, then idle, then reaped; most-recent-activity first
    for (const list of map.values()) {
      list.sort((a, b) => {
        const rank = (s: SessionStatus) => (s === "live" ? 0 : s === "idle" ? 1 : 2);
        const r = rank(a.status) - rank(b.status);
        if (r !== 0) return r;
        return b.lastActivity - a.lastActivity;
      });
    }
    return map;
  }, [sessions]);

  const active = sessions.find((s) => s.id === activeId) ?? null;

  return (
    <div className="flex h-full w-full flex-col p-3 pb-20 lg:p-4 lg:pb-20">
      <div
        className="glass flex min-h-0 flex-1 overflow-hidden rounded-xl"
        style={{ border: "1px solid var(--line)" }}
      >
        {/* ── Left rail: session list, grouped by kind ── */}
        <div
          style={{
            width: 216,
            flexShrink: 0,
            borderRight: "1px solid var(--line)",
            display: "flex",
            flexDirection: "column",
            background: "rgba(7,11,17,0.6)",
          }}
        >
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

          <div className="flex-1 overflow-y-auto py-1.5">
            {!loaded && (
              <div
                style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "rgba(113,113,122,0.5)", padding: "8px 12px" }}
              >
                loading sessions…
              </div>
            )}
            {loaded && sessions.length === 0 && (
              <div
                style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "rgba(113,113,122,0.5)", padding: "8px 12px" }}
              >
                no sessions
              </div>
            )}
            {KIND_ORDER.map((kind) => (
              <KindSection
                key={kind}
                kind={kind}
                records={grouped.get(kind) ?? []}
                activeId={activeId}
                onSelect={setActiveId}
              />
            ))}
          </div>
        </div>

        {/* ── Main pane: selected session's live output ── */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#070b11]">
          <div
            className="flex items-center gap-2 px-4 py-2.5 flex-shrink-0"
            style={{ borderBottom: "1px solid var(--line)" }}
          >
            {active ? (
              <>
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: colorFor(active) }} />
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 10,
                    letterSpacing: "0.06em",
                    color: "var(--muted)",
                    textTransform: "uppercase",
                  }}
                >
                  {active.label} · {active.id}
                </span>
                {active.status === "reaped" && (
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 9, color: "#52525b" }}>
                    (reaped)
                  </span>
                )}
                {INTERACTIVE_KINDS.includes(active.kind) && (
                  <button
                    disabled
                    title="Interactive control lands in Slice 2"
                    style={{
                      marginLeft: "auto",
                      fontFamily: "var(--font-mono)",
                      fontSize: 9.5,
                      color: "#52525b",
                      background: "transparent",
                      border: "1px solid var(--line)",
                      borderRadius: 6,
                      padding: "3px 8px",
                      cursor: "not-allowed",
                    }}
                  >
                    Take over (Slice 2)
                  </button>
                )}
                {!INTERACTIVE_KINDS.includes(active.kind) && (
                  <span
                    style={{
                      marginLeft: "auto",
                      fontFamily: "var(--font-mono)",
                      fontSize: 9,
                      color: "rgba(113,113,122,0.5)",
                    }}
                  >
                    watch only · 2.5s
                  </span>
                )}
              </>
            ) : (
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--muted)" }}>
                select a session
              </span>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            {active ? (
              // key forces remount (reset scroll) on session change
              <StreamPane key={active.id} rec={active} />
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
