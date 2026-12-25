export type TeamResult = { team: string[]; lead: string | null };

/**
 * Derive a project's "team" + "lead" from its real task agent-assignments
 * (g-038) - no separately-maintained roster field exists, so the agents who
 * actually worked the project's tasks ARE its team. Lead = whoever has the
 * most tasks on this project, ties broken alphabetically for stability.
 * A project with no agent-assigned tasks yet honestly returns an empty team.
 */
export function computeTeam(tasks: Array<{ agent: string | null }>): TeamResult {
  const counts = new Map<string, number>();
  for (const t of tasks) {
    if (!t.agent) continue;
    counts.set(t.agent, (counts.get(t.agent) ?? 0) + 1);
  }
  const team = [...counts.keys()].sort();
  if (team.length === 0) return { team: [], lead: null };

  let lead = team[0];
  let leadCount = counts.get(lead)!;
  for (const g of team.slice(1)) {
    const c = counts.get(g)!;
    if (c > leadCount) {
      lead = g;
      leadCount = c;
    }
  }
  return { team, lead };
}
