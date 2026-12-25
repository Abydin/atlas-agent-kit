"use client";
import { useEffect, useState } from "react";
import type { ScheduledJob } from "@/app/api/schedules/route";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface SchedulesData {
  jobs: ScheduledJob[];
  generatedAt: string;
}

// ---------------------------------------------------------------------------
// Countdown hook - ticks every second toward a target ISO timestamp
// ---------------------------------------------------------------------------

function useCountdownTo(isoTarget: string | undefined) {
  const [display, setDisplay] = useState("--:--:--");

  useEffect(() => {
    if (!isoTarget) {
      setDisplay("--:--:--");
      return;
    }
    const target = new Date(isoTarget).getTime();

    function tick() {
      const diff = target - Date.now();
      if (diff <= 0) {
        setDisplay("now");
        return;
      }
      const h = Math.floor(diff / 3_600_000);
      const m = Math.floor((diff % 3_600_000) / 60_000);
      const s = Math.floor((diff % 60_000) / 1_000);
      setDisplay(
        `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
      );
    }

    tick();
    const id = setInterval(tick, 1_000);
    return () => clearInterval(id);
  }, [isoTarget]);

  return display;
}

// ---------------------------------------------------------------------------
// Status pill
// ---------------------------------------------------------------------------

function StatusPill({ job }: { job: ScheduledJob }) {
  if (!job.loaded) {
    return (
      <span className="pill bg-zinc-800/60 text-zinc-500 border border-zinc-700/40">
        not loaded
      </span>
    );
  }
  if (job.pid !== null) {
    return (
      <span className="pill bg-[var(--accent-dim)] text-[var(--accent)] border border-[var(--accent)]/30">
        running
      </span>
    );
  }
  if (job.lastExitCode === 0 || job.lastExitCode === null) {
    return (
      <span className="pill bg-emerald-900/30 text-emerald-400 border border-emerald-500/30">
        ok
      </span>
    );
  }
  return (
    <span className="pill bg-red-900/30 text-red-400 border border-red-500/30">
      exit {job.lastExitCode}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Calendar job row - live countdown in the time slot
// ---------------------------------------------------------------------------

const CALENDAR_COLOR = "#52cdec"; // accent cyan
const INTERVAL_COLOR = "#5ad1a0"; // emerald

function CalendarJobRow({ job, delay }: { job: ScheduledJob; delay: number }) {
  const countdown = useCountdownTo(job.nextFire);
  return (
    <div
      className="rise flex items-center gap-3.5 rounded-xl border border-[var(--line)] bg-[var(--panel)] px-4 py-3"
      style={{
        borderLeft: `2px solid ${CALENDAR_COLOR}`,
        animationDelay: `${delay}ms`,
      }}
    >
      {/* time slot */}
      <span
        className="w-[68px] shrink-0 font-mono text-[11px] font-semibold tabular-nums"
        style={{ color: CALENDAR_COLOR }}
      >
        {countdown}
      </span>
      {/* kind badge */}
      <span
        className="readout shrink-0 rounded-[10px] border px-2 py-0.5 text-[8px]"
        style={{ color: CALENDAR_COLOR, borderColor: CALENDAR_COLOR }}
      >
        calendar
      </span>
      {/* label */}
      <div className="min-w-0 flex-1">
        <div className="truncate font-display text-[13px] font-semibold leading-snug text-[var(--text)]">
          {job.label}
        </div>
        <div className="readout mt-0.5 text-[var(--muted)]">{job.scheduleLabel}</div>
      </div>
      {/* status */}
      <StatusPill job={job} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Interval job row
// ---------------------------------------------------------------------------

function IntervalJobRow({ job, delay }: { job: ScheduledJob; delay: number }) {
  return (
    <div
      className="rise flex items-center gap-3.5 rounded-xl border border-[var(--line)] bg-[var(--panel)] px-4 py-3"
      style={{
        borderLeft: `2px solid ${INTERVAL_COLOR}`,
        animationDelay: `${delay}ms`,
      }}
    >
      {/* recurrence slot */}
      <span
        className="w-[68px] shrink-0 font-mono text-[11px] font-semibold"
        style={{ color: INTERVAL_COLOR }}
      >
        {job.recurrence ?? job.scheduleLabel}
      </span>
      {/* kind badge */}
      <span
        className="readout shrink-0 rounded-[10px] border px-2 py-0.5 text-[8px]"
        style={{ color: INTERVAL_COLOR, borderColor: INTERVAL_COLOR }}
      >
        interval
      </span>
      {/* label */}
      <div className="min-w-0 flex-1">
        <div className="truncate font-display text-[13px] font-semibold leading-snug text-[var(--text)]">
          {job.label}
        </div>
      </div>
      {/* status */}
      <StatusPill job={job} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Group section - label + rule divider + items
// ---------------------------------------------------------------------------

function JobGroup({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="section-head mb-3">
        <span className="section-title">{label}</span>
        <span className="rule" />
      </div>
      <div className="flex flex-col gap-2">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main view
// ---------------------------------------------------------------------------

export function SchedulesView() {
  const [data, setData] = useState<SchedulesData | null>(null);

  useEffect(() => {
    fetch("/api/schedules")
      .then((r) => r.json())
      .then((d) => setData(d as SchedulesData))
      .catch(() => setData(null));
  }, []);

  const calendarJobs = data?.jobs.filter((j) => j.type === "calendar") ?? [];
  const intervalJobs = data?.jobs.filter((j) => j.type === "interval") ?? [];

  return (
    <div className="h-full overflow-y-auto">
      <div className="px-6 py-[var(--pad-page)] pb-20">
        {/* Page header */}
        <h1
          className="font-display font-bold mb-1 text-[var(--text)]"
          style={{ fontSize: "var(--t-page)" }}
        >
          Schedules
        </h1>
        <p className="text-[var(--muted)] mb-5" style={{ fontSize: "var(--t-section)" }}>
          What is coming up and what is due, across everything in flight.
        </p>

        {/* Loading state */}
        {data === null && (
          <div className="glass rounded-[var(--radius-card)] px-5 py-4">
            <p className="readout text-[var(--muted)]">Loading…</p>
          </div>
        )}

        {/* Groups */}
        {data !== null && (
          <div className="flex flex-col gap-6">
            {/* Fixed-time jobs */}
            <JobGroup label="Scheduled - fixed time">
              {calendarJobs.length === 0 ? (
                <p className="readout text-[var(--muted)]">
                  No fixed-time jobs found.
                </p>
              ) : (
                calendarJobs.map((job, i) => (
                  <CalendarJobRow key={job.label} job={job} delay={i * 40} />
                ))
              )}
            </JobGroup>

            {/* Interval jobs */}
            <JobGroup label="Periodic - interval">
              {intervalJobs.length === 0 ? (
                <p className="readout text-[var(--muted)]">
                  No periodic jobs found.
                </p>
              ) : (
                intervalJobs.map((job, i) => (
                  <IntervalJobRow key={job.label} job={job} delay={i * 40} />
                ))
              )}
            </JobGroup>
          </div>
        )}
      </div>
    </div>
  );
}
