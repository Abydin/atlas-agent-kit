/**
 * selectAgents - smart follow-up agent selection for Round Table.
 *
 * Round 1: caller passes ALL participants (no selectAgents needed).
 * Follow-ups: caller passes participants + lastSpeakers; we pick 2-3.
 *
 * Algorithm:
 * 1. Score each participant by name-match in message (high) + role-keyword match (medium).
 * 2. Apply a penalty to recently-spoken agents (deprioritise last speaker).
 * 3. Return the top `count` by score, breaking ties by original order.
 */

const ROLE_KEYWORDS: Record<string, string[]> = {
  build: ["builder", "coder", "engineer"],
  code: ["builder", "coder", "engineer"],
  implement: ["builder", "coder", "engineer"],
  architect: ["architect", "designer"],
  design: ["architect", "designer"],
  review: ["architect", "reviewer"],
  research: ["researcher", "scout"],
  find: ["researcher", "scout"],
  debug: ["debugger", "healer"],
  broken: ["debugger", "healer"],
  fix: ["debugger", "healer"],
  analytics: ["analytics", "insight"],
  data: ["analytics", "insight"],
  metric: ["analytics", "insight"],
  write: ["lyrical", "writer", "muse"],
  copy: ["lyrical", "writer", "muse"],
  brand: ["brand", "channel", "socials"],
  social: ["brand", "channel", "socials"],
  security: ["security", "red-team"],
  risk: ["foresight", "risk", "pre-mortem"],
  fail: ["foresight", "risk", "pre-mortem"],
  memory: ["memory", "keeper"],
  remember: ["memory", "keeper"],
};

export function selectAgents(
  message: string,
  participants: string[],
  agents: { name: string; role: string }[],
  lastSpeakers: string[],
  count = 2,
): string[] {
  const lower = message.toLowerCase();
  const words = lower.split(/\W+/).filter(Boolean);

  // Build a map from agent-id -> {name, role}
  const agentMap = new Map(agents.map((g) => [g.name.toLowerCase(), g]));

  // Score each participant
  const scored = participants.map((id) => {
    const agent = agentMap.get(id);
    let score = 0;

    // Name-match: high weight
    if (agent && lower.includes(id)) score += 10;

    // Role-keyword: medium weight
    if (agent) {
      const role = agent.role.toLowerCase();
      for (const word of words) {
        const roleHints = ROLE_KEYWORDS[word];
        if (roleHints?.some((hint) => role.includes(hint))) {
          score += 5;
        }
      }
    }

    // Recency penalty: deprioritise most-recent speaker
    const recencyIdx = lastSpeakers.indexOf(id);
    if (recencyIdx === 0) score -= 8; // most recent: strong penalty
    else if (recencyIdx > 0) score -= 3; // spoke recently: mild penalty

    return { id, score };
  });

  // Sort: descending score, stable by original order
  scored.sort((a, b) => b.score - a.score);

  return scored.slice(0, count).map((s) => s.id);
}
