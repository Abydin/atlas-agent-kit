import { execFileClean } from "@/lib/childEnv";
import { stableEventId } from "@/lib/feedTime";
import { listSessions, agentNameFromSession, agentColorFor, capturePane as bridgeCapturePane } from "@/lib/bridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const run = execFileClean;
const TMUX = process.env.TMUX_BIN || "/opt/homebrew/bin/tmux";

interface FeedEvent {
  id: string;
  agent: string;
  agentColor: string;
  session: string;
  role: "user" | "agent";
  text: string;
  busy: boolean;
  ts: string;
  file?: string;
  fileOp?: string;
  filePreview?: string;
}

async function capturePane(session: string, lines = 200): Promise<string> {
  return bridgeCapturePane(lines, session);
}

function isBusy(pane: string): boolean {
  const tail = pane.trimEnd().split("\n").slice(-4).join("\n");
  return /✻|esc to interrupt/i.test(tail);
}

// Matches tool calls: ⏺ Read(path), ⏺ Edit(path), ⏺ Write(path), ⏺ Bash(cmd)
const TOOL_RE = /^⏺\s+(Read|Edit|Write|Grep|Glob|Bash|TodoWrite|TodoRead)\((.+?)\)/;

// Returns events with a `_seq` field (0-based position in scrollback) so callers
// can spread timestamps across the session's real activity window.
function parseEvents(pane: string, agentName: string, session: string): (FeedEvent & { _seq: number })[] {
  const events: (FeedEvent & { _seq: number })[] = [];
  const busy = isBusy(pane);
  const lines = pane.split("\n");
  let cur: (FeedEvent & { _seq: number }) | null = null;
  let previewBuf: string[] = [];
  let capturingPreview = false;

  for (const raw of lines) {
    const t = raw.trim();
    if (!t) {
      capturingPreview = false;
      continue;
    }

    if (t.startsWith("❯")) {
      const text = t.replace(/^❯\s*/, "").trim();
      capturingPreview = false;
      cur = null;
      if (text && !text.startsWith("/")) {
        events.push({
          id: stableEventId(session, "user", text),
          agent: agentName,
          agentColor: agentColorFor(agentName),
          session,
          role: "user",
          text,
          busy: false,
          ts: "",
          _seq: events.length,
        });
      }
    } else if (t.startsWith("⏺")) {
      capturingPreview = false;
      previewBuf = [];
      const toolMatch = t.match(TOOL_RE);
      const text = t.replace(/^⏺\s*/, "").trim();

      cur = {
        id: "", // finalized after text is fully assembled (below)
        agent: agentName,
        agentColor: agentColorFor(agentName),
        session,
        role: "agent",
        text,
        busy,
        ts: "",
        _seq: events.length,
      };

      if (toolMatch) {
        const op = toolMatch[1];
        const arg = toolMatch[2];
        if (op === "Read" || op === "Edit" || op === "Write") {
          // strip leading path prefix noise, keep last 3 segments
          const parts = arg.replace(/^\/[^/]+\/[^/]+\/[^/]+\//, "").replace(/^\//, "");
          cur.file = parts.length > 60 ? "…" + parts.slice(-57) : parts;
          cur.fileOp = op.toLowerCase();
          capturingPreview = true;
        } else if (op === "Bash") {
          cur.fileOp = "bash";
        }
      }

      events.push(cur);
    } else if (capturingPreview && cur && previewBuf.length < 6) {
      // collect up to 6 lines of preview after a file tool call
      if (!t.startsWith("✻") && !t.startsWith("·") && !t.startsWith("⎿")) {
        previewBuf.push(t);
        cur.filePreview = previewBuf.join("\n");
      }
    } else if (cur?.role === "agent" && !capturingPreview && !t.startsWith("✻") && !t.startsWith("·")) {
      cur.text += " " + t;
    }
  }

  // Finalize content-based stable ids now that each event's text is complete.
  for (const e of events) {
    if (e.role === "agent") e.id = stableEventId(session, "agent", e.text);
  }

  // keep last 6 events per session so no one agent floods the merged feed
  return events.slice(-6);
}

// First-seen timestamps keyed by stable event id. Module scope persists across
// requests in the Node runtime (intended) and is pruned each scan to ids still
// present, so it cannot grow unbounded.
const firstSeen = new Map<string, string>();

export async function GET() {
  const sessionMetas = await listSessions();
  const sessionNames = sessionMetas.map((s) => s.name);

  // Collect events from all sessions in parallel
  const results = await Promise.allSettled(
    sessionMetas.map(async (meta) => {
      const pane = await capturePane(meta.name, 300);
      const agentName = agentNameFromSession(meta.name);
      return { meta, events: parseEvents(pane, agentName, meta.name) };
    })
  );

  // Flatten and deduplicate by stable id. Assign real timestamps based on
  // session creation/activity window so events sort chronologically across agents.
  const allEvents: FeedEvent[] = [];
  const dedup = new Set<string>();

  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    const { meta, events } = r.value;

    // Spread events across the session's real time window.
    // If session has no meaningful window (created == activity), use a 60s spread.
    const createdMs = meta.created * 1000;
    const activityMs = meta.activity * 1000;
    const windowMs = Math.max(activityMs - createdMs, 60_000);
    const n = events.length;

    for (const e of events) {
      if (dedup.has(e.id)) continue;
      dedup.add(e.id);

      // Use the event's scrollback position (_seq relative to all events in this
      // session before slicing) to place it in the time window.
      const fraction = n > 1 ? e._seq / (n + 5) : 0.9; // recent bias
      const eventMs = createdMs + windowMs * fraction;
      const derivedTs = new Date(eventMs).toISOString();

      // firstSeen: prefer the derived real timestamp over "nowIso" for events
      // seen for the first time, so the feed sorts correctly even after restart.
      const existing = firstSeen.get(e.id);
      const ts = existing ?? derivedTs;
      if (!existing) firstSeen.set(e.id, ts);

      const { _seq: _removed, ...clean } = e;
      allEvents.push({ ...clean, ts });
    }
  }

  // Prune firstSeen to ids still present in this scan.
  const seen = new Set(allEvents.map((e) => e.id));
  for (const id of firstSeen.keys()) {
    if (!seen.has(id)) firstSeen.delete(id);
  }

  // Sort chronologically so the newest events are last (UI scrolls to bottom).
  allEvents.sort((a, b) => a.ts.localeCompare(b.ts));

  // Mark the last event from any busy session
  const busySessions = new Set(
    allEvents.filter((e) => e.busy && e.role === "agent").map((e) => e.session)
  );

  return Response.json({
    events: allEvents.slice(-40), // last 40 across all sessions
    activeSessions: sessionNames.length,
    busySessions: busySessions.size,
    busy: busySessions.size > 0,
    sessions: sessionNames,
  });
}
