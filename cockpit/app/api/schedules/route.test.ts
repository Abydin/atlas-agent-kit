import { describe, it, expect } from "vitest";
import { filterScheduled, nextFireISO, type PlistData } from "./logic";

// ---------------------------------------------------------------------------
// filterScheduled
// ---------------------------------------------------------------------------

describe("filterScheduled", () => {
  const MORNINGBRIEF: PlistData = {
    label: "com.atlas.morningbrief",
    startCalendarInterval: { Hour: 7, Minute: 0 },
    startInterval: undefined,
    runAtLoad: undefined,
    keepAlive: undefined,
  };

  const CODEGRAPH_SYNC: PlistData = {
    label: "com.atlas.codegraph-sync",
    startCalendarInterval: undefined,
    startInterval: 300,
    runAtLoad: true,
    keepAlive: undefined,
  };

  const COCKPIT: PlistData = {
    label: "com.atlas.cockpit",
    startCalendarInterval: undefined,
    startInterval: undefined,
    runAtLoad: true,
    keepAlive: true,
  };

  const TTY: PlistData = {
    label: "com.atlas.tts",
    startCalendarInterval: undefined,
    startInterval: undefined,
    runAtLoad: true,
    keepAlive: true,
  };

  it("keeps only jobs with StartCalendarInterval or StartInterval", () => {
    const result = filterScheduled([MORNINGBRIEF, CODEGRAPH_SYNC, COCKPIT, TTY]);
    expect(result).toHaveLength(2);
    expect(result.map((r) => r.label)).toEqual(["com.atlas.morningbrief", "com.atlas.codegraph-sync"]);
  });

  it("returns empty array when no scheduled jobs exist", () => {
    expect(filterScheduled([COCKPIT, TTY])).toHaveLength(0);
  });

  it("includes a job that has StartInterval only", () => {
    const result = filterScheduled([CODEGRAPH_SYNC]);
    expect(result).toHaveLength(1);
    expect(result[0].label).toBe("com.atlas.codegraph-sync");
  });

  it("includes a job that has StartCalendarInterval only", () => {
    const result = filterScheduled([MORNINGBRIEF]);
    expect(result).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// nextFireISO - StartCalendarInterval jobs
// ---------------------------------------------------------------------------

describe("nextFireISO", () => {
  it("returns today's fire time when now is before the scheduled time", () => {
    // 06:30 - before 07:00 daily
    const now = new Date("2026-06-25T06:30:00.000Z");
    // localise: treat hour/minute as local - we'll call with same timezone assumption
    const sci = { Hour: 7, Minute: 0 };
    const iso = nextFireISO(sci, now);
    const result = new Date(iso);
    expect(result > now).toBe(true);
    // result should be on same calendar date (UTC) or tomorrow - not more than 24h away
    const diff = result.getTime() - now.getTime();
    expect(diff).toBeLessThan(24 * 60 * 60 * 1000);
  });

  it("rolls to tomorrow when now is after the scheduled time", () => {
    // 08:00 - after 07:00 daily
    const now = new Date("2026-06-25T08:00:00.000Z");
    const sci = { Hour: 7, Minute: 0 };
    const iso = nextFireISO(sci, now);
    const result = new Date(iso);
    expect(result > now).toBe(true);
    // must be within 24h window
    const diff = result.getTime() - now.getTime();
    expect(diff).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    expect(diff).toBeGreaterThan(0);
  });

  it("handles array form of StartCalendarInterval (picks soonest)", () => {
    const now = new Date("2026-06-25T06:00:00.000Z");
    // Two firing times: 07:00 and 09:00 - soonest is 07:00
    const sci = [{ Hour: 9, Minute: 0 }, { Hour: 7, Minute: 0 }];
    const iso = nextFireISO(sci, now);
    const result = new Date(iso);
    // Should be the 07:00 slot (exactly 1h away), not the 09:00 slot (3h away)
    const diff07 = result.getTime() - now.getTime();
    expect(diff07).toBeLessThan(3 * 60 * 60 * 1000); // 07:00 is 1h away; 09:00 would be 3h
  });
});
