"use client";
import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { parseBriefDays, parseChecklistLine, isOverdueLine, type BriefDay } from "@/lib/briefParser";

// `kind` is a RENDER hint only (routes body -> BriefBody/RulingsBody/JsonTree/plain text).
// `category` is WHAT the work was and drives the type badge - t-134 Phase A
// (docs/agent-lifecycle-report-design.md §2). "dispatch" is a client-only
// synthetic kind for the Dispatch-history tab below; it never comes from
// /api/reports.
type Kind = "markdown" | "log" | "json" | "text" | "dispatch";
type Category = "design" | "review" | "research" | "build" | "postmortem" | "finding" | "system";

type Report = {
  id: string;
  title: string;
  kind: Kind;
  category: Category;
  body: string;
  agent?: string;
  taskId?: string | null;
  dispatchId?: string | null;
  project?: string;
  status?: string;
  date?: string;
  excerpt?: string;
  /** The goal this agent was dispatched against (t-295 goal-linked reports). */
  goal?: string;
  points?: string[];
  parentReportId?: string;
};

// ---------------------------------------------------------------------------
// Category-to-color map - matches the reference's type badge palette
// ---------------------------------------------------------------------------

const CATEGORY_COLOR: Record<Category, string> = {
  system:     "#52cdec", // cyan   - Brief / Rulings / Watch state (system voice)
  finding:    "#5ad1a0", // green
  design:     "#818cf8", // indigo
  review:     "#f472b6", // pink
  research:   "#fbbf24", // amber
  build:      "#fb923c", // orange
  postmortem: "#f87171", // red
};

function categoryColor(category?: Category | string): string {
  return CATEGORY_COLOR[(category as Category) ?? ""] ?? "#8b9099";
}

// ---------------------------------------------------------------------------
// Brief log - per-day collapsible sections, checklist glyphs, raw fallback
// ---------------------------------------------------------------------------

/** Legacy flat view: highlight header/timestamp lines vs content lines. Also the raw-toggle view. */
function RawBriefBody({ body }: { body: string }) {
  const lines = body.split("\n");
  return (
    <pre className="px-5 py-4 text-xs font-mono leading-relaxed whitespace-pre-wrap">
      {lines.map((line, i) => {
        const isTimestamp = /^\[\w{3} \w{3} +\d+ \d{2}:\d{2}:\d{2}/.test(line);
        return (
          <span key={i} className={isTimestamp ? "text-[var(--accent)]" : "text-zinc-300"}>
            {line}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

/** One line of an entry body - rendered as a checkbox glyph, an overdue flag, or plain text. */
function BriefLine({ line }: { line: string }) {
  const checklist = parseChecklistLine(line);
  if (checklist) {
    return (
      <div className="flex items-start gap-2">
        <span className={checklist.checked ? "text-[#5ad1a0]" : "text-zinc-500"}>
          {checklist.checked ? "☑" : "☐"}
        </span>
        <span className="text-zinc-300">{checklist.text}</span>
      </div>
    );
  }
  const overdue = isOverdueLine(line);
  return (
    <div className={overdue ? "font-semibold text-amber-400" : "text-zinc-300"}>
      {line.length ? line : "\u00a0"}
    </div>
  );
}

function BriefDaySection({
  day,
  expanded,
  onToggle,
}: {
  day: BriefDay;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="border-b border-[var(--line)] last:border-b-0">
      <button
        onClick={onToggle}
        className="flex w-full items-center justify-between px-5 py-3 text-left transition-colors hover:bg-white/[0.03]"
      >
        <span className="font-display font-semibold text-sm text-[var(--text)]">{day.label}</span>
        <span className="readout text-[9px] text-[var(--muted)]">{expanded ? "▾ collapse" : "▸ expand"}</span>
      </button>
      {expanded && (
        <div className="px-5 pb-4">
          {day.entries.map((entry, i) => (
            <div key={i} className="mb-3 text-xs font-mono leading-relaxed last:mb-0">
              <div className="readout mb-1 text-[9px] text-[var(--accent)]">{entry.time}</div>
              {entry.body.split("\n").map((line, j) => (
                <BriefLine key={j} line={line} />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function BriefBody({ body }: { body: string }) {
  const days = useMemo(() => parseBriefDays(body), [body]);
  const [showRaw, setShowRaw] = useState(false);
  const [openKeys, setOpenKeys] = useState<Set<string>>(() => new Set(days[0] ? [days[0].key] : []));

  useEffect(() => {
    setOpenKeys(new Set(days[0] ? [days[0].key] : []));
    setShowRaw(false);
  }, [days]);

  const fallback = days.length === 0;

  return (
    <div>
      {!fallback && (
        <div className="flex items-center justify-end px-5 pt-3">
          <button
            onClick={() => setShowRaw((v) => !v)}
            className="readout text-[9px] text-[var(--muted)] transition-colors hover:text-[var(--text)]"
          >
            {showRaw ? "show parsed" : "show raw"}
          </button>
        </div>
      )}
      {fallback || showRaw ? (
        <RawBriefBody body={body} />
      ) : (
        <div>
          {days.map((day) => (
            <BriefDaySection
              key={day.key}
              day={day}
              expanded={openKeys.has(day.key)}
              onToggle={() =>
                setOpenKeys((prev) => {
                  const next = new Set(prev);
                  if (next.has(day.key)) next.delete(day.key);
                  else next.add(day.key);
                  return next;
                })
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Watch state - syntax-coloured JSON tree
// ---------------------------------------------------------------------------

type JsonToken =
  | { kind: "key"; text: string }
  | { kind: "string"; text: string }
  | { kind: "number"; text: string }
  | { kind: "boolean"; text: string }
  | { kind: "null"; text: string }
  | { kind: "plain"; text: string };

const TOKEN_RE =
  /("(?:[^"\\]|\\.)*")\s*:|(\"(?:[^"\\]|\\.)*\")|\b(\d+\.?\d*)\b|\b(true|false)\b|\b(null)\b/g;

function tokenise(pretty: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  TOKEN_RE.lastIndex = 0;

  while ((match = TOKEN_RE.exec(pretty)) !== null) {
    if (match.index > cursor) {
      tokens.push({ kind: "plain", text: pretty.slice(cursor, match.index) });
    }
    if (match[1] !== undefined) {
      tokens.push({ kind: "key", text: match[0] });
    } else if (match[2] !== undefined) {
      tokens.push({ kind: "string", text: match[2] });
    } else if (match[3] !== undefined) {
      tokens.push({ kind: "number", text: match[3] });
    } else if (match[4] !== undefined) {
      tokens.push({ kind: "boolean", text: match[4] });
    } else if (match[5] !== undefined) {
      tokens.push({ kind: "null", text: match[5] });
    }
    cursor = match.index + match[0].length;
  }

  if (cursor < pretty.length) {
    tokens.push({ kind: "plain", text: pretty.slice(cursor) });
  }
  return tokens;
}

const TOKEN_CLASS: Record<JsonToken["kind"], string> = {
  key:     "text-[var(--accent)]",
  string:  "text-[#82C91E]",
  number:  "text-amber-400",
  boolean: "text-sky-400",
  null:    "text-zinc-500",
  plain:   "text-zinc-300",
};

function JsonTree({ body }: { body: string }) {
  let pretty = body;
  let keyCount: number | null = null;
  try {
    const parsed = JSON.parse(body);
    pretty = JSON.stringify(parsed, null, 2);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      keyCount = Object.keys(parsed).length;
    }
  } catch {
    /* leave raw */
  }
  const tokens = tokenise(pretty);
  return (
    <div>
      {keyCount !== null && (
        <p className="readout px-5 pt-3 text-[9px] text-[var(--muted)]">
          {keyCount === 0
            ? "No watermarks recorded yet - the watcher cron (scripts/watchers.py, run by the morning brief) hasn't seen a change since it started tracking."
            : `${keyCount} watched target${keyCount === 1 ? "" : "s"} - real watermarks written by scripts/watchers.py on each morning-brief run, not a stub.`}
        </p>
      )}
      <pre className="px-5 py-4 text-xs font-mono leading-relaxed whitespace-pre-wrap">
        {tokens.map((tok, i) => (
          <span key={i} className={TOKEN_CLASS[tok.kind]}>
            {tok.text}
          </span>
        ))}
      </pre>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rulings - react-markdown
// ---------------------------------------------------------------------------

function RulingsBody({ body }: { body: string }) {
  return (
    <div className="prose prose-invert prose-sm max-w-none px-5 py-4 prose-headings:text-zinc-100 prose-a:text-[var(--accent)] prose-code:text-[#82C91E] prose-pre:bg-black/40 prose-hr:border-[var(--line)] prose-th:text-zinc-200">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{body}</ReactMarkdown>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Plain text - an agent report body with no richer render hint
// ---------------------------------------------------------------------------

function TextBody({ body }: { body: string }) {
  return (
    <pre className="px-5 py-4 text-xs font-mono leading-relaxed whitespace-pre-wrap text-zinc-300">
      {body}
    </pre>
  );
}

// ---------------------------------------------------------------------------
// Dispatch history - read-only table over logs/dispatch_ledger.jsonl
// ---------------------------------------------------------------------------

// Mirrors InFlightView's AGENT_COLORS palette (kept local - this view doesn't
// otherwise depend on InFlightView, and the palette is small enough to duplicate
// rather than force a shared-lib extraction into scope here).
const AGENT_COLORS: Record<string, string> = {
  atlas: "#52cdec", hephaestus: "#fb923c", hermes: "#fbbf24",
  athena: "#818cf8", aphrodite: "#f472b6", apollo: "#38bdf8",
  hestia: "#4ade80", mnemosyne: "#a78bfa", phobos: "#f87171",
  ares: "#ef4444", pheme: "#e879f9", plutus: "#facc15",
  auxesis: "#34d399", calliope: "#c084fc",
};

const STATUS_STYLE: Record<string, string> = {
  done:    "text-[#5ad1a0] border-[#5ad1a0]",
  failed:  "text-[#f87171] border-[#f87171]",
  blocked: "text-[#fbbf24] border-[#fbbf24]",
  open:    "text-[#52cdec] border-[#52cdec]",
};

function relativeTime(ts: string): string {
  const t = Date.parse(ts);
  if (Number.isNaN(t)) return ts || "-";
  const diffMs = Math.abs(Date.now() - t);
  const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
  if (diffMs < MIN) return "just now";
  if (diffMs < HOUR) return `${Math.floor(diffMs / MIN)}m ago`;
  if (diffMs < DAY) return `${Math.floor(diffMs / HOUR)}h ago`;
  return `${Math.floor(diffMs / DAY)}d ago`;
}

type DispatchEntry = {
  dispatchId: string;
  taskId: string;
  agent: string;
  status: string;
  summary: string;
  ts: string;
};
type DispatchHistoryPayload = {
  entries: DispatchEntry[];
  totalLines: number;
  malformedCount: number;
  truncated: boolean;
};

// The real agent answer/deliverable for a dispatch - logs/agent_results/<dispatchId>.json.
// Fetched lazily, per-row, only when the row is expanded.
type DispatchResult = {
  answer?: string;
  error?: string | null;
  question?: string;
  model?: string;
  gateReason?: string;
  branch?: string;
  [k: string]: unknown;
};

function DispatchResultBody({ dispatchId }: { dispatchId: string }) {
  const [state, setState] = useState<"loading" | "found" | "missing">("loading");
  const [result, setResult] = useState<DispatchResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    fetch(`/api/reports/dispatches/${encodeURIComponent(dispatchId)}`)
      .then((r) => r.json())
      .then((d: { found: boolean; result: DispatchResult | null }) => {
        if (cancelled) return;
        setResult(d.result);
        setState(d.found ? "found" : "missing");
      })
      .catch(() => {
        if (!cancelled) setState("missing");
      });
    return () => {
      cancelled = true;
    };
  }, [dispatchId]);

  if (state === "loading") {
    return <p className="readout px-3 py-3 text-[var(--muted)]">Loading deliverable…</p>;
  }
  if (state === "missing" || !result) {
    return (
      <p className="readout px-3 py-3 text-[var(--muted)]">
        No agent_results record for this dispatch - the agent ran without a persisted deliverable.
      </p>
    );
  }

  const deliverable = result.answer || result.gateReason || result.error || "";

  return (
    <div className="flex flex-col gap-2 px-3 py-3">
      {result.question && (
        <div>
          <div className="readout mb-0.5 text-[9px] text-zinc-600">Question</div>
          <div className="text-xs text-zinc-400">{result.question}</div>
        </div>
      )}
      <div>
        <div className="readout mb-0.5 text-[9px] text-zinc-600">Deliverable</div>
        {deliverable ? (
          <pre className="whitespace-pre-wrap text-xs leading-relaxed text-zinc-200">{deliverable}</pre>
        ) : (
          <p className="text-xs text-zinc-600">(empty answer recorded)</p>
        )}
      </div>
      {(result.model || result.branch) && (
        <div className="readout text-[9px] text-zinc-600">
          {result.model && <span>{result.model}</span>}
          {result.model && result.branch && <span> · </span>}
          {result.branch && <span>{result.branch}</span>}
        </div>
      )}
    </div>
  );
}

function DispatchHistoryBody({
  body,
  onOpenTask,
}: {
  body: string;
  onOpenTask?: (taskId: string) => void;
}) {
  let data: DispatchHistoryPayload | null = null;
  try {
    data = JSON.parse(body);
  } catch {
    data = null;
  }
  const [openId, setOpenId] = useState<string | null>(null);

  if (!data || !Array.isArray(data.entries)) {
    return <p className="readout px-5 py-8 text-[var(--muted)]">No dispatch history available.</p>;
  }

  return (
    <div className="px-5 py-4">
      {(data.truncated || data.malformedCount > 0) && (
        <div className="mb-3 flex flex-col gap-1">
          {data.truncated && (
            <p className="readout text-[10px] text-[var(--muted)]">
              Showing latest {data.entries.length} of {data.totalLines} dispatches (truncated).
            </p>
          )}
          {data.malformedCount > 0 && (
            <p className="readout text-[10px] text-amber-400">
              {data.malformedCount} malformed ledger line{data.malformedCount === 1 ? "" : "s"} skipped.
            </p>
          )}
        </div>
      )}
      {data.entries.length === 0 ? (
        <p className="readout text-[var(--muted)]">No dispatches recorded yet.</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {data.entries.map((e, i) => {
            const rowKey = `${e.dispatchId}-${i}`;
            const expanded = openId === rowKey;
            return (
              <div key={rowKey} className="rounded-lg border border-[var(--line)] overflow-x-auto">
                <button
                  onClick={() => setOpenId(expanded ? null : rowKey)}
                  className="grid w-full min-w-[520px] grid-cols-[14px_100px_120px_76px_1fr_72px] items-center gap-3 px-3 py-2 text-left text-xs hover:bg-white/[0.02]"
                >
                  <span className="text-zinc-600">{expanded ? "▾" : "▸"}</span>
                  <span className="readout truncate" style={{ color: AGENT_COLORS[e.agent] ?? "#8b9099" }}>
                    {e.agent}
                  </span>
                  {onOpenTask && e.taskId ? (
                    <span
                      role="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onOpenTask(e.taskId);
                      }}
                      className="truncate text-left text-[var(--accent)] hover:underline"
                      title={e.taskId}
                    >
                      {e.taskId}
                    </span>
                  ) : (
                    <span className="truncate text-zinc-400" title={e.taskId}>
                      {e.taskId || "-"}
                    </span>
                  )}
                  <span
                    className={[
                      "readout rounded-full border px-1.5 py-0.5 text-center text-[9px]",
                      STATUS_STYLE[e.status] ?? "border-[var(--line)] text-zinc-400",
                    ].join(" ")}
                  >
                    {e.status}
                  </span>
                  <span className="truncate text-zinc-300" title={e.summary}>
                    {e.summary || "-"}
                  </span>
                  <span className="text-right text-[var(--muted)]">{relativeTime(e.ts)}</span>
                </button>
                {expanded && (
                  <div className="border-t border-[var(--line)] bg-black/15">
                    <DispatchResultBody dispatchId={e.dispatchId} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Agent attribution chip - name + initial dot, colored via agentColorFor
// ---------------------------------------------------------------------------

function AgentChip({ agent }: { agent: string }) {
  const color = AGENT_COLORS[agent.toLowerCase()] ?? "#8b9099";
  return (
    <span className="readout inline-flex items-center gap-1 text-[9px]" style={{ color }}>
      <span
        className="flex h-3.5 w-3.5 items-center justify-center rounded-full border text-[8px] font-bold"
        style={{ borderColor: color, color }}
      >
        {agent.charAt(0).toUpperCase()}
      </span>
      {agent}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Report selection card (left rail)
// ---------------------------------------------------------------------------

function ReportCard({
  report,
  selected,
  onClick,
}: {
  report: Report;
  selected: boolean;
  onClick: () => void;
}) {
  const color = categoryColor(report.category);
  return (
    <button
      onClick={onClick}
      className={[
        "w-full text-left rounded-xl border px-3.5 py-3 transition-colors",
        selected
          ? "bg-[var(--panel)] border-[rgba(45,212,232,0.4)]"
          : "bg-[var(--panel)]/50 border-[var(--line)] hover:border-[var(--line-strong)] hover:bg-[var(--panel)]",
      ].join(" ")}
    >
      {/* category badge + project tag */}
      <div className="mb-2 flex items-center gap-2">
        <span
          className="readout text-[8.5px] px-1.5 py-0.5 rounded-[10px] border"
          style={{ color, borderColor: color }}
        >
          {report.category}
        </span>
        {report.project && (
          <span className="readout text-[8.5px] text-[var(--muted)]">{report.project}</span>
        )}
      </div>
      {/* title */}
      <div className="font-display font-semibold text-sm leading-snug text-[var(--text)]">
        {report.title}
      </div>
      {report.excerpt && (
        <div className="mt-1 line-clamp-2 text-xs text-[var(--muted)]">{report.excerpt}</div>
      )}
      {/* agent + date */}
      <div className="mt-2 flex items-center justify-between">
        {report.agent && <AgentChip agent={report.agent} />}
        {report.date && (
          <span className="readout text-[9px] text-[var(--muted)]">{relativeTime(report.date)}</span>
        )}
      </div>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Main view
// ---------------------------------------------------------------------------

export function ReportsView({
  onNavigateToTasks,
}: {
  onNavigateToTasks?: (taskId: string) => void;
} = {}) {
  const [reports, setReports] = useState<Report[]>([]);
  const [activeKey, setActiveKey] = useState<string>("brief");

  useEffect(() => {
    Promise.all([
      fetch("/api/reports")
        .then((r) => r.json())
        .catch(() => ({ reports: [] })),
      fetch("/api/reports/dispatches")
        .then((r) => r.json())
        .catch(() => null),
    ]).then(([reportsData, dispatchData]) => {
      const loaded: Report[] = reportsData.reports ?? [];
      if (dispatchData) {
        loaded.push({
          id: "dispatches",
          title: "Dispatch history",
          kind: "dispatch",
          category: "system",
          body: JSON.stringify(dispatchData),
        });
      }
      setReports(loaded);
      if (loaded.length > 0) setActiveKey(loaded[0].id);
    });
  }, []);

  const active = reports.find((r) => r.id === activeKey);
  const color = categoryColor(active?.category);

  return (
    <div className="h-full overflow-y-auto">
      <div className="px-6 py-[var(--pad-page)] pb-20">
        {/* Page header */}
        <h1
          className="font-display font-bold mb-1 text-[var(--text)]"
          style={{ fontSize: "var(--t-page)" }}
        >
          Reports
        </h1>
        <p className="text-[var(--muted)] mb-5" style={{ fontSize: "var(--t-section)" }}>
          What the agents have written up - findings, post-mortems, design notes.
        </p>

        {/* Two-column: list 280px | detail 1fr - stacks to a single column below md */}
        <div
          className="grid grid-cols-1 gap-[18px] items-start md:[grid-template-columns:280px_1fr]"
        >
          {/* ---- Left: report list ---- */}
          <div className="flex flex-col gap-2.5">
            {reports.length === 0 ? (
              <div className="glass rounded-xl px-4 py-3">
                <p className="readout text-[var(--muted)]">Loading…</p>
              </div>
            ) : (
              reports.map((r) => (
                <ReportCard
                  key={r.id}
                  report={r}
                  selected={r.id === activeKey}
                  onClick={() => setActiveKey(r.id)}
                />
              ))
            )}
          </div>

          {/* ---- Right: detail panel ---- */}
          <div className="glass overflow-hidden rounded-[var(--radius-card)]">
            {active ? (
              <>
                {/* detail header */}
                <div className="flex flex-col gap-2 border-b border-[var(--line)] px-6 py-4">
                  <div className="flex items-center gap-3">
                    <span
                      className="readout text-[8.5px] rounded-xl border px-2 py-1"
                      style={{ color, borderColor: color }}
                    >
                      {active.category}
                    </span>
                    <span className="font-display font-semibold text-sm text-[var(--text)]">
                      {active.title}
                    </span>
                    {active.project && (
                      <span className="readout text-[9px] text-[var(--muted)]">{active.project}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    {active.agent && <AgentChip agent={active.agent} />}
                    {active.date && (
                      <span className="readout text-[9px] text-[var(--muted)]">{relativeTime(active.date)}</span>
                    )}
                  </div>
                  {active.goal && (
                    <p className="text-xs text-zinc-400">
                      <span className="readout text-[9px] uppercase tracking-wide text-[var(--muted)]">Goal </span>
                      {active.goal}
                    </p>
                  )}
                  {active.excerpt && (
                    <p className="text-xs text-[var(--muted)]">{active.excerpt}</p>
                  )}
                  {active.points && active.points.length > 0 && (
                    <ul className="list-disc pl-4 text-xs text-zinc-300">
                      {active.points.map((pt, i) => (
                        <li key={i}>{pt}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* detail body */}
                <div className="rise">
                  {active.kind === "log"      && <BriefBody body={active.body} />}
                  {active.kind === "markdown" && <RulingsBody body={active.body} />}
                  {active.kind === "json"     && <JsonTree body={active.body} />}
                  {active.kind === "text"     && <TextBody body={active.body} />}
                  {active.kind === "dispatch" && (
                    <DispatchHistoryBody body={active.body} onOpenTask={onNavigateToTasks} />
                  )}
                </div>
              </>
            ) : (
              <p className="readout px-5 py-8 text-[var(--muted)]">Loading…</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
