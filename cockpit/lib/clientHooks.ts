"use client";
import { useEffect, useState, type Dispatch, type SetStateAction } from "react";

/**
 * Real per-agent "project" assignment, derived from actual task assignment
 * (data/tasks.json `agent`/`project` fields via /api/tasks) - the agent's most
 * frequently-assigned project. Replaces the old hardcoded AGENT_PROJECT maps
 * in OverviewView/AgentDetail (g-023), which had no real source and silently
 * went stale as work moved between projects.
 *
 * Shared between OverviewView (per-card footer) and AgentDetail (header meta
 * row) so there's one derivation, not two copies that could disagree.
 */
export function useAgentProjects(): Record<string, string> {
  const [projects, setProjects] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    fetch("/api/tasks")
      .then((r) => r.json())
      .then((d: { tasks?: { agent?: string; project?: string }[] }) => {
        if (!alive) return;
        const counts: Record<string, Record<string, number>> = {};
        for (const t of d.tasks ?? []) {
          if (!t.agent || !t.project) continue;
          const g = t.agent.toLowerCase();
          (counts[g] ??= {})[t.project] = (counts[g]?.[t.project] ?? 0) + 1;
        }
        const top: Record<string, string> = {};
        for (const [g, byProject] of Object.entries(counts)) {
          top[g] = Object.entries(byProject).sort((a, b) => b[1] - a[1])[0][0];
        }
        setProjects(top);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  return projects;
}

/**
 * Persist list-shaped client state (chat transcripts, etc.) to sessionStorage
 * under `key`. This is a TAB-SCOPED SESSION: it survives route navigation and
 * full page refreshes, but auto-clears when the tab closes - the Round Table /
 * Ask panels are sessions, not permanent records, so a session naturally ends
 * when you close the tab (durable saved history is a separate backend feature).
 *
 * - Rehydrates synchronously via a LAZY useState initializer (not a
 *   post-mount effect) so there's no empty-then-populated flash.
 * - SSR-safe: every sessionStorage touch is guarded by `typeof window`; on the
 *   server (and on first client render, before hydration) the lazy
 *   initializer falls through to `seed()` so server/client markup matches.
 * - `skipStorage`, when true, bypasses the cached value and uses `seed()`
 *   instead - e.g. a caller that was handed fresh content (like a research
 *   context) should prefer that seed over a stale cache, not merge with it.
 * - Caps stored length at `maxItems` (oldest entries trimmed) so storage
 *   never overflows; writes are wrapped in try/catch so quota errors can't
 *   crash the UI.
 *
 * Returns `[state, setState, clear]` - `clear` empties state AND removes
 * the localStorage key (wire it to a "Clear" button).
 */
export function usePersistentState<T>(
  key: string,
  seed: () => T[],
  options?: { skipStorage?: boolean; maxItems?: number },
): [T[], Dispatch<SetStateAction<T[]>>, () => void] {
  const maxItems = options?.maxItems ?? 200;
  const skipStorage = options?.skipStorage ?? false;

  const [state, setState] = useState<T[]>(() => {
    if (skipStorage || typeof window === "undefined") return seed();
    try {
      const raw = window.sessionStorage.getItem(key);
      if (!raw) return seed();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as T[]) : seed();
    } catch {
      return seed();
    }
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const trimmed = state.length > maxItems ? state.slice(state.length - maxItems) : state;
      window.sessionStorage.setItem(key, JSON.stringify(trimmed));
    } catch {
      // storage unavailable or quota exceeded - silently drop
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, state]);

  const clear = () => {
    setState([]);
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.removeItem(key);
      } catch {
        // storage unavailable - silent
      }
    }
  };

  return [state, setState, clear];
}
