import { spawnSync } from "node:child_process";
import { childEnv } from "@/lib/childEnv";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { filterScheduled, nextFireISO, type PlistData, type SciEntry } from "./logic";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LAUNCH_AGENTS_DIR = join(process.env.HOME || "", "Library", "LaunchAgents");

// ---------------------------------------------------------------------------
// Types for the API response
// ---------------------------------------------------------------------------

export interface ScheduledJob {
  label: string;
  // "calendar" = fires at a fixed time of day (StartCalendarInterval)
  // "interval" = fires every N seconds (StartInterval)
  type: "calendar" | "interval";
  // calendar: ISO timestamp of next fire
  nextFire?: string;
  // interval: human-readable recurrence (e.g. "every 5m")
  recurrence?: string;
  // schedule display string, e.g. "daily 07:00" or "every 5m"
  scheduleLabel: string;
  pid: string | null;
  lastExitCode: number | null;
  loaded: boolean;
}

// ---------------------------------------------------------------------------
// Parse launchd plists
// ---------------------------------------------------------------------------

function readPlistJson(filePath: string): Record<string, unknown> {
  try {
    const result = spawnSync("plutil", ["-convert", "json", "-o", "-", filePath], {
      encoding: "utf-8",
      env: childEnv(),
    });
    if (result.stdout) return JSON.parse(result.stdout) as Record<string, unknown>;
  } catch {
    /* skip unparseable plist */
  }
  return {};
}

function parsePlists(now: Date): ScheduledJob[] {
  // Enumerate com.atlas.* plist files
  let files: string[] = [];
  try {
    files = readdirSync(LAUNCH_AGENTS_DIR)
      .filter((f) => f.startsWith("com.atlas.") && f.endsWith(".plist"))
      .map((f) => join(LAUNCH_AGENTS_DIR, f));
  } catch {
    files = [];
  }

  // Get loaded-service status: PID  ExitCode  Label (tab-separated)
  const launchctlMap: Record<string, { pid: string | null; exitCode: number | null }> = {};
  try {
    const result = spawnSync("launchctl", ["list"], { encoding: "utf-8", env: childEnv() });
    for (const line of (result.stdout ?? "").split("\n")) {
      if (!line.includes("com.atlas.")) continue;
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      const [pid, code, label] = parts;
      launchctlMap[label.trim()] = {
        pid: pid.trim() === "-" ? null : pid.trim(),
        exitCode: code.trim() === "-" ? null : Number(code.trim()),
      };
    }
  } catch {
    /* launchctl unavailable */
  }

  // Parse each plist into PlistData
  const allPlists: PlistData[] = [];
  for (const filePath of files) {
    if (!existsSync(filePath)) continue;
    const plist = readPlistJson(filePath);
    const label =
      (plist["Label"] as string | undefined) ??
      filePath.split("/").pop()?.replace(".plist", "") ??
      "unknown";

    const sci = plist["StartCalendarInterval"] as SciEntry | SciEntry[] | undefined;
    const interval = plist["StartInterval"] as number | undefined;

    allPlists.push({
      label,
      startCalendarInterval: sci,
      startInterval: typeof interval === "number" ? interval : undefined,
      runAtLoad: plist["RunAtLoad"] as boolean | undefined,
      keepAlive: plist["KeepAlive"] as boolean | undefined,
    });
  }

  // Filter to only scheduled jobs (not persistent daemons)
  const scheduled = filterScheduled(allPlists);

  return scheduled.map((p): ScheduledJob => {
    const lc = launchctlMap[p.label];

    if (p.startCalendarInterval !== undefined) {
      const hh =
        Array.isArray(p.startCalendarInterval)
          ? String(p.startCalendarInterval[0]?.Hour ?? 0).padStart(2, "0")
          : String(p.startCalendarInterval.Hour ?? 0).padStart(2, "0");
      const mm =
        Array.isArray(p.startCalendarInterval)
          ? String(p.startCalendarInterval[0]?.Minute ?? 0).padStart(2, "0")
          : String(p.startCalendarInterval.Minute ?? 0).padStart(2, "0");

      return {
        label: p.label,
        type: "calendar",
        nextFire: nextFireISO(p.startCalendarInterval, now),
        scheduleLabel: `daily ${hh}:${mm}`,
        pid: lc?.pid ?? null,
        lastExitCode: lc?.exitCode ?? null,
        loaded: p.label in launchctlMap,
      };
    }

    // StartInterval - show recurrence only (no predictable next-fire without last-run info)
    const secs = p.startInterval!;
    const recurrence =
      secs % 3600 === 0
        ? `every ${secs / 3600}h`
        : secs % 60 === 0
          ? `every ${secs / 60}m`
          : `every ${secs}s`;

    return {
      label: p.label,
      type: "interval",
      recurrence,
      scheduleLabel: recurrence,
      pid: lc?.pid ?? null,
      lastExitCode: lc?.exitCode ?? null,
      loaded: p.label in launchctlMap,
    };
  });
}

// ---------------------------------------------------------------------------
// Route handler
// ---------------------------------------------------------------------------

export async function GET() {
  const now = new Date();
  const jobs = parsePlists(now);
  return Response.json({ jobs, generatedAt: now.toISOString() });
}
