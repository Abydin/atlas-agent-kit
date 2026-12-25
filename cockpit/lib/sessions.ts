import { listSessions } from "@/lib/bridge";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";
import { paths } from "@/lib/paths";

export type SessionKind = "atlas" | "agent" | "roundtable" | "research" | "dispatch";
export type SessionStatus = "live" | "idle" | "reaped";
export interface SessionRecord {
  id: string; kind: SessionKind; label: string; tmuxName: string | null;
  status: SessionStatus; mode: "watch" | "interactive"; taskId?: string;
  createdAt: number; lastActivity: number;
}
interface Store { sessions: SessionRecord[] }

function read(): Store { return readJsonStore<Store>(paths.sessions, { sessions: [] }); }
function write(s: Store): void { writeJsonAtomic(paths.sessions, s); }

function kindForName(name: string): SessionKind {
  if (name === "atlas") return "atlas";
  if (name === "roundtable") return "roundtable";
  if (name.startsWith("research-")) return "research";
  return "agent";
}
// GUARD D: tmux is machine-global; only adopt names matching a known cockpit prefix,
// never a foreign personal tmux session (e.g. "dev", "work", "main").
function isAdoptableName(name: string): boolean {
  return name === "atlas" || name === "roundtable" || name.startsWith("agent-") || name.startsWith("research-");
}
function labelForName(name: string): string {
  if (name === "atlas") return "Atlas";
  if (name === "roundtable") return "Round Table";
  if (name.startsWith("agent-")) return name.slice(6).replace(/^\w/, (c) => c.toUpperCase());
  return name;
}

export function registerSession(rec: Omit<SessionRecord, "status" | "lastActivity" | "createdAt"> & { createdAt?: number; lastActivity?: number }): void {
  const s = read();
  const now = Date.now(); // default for unstamped timestamps; never leak epoch-0 into prod
  const existing = s.sessions.find((x) => x.id === rec.id);
  const merged: SessionRecord = {
    ...rec, status: "live",
    createdAt: existing?.createdAt ?? rec.createdAt ?? now,
    lastActivity: rec.lastActivity ?? existing?.lastActivity ?? now,
  };
  s.sessions = [merged, ...s.sessions.filter((x) => x.id !== rec.id)];
  write(s);
}

export function touchSession(id: string, ts?: number): void {
  const s = read();
  const rec = s.sessions.find((x) => x.id === id);
  if (rec) { rec.lastActivity = ts ?? Date.now(); rec.status = "live"; write(s); }
}

export function reapSession(id: string): void {
  const s = read();
  const rec = s.sessions.find((x) => x.id === id);
  if (rec) { rec.status = "reaped"; write(s); }
}

export async function listReconciled(): Promise<SessionRecord[]> {
  const s = read();
  const live = await listSessions();
  const liveNames = new Set(live.map((l) => l.name));
  const byId = new Map(s.sessions.map((r) => [r.id, { ...r }]));

  // adopt live tmux sessions that have no record (GUARD D: cockpit-prefixed names only)
  for (const l of live) {
    if (!isAdoptableName(l.name)) continue;
    if (!byId.has(l.name)) {
      byId.set(l.name, {
        id: l.name, kind: kindForName(l.name), label: labelForName(l.name),
        tmuxName: l.name, status: "live", mode: "watch",
        // FIX A: tmux created/activity are epoch SECONDS; registry is milliseconds
        // everywhere else (registerSession uses Date.now()). Convert on adoption so
        // a reaper computing Date.now() - lastActivity never sees a fake ~50yr idle.
        createdAt: l.created * 1000, lastActivity: l.activity * 1000,
      });
    }
  }
  // reconcile stored records against tmux liveness
  const liveByName = new Map(live.map((l) => [l.name, l]));
  const tmuxEmpty = live.length === 0;
  for (const rec of byId.values()) {
    if (rec.kind === "dispatch" || rec.tmuxName === null) continue; // dispatch liveness is caller-managed
    const isLive = liveNames.has(rec.tmuxName);
    if (isLive) {
      // FIX B: refresh a matched-live record's lastActivity from real tmux activity
      // (millis, max) so an actively-used warm session is never idle-killed for
      // carrying a stale register-time lastActivity.
      const actMs = (liveByName.get(rec.tmuxName)?.activity ?? 0) * 1000;
      if (actMs > rec.lastActivity) rec.lastActivity = actMs;
    }
    if (rec.kind === "atlas") continue; // GUARD A: atlas is never reaped
    if (tmuxEmpty) continue; // GUARD B: empty/failed probe, don't mass-reap on a transient tmux hiccup
    rec.status = isLive ? "live" : "reaped";
  }
  return [...byId.values()];
}

const IDLE_REAP_MS = (Number(process.env.IDLE_REAP_MINUTES) || 90) * 60_000;

/** Idle reaper: kills agent/roundtable/research sessions past IDLE_REAP_MINUTES of
 * real tmux inactivity (see FIX B). Never touches atlas or dispatch records, never
 * a reaped/tmuxName-less record, never an interactive-mode session, and never
 * anything in `protect` (PROTECTED_SESSIONS plus REAP_PROTECTED env additions,
 * e.g. agent-hermes).
 *
 * Probe-fresh by construction: derives the current live set from listSessions()
 * itself (not stored status) and no-ops entirely on an empty/failed probe, so a
 * transient tmux hiccup can never mass-reap warm sessions. A record is only ever
 * reaped if it is confirmed live in THIS probe. The kill callback must return
 * whether the kill actually happened (closeSession's `closed`) so a refused kill
 * never marks the record reaped. */
export async function reapIdle(
  now: number,
  kill: (name: string) => Promise<boolean>,
  protect?: Set<string>,
): Promise<string[]> {
  const live = await listSessions();
  if (live.length === 0) return []; // empty/failed probe -> reap nothing
  const liveNames = new Set(live.map((l) => l.name));
  const reaped: string[] = [];
  for (const rec of await listReconciled()) {
    if (rec.kind === "atlas" || rec.kind === "dispatch" || rec.status === "reaped" || !rec.tmuxName) continue;
    if (rec.mode === "interactive") continue; // never idle-reap an interactive session
    if (protect && protect.has(rec.tmuxName)) continue;
    if (!liveNames.has(rec.tmuxName)) continue; // only reap a session confirmed live in THIS probe
    if (now - rec.lastActivity > IDLE_REAP_MS) {
      const closed = await kill(rec.tmuxName);
      if (closed) {
        reapSession(rec.id);
        reaped.push(rec.id);
      }
    }
  }
  return reaped;
}
