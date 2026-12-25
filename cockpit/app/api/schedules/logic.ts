// Pure, I/O-free logic for the /api/schedules route.
// All node:fs / spawnSync calls live in route.ts - only these functions are tested.

export interface SciEntry {
  Hour?: number;
  Minute?: number;
}

export interface PlistData {
  label: string;
  startCalendarInterval: SciEntry | SciEntry[] | undefined;
  startInterval: number | undefined;
  runAtLoad: boolean | undefined;
  keepAlive: boolean | undefined;
}

// A job is "scheduled" (i.e. belongs in Schedules, not Config) iff it has
// StartCalendarInterval or StartInterval.  RunAtLoad/KeepAlive-only jobs are
// persistent daemons - they live in Config.
export function filterScheduled(plists: PlistData[]): PlistData[] {
  return plists.filter(
    (p) => p.startCalendarInterval !== undefined || p.startInterval !== undefined
  );
}

// Given a StartCalendarInterval value (single or array) and the current time,
// return the ISO timestamp of the next fire.  The time is computed in the local
// timezone (matching how launchd fires).  For array form, we pick the soonest.
export function nextFireISO(
  sci: SciEntry | SciEntry[],
  now: Date
): string {
  const entries: SciEntry[] = Array.isArray(sci) ? sci : [sci];

  let soonest: Date | null = null;

  for (const entry of entries) {
    const hour = entry.Hour ?? 0;
    const minute = entry.Minute ?? 0;

    // Build a candidate in local time for today
    const candidate = new Date(now);
    candidate.setHours(hour, minute, 0, 0);

    // If the time has already passed today, roll to tomorrow
    if (candidate <= now) {
      candidate.setDate(candidate.getDate() + 1);
    }

    if (soonest === null || candidate < soonest) {
      soonest = candidate;
    }
  }

  // soonest is always set (entries guaranteed non-empty)
  return soonest!.toISOString();
}
