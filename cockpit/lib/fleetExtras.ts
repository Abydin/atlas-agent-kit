import { execFileClean } from "@/lib/childEnv";
import { listSessions, type SessionMeta } from "@/lib/bridge";
import { readRuntime } from "@/lib/model";

// t-312 Phase 2: shells + monitors - the other two things the user said the
// terminal shows him that the cockpit didn't ("if shells are running, if
// monitor is on"). Both are read-only presence checks, no new store.

const run = execFileClean;

/** tmux shells, EXCLUDING `atlas` - that session is the live human chat; this
 * module only ever reads (never attaches/kills/sends to it, per the hard
 * constraint on the `atlas` session). */
export async function listShells(): Promise<SessionMeta[]> {
  const sessions = await listSessions();
  return sessions.filter((s) => s.name !== "atlas");
}

export type MonitorState = "armed" | "escalate-only" | "idle" | "off";

export interface MonitorRow {
  label: string; // e.g. "reaper"
  loaded: boolean; // launchctl bootstrap present
  pid: number | null;
  state: MonitorState;
}

// The launchd agents the user's "is monitor on" question maps to - the
// closed-loop watchers, not the always-on services (stt/tts/cockpit - those
// already have their own Services panel via lib/services.ts).
const MONITOR_LABELS = [
  "com.atlas.reaper",
  "com.atlas.reconciler",
  "com.atlas.reconciler-apply",
  "com.atlas.unblock",
  "com.atlas.resume-parked",
] as const;

/**
 * Cross-reference the closed-loop watcher launchd agents against `launchctl
 * list` + config/runtime.json's unblock gates. A StartInterval agent shows PID
 * "-" between ticks - that still counts as loaded/armed; only ABSENCE from
 * `launchctl list` means "off". com.atlas.unblock gets a finer-grained state:
 * armed (auto-answers), escalate-only (detects + notifies, never auto-answers),
 * or idle (loaded but the master switch is off) - the two independent gates
 * documented in config/runtime.json's _comment (unblock_enabled, unblock_auto_answer).
 */
export async function getMonitorRows(): Promise<MonitorRow[]> {
  const loaded: Map<string, { pid: number | null }> = new Map();
  try {
    const { stdout } = await run("/bin/launchctl", ["list"], { timeout: 4000 });
    for (const line of stdout.split("\n")) {
      if (!line.includes("com.atlas")) continue;
      const parts = line.trim().split(/\s+/);
      if (parts.length < 3) continue;
      const [rawPid, , label] = parts;
      if (!(MONITOR_LABELS as readonly string[]).includes(label)) continue;
      loaded.set(label, { pid: rawPid === "-" ? null : parseInt(rawPid, 10) });
    }
  } catch {
    // launchctl unavailable - every row reports not-loaded below
  }

  const runtime = readRuntime();

  return MONITOR_LABELS.map((label) => {
    const row = loaded.get(label);
    const labelShort = label.replace(/^com\.atlas\./, "");
    if (!row) return { label: labelShort, loaded: false, pid: null, state: "off" as const };

    let state: MonitorState = "armed";
    if (label === "com.atlas.unblock") {
      const enabled = runtime.unblock_enabled === true;
      const autoAnswer = runtime.unblock_auto_answer === true;
      state = !enabled ? "idle" : autoAnswer ? "armed" : "escalate-only";
    }
    return { label: labelShort, loaded: true, pid: row.pid, state };
  });
}
