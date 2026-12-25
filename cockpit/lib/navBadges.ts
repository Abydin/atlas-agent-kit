"use client";

import { useEffect, useState } from "react";

export interface NavBadges {
  tasksCount: number;      // in-progress + todo
  approvalsCount: number;  // pending only (API pre-filters)
  fleetBusy: boolean;      // any busy agent sessions
}

const EMPTY: NavBadges = { tasksCount: 0, approvalsCount: 0, fleetBusy: false };

export function useNavBadges(): NavBadges {
  const [badges, setBadges] = useState<NavBadges>(EMPTY);

  useEffect(() => {
    let alive = true;

    async function poll() {
      try {
        const [tasksRes, approvalsRes, feedRes] = await Promise.allSettled([
          fetch("/api/tasks"),
          fetch("/api/approvals"),
          fetch("/api/feed"),
        ]);

        if (!alive) return;

        let tasksCount = 0;
        if (tasksRes.status === "fulfilled" && tasksRes.value.ok) {
          const d = await tasksRes.value.json();
          tasksCount = (d.tasks ?? []).filter(
            (t: { col: string }) => t.col === "in-progress" || t.col === "todo"
          ).length;
        }

        let approvalsCount = 0;
        if (approvalsRes.status === "fulfilled" && approvalsRes.value.ok) {
          const d = await approvalsRes.value.json();
          // GET /api/approvals already returns only pending entries
          approvalsCount = (d.approvals ?? []).length;
        }

        let fleetBusy = false;
        if (feedRes.status === "fulfilled" && feedRes.value.ok) {
          const d = await feedRes.value.json();
          fleetBusy = (d.busySessions ?? 0) > 0 || d.busy === true;
        }

        if (alive) setBadges({ tasksCount, approvalsCount, fleetBusy });
      } catch {
        // silent - stale values stay
      }
    }

    poll();
    const id = setInterval(poll, 4000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  return badges;
}
