import { closeSync, openSync, readSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describeAgentRoute } from "@/lib/modelRouting";
import { readDispatchHistory } from "@/lib/dispatchHistory";

// t-312: derives live Path-B (harness Agent-tool subagent) activity by JOINING
// three read-only sources - never a new persisted store (single-writer invariant,
// lib/ledger.ts:16-19):
//   1. presence + timing - ~/.claude/projects/<home>/<session>/subagents/agent-*.meta.json
//      sidecars + their .jsonl transcripts (auto-written by the harness, zero agent
//      cooperation required)
//   2. completion - the PARENT session transcript's tool_result blocks, matched by
//      toolUseId. This is the PRIMARY "done" signal (works even for an agent that never
//      calls ledger_append.py).
//   3. status/enrichment - logs/dispatch_ledger.jsonl (CLOSE records), matched by
//      (agent, taskId). Backstop only.

const PROJECTS = path.join(process.env.HOME || "", ".claude", "projects");
// the interactive `atlas` tmux session runs claude in $HOME → this project dir,
// so agents Atlas dispatches land under <HOME_PROJECT>/<session>/subagents/.
const HOME_PROJECT = path.join(PROJECTS, "-home-user");

// A session's subagents/ dir counts as "recent" (part of the live union) if it was
// touched within this window. Bounds how many parent transcripts we ever tail.
const SESSION_WINDOW_MS = 15 * 60 * 1000;
// t-312 follow-up: the session-level window above decides which TRANSCRIPTS we
// read (a long-lived `atlas` session is constantly appended, so it always
// qualifies) - it must NOT decide which AGENTS surface. Without a separate
// per-agent gate, every historical subagent a long-lived session ever spawned
// (87 in the field test - 76 stalled ghosts, 11 stale "done"s) leaks into the
// "live fleet" response. This is the per-agent visibility window: a settled
// (done/failed) agent only stays visible for this long after its own lastTs.
const AGENT_VISIBLE_WINDOW_MS = 15 * 60 * 1000;
// No transcript activity and no tool_result/ledger-CLOSE for this long => stalled.
const STALL_MS = 90 * 1000;
// tool_use activity within this window counts as "live" (pulsing / running).
const LIVE_MS = 30 * 1000;
// How much of a parent transcript's tail to read the FIRST time we ever see it -
// bounds the one-time cost on a 40MB+ file. Every poll after that only reads the
// bytes appended since the last scan.
const INITIAL_TAIL_BYTES = 5_000_000;

export type AgentActivityStatus = "dispatched" | "running" | "done" | "failed" | "stalled";

export type AgentActivity = {
  agentId: string;
  agent: string; // agentType from the meta sidecar
  taskId: string | null; // parsed "t-NNN" prefix from description, or null
  task: string; // description with the taskId prefix stripped
  model: string;
  status: AgentActivityStatus;
  toolCount: number;
  durationS: number;
  hotness: number; // tool_use events per second over the subtree's span
  lastTs: string;
  live: boolean; // active within the last 30s
  session: string; // the session dir this sidecar belongs to
};

/** Back-compat alias - components/FleetTree.tsx imports `Subagent`. */
export type Subagent = AgentActivity;

export type FleetTree = {
  session: string | null;
  updatedAt: string | null;
  agents: AgentActivity[];
};

export function scanTranscript(file: string): { tools: number; first: number; last: number } {
  let tools = 0;
  let first = 0;
  let last = 0;
  let raw = "";
  try {
    raw = readFileSync(file, "utf-8");
  } catch {
    return { tools: 0, first: 0, last: 0 };
  }
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = typeof d.timestamp === "string" ? Date.parse(d.timestamp) : 0;
    if (ts) {
      if (!first) first = ts;
      last = ts;
    }
    const m = d.message as { content?: unknown } | undefined;
    const c = m && typeof m === "object" ? m.content : null;
    if (Array.isArray(c)) {
      for (const b of c) {
        if (b && typeof b === "object" && (b as { type?: string }).type === "tool_use") tools++;
      }
    }
  }
  return { tools, first, last };
}

/** taskId prefix parser: "t-312 · goal", "t-312 goal", "t-312: goal", or bare "goal". */
const TASK_ID_RE = /^\s*(t-[A-Za-z0-9_-]+?)(?:\s*[·:]\s*|\s+)(.*)$/;

export function parseTaskId(description: string): { taskId: string | null; task: string } {
  const m = TASK_ID_RE.exec(description);
  if (m && m[2]) return { taskId: m[1], task: m[2] };
  return { taskId: null, task: description };
}

export type NotificationStatus = "completed" | "failed" | "killed";

/**
 * Incremental byte-offset + agentId->notification-status cache per parent
 * transcript. Module-scope so it survives across polls in the long-running
 * Next.js server process (mirrors the `firstSeen` pattern in
 * app/api/feed/route.ts) - this is what keeps repeated polling of a 40MB+
 * transcript cheap: after the first scan, each poll only reads the bytes
 * appended since the last one.
 */
const transcriptCursor = new Map<
  string,
  { offset: number; statusByAgentId: Map<string, NotificationStatus> }
>();

/** Test-only: clear the module-scope tailing cache between test cases. */
export function __resetAgentActivityCacheForTests() {
  transcriptCursor.clear();
}

// CORRECTION vs the original design doc: the harness does NOT put the real
// completion signal in a second tool_result matching the dispatch's toolUseId.
// A background Agent-tool dispatch (the default) resolves its tool_result
// IMMEDIATELY with an "async_launched" acknowledgement - confirmed empirically
// against this session's own live transcript (t-312's own dispatch showed a
// tool_result 5s after launch while still running 10+ minutes later). The real
// completion signal is a `<task-notification>` block - emitted as a
// `queue-operation` (content: string) or `attachment` (attachment.prompt:
// string) event - keyed by `<task-id>` (== the sidecar's agentId, NOT the
// dispatch toolUseId) with `<status>completed|failed|killed</status>`. A task
// can notify more than once (e.g. after a SendMessage resume), so later
// matches overwrite earlier ones for the same agentId.
const NOTIFICATION_RE =
  /<task-notification>[\s\S]*?<task-id>(.*?)<\/task-id>[\s\S]*?<status>(.*?)<\/status>[\s\S]*?<\/task-notification>/g;

function extractNotifications(text: string, into: Map<string, NotificationStatus>) {
  NOTIFICATION_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NOTIFICATION_RE.exec(text))) {
    const [, agentId, status] = m;
    if (status === "completed" || status === "failed" || status === "killed") {
      into.set(agentId, status);
    }
  }
}

/**
 * Scan a parent session transcript for task-notification completions and
 * return the accumulated agentId -> status map. Only reads new bytes since the
 * last call for this file (or the last INITIAL_TAIL_BYTES on first sight) -
 * never a full read.
 */
function scanParentCompletions(transcriptPath: string): Map<string, NotificationStatus> {
  let cur = transcriptCursor.get(transcriptPath);
  let size: number;
  try {
    size = statSync(transcriptPath).size;
  } catch {
    return cur?.statusByAgentId ?? new Map();
  }

  if (!cur) {
    cur = { offset: Math.max(0, size - INITIAL_TAIL_BYTES), statusByAgentId: new Map() };
    transcriptCursor.set(transcriptPath, cur);
  }
  if (size < cur.offset) {
    // file shrank/rotated - resync from scratch (rare; transcripts only grow).
    cur.offset = Math.max(0, size - INITIAL_TAIL_BYTES);
  }
  if (size <= cur.offset) return cur.statusByAgentId;

  const toRead = size - cur.offset;
  let fd: number;
  try {
    fd = openSync(transcriptPath, "r");
  } catch {
    return cur.statusByAgentId;
  }
  try {
    const buf = Buffer.alloc(toRead);
    const bytesRead = readSync(fd, buf, 0, toRead, cur.offset);
    const chunk = buf.toString("utf-8", 0, bytesRead);
    const lines = chunk.split("\n");
    // The last "line" may be a partial write mid-flush - don't consume it, and
    // don't advance the offset past it; re-read it (plus whatever follows) next poll.
    const complete = lines.slice(0, -1);
    let consumedBytes = 0;
    for (const line of complete) {
      consumedBytes += Buffer.byteLength(line, "utf-8") + 1; // +1 for the newline
      if (!line.trim() || !line.includes("<task-notification>")) continue;
      extractNotifications(line, cur.statusByAgentId);
    }
    cur.offset += consumedBytes;
  } finally {
    closeSync(fd);
  }
  return cur.statusByAgentId;
}

/**
 * Sessions whose subagents/ dir shows recent activity (union, not "pick one").
 * IMPORTANT: a directory's own mtime only bumps when an entry is ADDED/REMOVED
 * (a new agent dispatched) - appending to an existing agent's .jsonl transcript
 * does NOT touch the directory mtime. Verified empirically: a currently-running
 * dispatch's subagents/ dir mtime was frozen from its last NEW dispatch while its
 * own transcript file mtime kept advancing every few seconds. So "touched" has to
 * mean max(dir mtime, every file's mtime inside it), or a long-running session
 * with no fresh sub-dispatch in the last 15 min would silently drop out of the
 * union mid-flight.
 */
function recentSessionDirs(nowMs: number): { dir: string; mtime: number }[] {
  let dirs: string[] = [];
  try {
    dirs = readdirSync(HOME_PROJECT);
  } catch {
    return [];
  }
  const out: { dir: string; mtime: number }[] = [];
  for (const d of dirs) {
    const sub = path.join(HOME_PROJECT, d, "subagents");
    let freshest: number;
    try {
      freshest = statSync(sub).mtimeMs;
    } catch {
      continue; // no subagents dir for this session
    }
    let files: string[] = [];
    try {
      files = readdirSync(sub);
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const fm = statSync(path.join(sub, f)).mtimeMs;
        if (fm > freshest) freshest = fm;
      } catch {
        /* file vanished mid-scan - ignore */
      }
    }
    if (nowMs - freshest < SESSION_WINDOW_MS) out.push({ dir: d, mtime: freshest });
  }
  return out;
}

/** Latest ledger CLOSE (done|failed|blocked) record for a (agent, taskId) pair, or null. */
function ledgerCloseFor(agent: string, taskId: string | null): { status: string; ts: string } | null {
  if (!taskId) return null;
  const { entries } = readDispatchHistory();
  // entries are newest-first already
  const hit = entries.find(
    (e) => e.agent.toLowerCase() === agent.toLowerCase() && e.taskId === taskId && e.status !== "open",
  );
  return hit ? { status: hit.status, ts: hit.ts } : null;
}

/** Reconstruct live Path-B agent-dispatch activity by joining sidecars + transcripts + ledger. */
export function buildAgentActivity(nowMs: number): FleetTree {
  const sessions = recentSessionDirs(nowMs);
  if (sessions.length === 0) return { session: null, updatedAt: null, agents: [] };

  const agents: AgentActivity[] = [];
  for (const { dir } of sessions) {
    const subDir = path.join(HOME_PROJECT, dir, "subagents");
    const parentTranscript = path.join(HOME_PROJECT, `${dir}.jsonl`);
    let metas: string[] = [];
    try {
      metas = readdirSync(subDir).filter((f) => f.endsWith(".meta.json"));
    } catch {
      continue;
    }
    if (metas.length === 0) continue;

    const notifications = scanParentCompletions(parentTranscript);

    for (const mf of metas) {
      const agentId = mf.replace(".meta.json", "").replace(/^agent-/, "");
      const metaPath = path.join(subDir, mf);
      let meta: { agentType?: string; description?: string; toolUseId?: string } = {};
      let dispatchedAtMs = nowMs;
      try {
        meta = JSON.parse(readFileSync(metaPath, "utf-8"));
        dispatchedAtMs = statSync(metaPath).mtimeMs; // sidecar write time == dispatch time
      } catch {
        continue; // unreadable meta - skip rather than render a broken row
      }
      const agent = meta.agentType || "?";
      const { taskId, task } = parseTaskId(meta.description || "");
      const { tools, first, last } = scanTranscript(path.join(subDir, mf.replace(".meta.json", ".jsonl")));
      const durationS = first && last ? Math.max((last - first) / 1000, 1) : 1;
      const live = last ? nowMs - last < LIVE_MS : false;

      const notified = notifications.get(agentId); // primary signal (task-notification by agentId)
      const close = ledgerCloseFor(agent, taskId); // backstop/enrichment (dispatch_ledger CLOSE record)

      let status: AgentActivityStatus;
      if (notified === "completed" || close?.status === "done") {
        status = "done";
      } else if (notified === "failed" || notified === "killed" || close?.status === "failed" || close?.status === "blocked") {
        status = "failed";
      } else {
        // idle clock: since last tool_use if any activity has happened yet,
        // otherwise since the sidecar itself was dispatched - NOT since epoch
        // (using nowMs as a fake "last" when there's no activity would make
        // every freshly-dispatched agent read as instantly stalled).
        const idleMs = nowMs - (last || dispatchedAtMs);
        if (idleMs > STALL_MS) status = "stalled";
        else if (tools === 0 && !last) status = "dispatched";
        else status = "running";
      }

      // Per-AGENT visibility gate - deliberately independent of the per-SESSION
      // recency gate above. A long-lived session (`atlas`) is constantly
      // appended to, so it always qualifies for transcript scanning; without
      // this second gate every historical subagent it ever spawned would leak
      // into the response (87 in the field test: 76 stalled + 11 stale "done").
      // Visible iff: currently live, OR still in flight (dispatched/running -
      // both are inherently recent by construction, bounded by STALL_MS above),
      // OR it settled (done/failed) within the last AGENT_VISIBLE_WINDOW_MS by
      // its own lastTs. "stalled" is deliberately NOT included - an old idle
      // ghost with no completion signal is exactly the noise this gate exists
      // to drop; a stalled task that's still worth surfacing will keep showing
      // as "running" until STALL_MS, then age out here like any other ghost.
      const settledRecently =
        (status === "done" || status === "failed") && nowMs - (last || dispatchedAtMs) < AGENT_VISIBLE_WINDOW_MS;
      const visible = live || status === "dispatched" || status === "running" || settledRecently;
      if (!visible) continue;

      agents.push({
        agentId,
        agent,
        taskId,
        task,
        model: describeAgentRoute(agent).effective.model || "?",
        status,
        toolCount: tools,
        durationS,
        hotness: tools / durationS,
        lastTs: last ? new Date(last).toISOString() : "",
        live,
        session: dir,
      });
    }
  }

  agents.sort((a, b) => Date.parse(b.lastTs || "0") - Date.parse(a.lastTs || "0"));
  const newest = sessions.reduce((a, b) => (b.mtime > a.mtime ? b : a));
  return { session: newest.dir, updatedAt: new Date(newest.mtime).toISOString(), agents };
}
