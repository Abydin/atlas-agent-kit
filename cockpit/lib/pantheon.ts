import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ATLAS_HOME, paths } from "./paths";

export type Agent = { name: string; status: string; role: string; color: string; description?: string };

const STRIP_TICKS = (s: string) => s.replace(/`/g, "").trim();
const STRIP_BOLD = (s: string) => s.replace(/\*\*/g, "").trim();

/** Parse the markdown roster table from PANTHEON.md into typed agents. */
export function parsePantheon(md: string): Agent[] {
  const agents: Agent[] = [];
  for (const line of md.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("|")) continue;
    const cells = t.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < 4) continue;
    const [name, status, role, color] = cells;
    if (name === "Agent" || /^-+$/.test(name) || !name) continue; // header/separator
    agents.push({ name, status, role: STRIP_BOLD(role), color: STRIP_TICKS(color) });
  }
  return agents;
}

/**
 * Real per-agent description text, sourced from each agent's own charter
 * (agents/<agent>/AGENT.md - the canonical "You are <Agent>, ..." opening line),
 * NOT a separately-maintained hardcoded blurb that can drift from the charter
 * (g-023). Returns {} entries for agents with no matching line (e.g. Atlas,
 * whose persona lives in ATLAS.md, or Prometheus, whose file skips the
 * narrative intro) rather than inventing text.
 */
export function loadAgentDescriptions(): Record<string, string> {
  const out: Record<string, string> = {};
  const agentsDir = path.join(ATLAS_HOME, "agents");
  let dirs: string[] = [];
  try {
    dirs = readdirSync(agentsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return out;
  }
  for (const dir of dirs) {
    try {
      const md = readFileSync(path.join(agentsDir, dir, "AGENT.md"), "utf-8");
      const line = md.split("\n").map((l) => l.trim()).find((l) => l.startsWith("You are "));
      if (line) out[dir.toLowerCase()] = STRIP_BOLD(line);
    } catch {
      // no AGENT.md for this dir - skip, don't fabricate
    }
  }
  return out;
}

/** Read the live PANTHEON.md from disk, enriched with real per-agent descriptions. Returns [] if unreadable. */
export function loadAgents(): Agent[] {
  try {
    const agents = parsePantheon(readFileSync(paths.pantheon, "utf-8"));
    const descriptions = loadAgentDescriptions();
    return agents.map((g) => ({ ...g, description: descriptions[g.name.toLowerCase()] }));
  } catch {
    return [];
  }
}

export type AgentCharter = { boundaries: string[]; tools: string[] };

/** Bullet lines ("- ...") directly under a `## <heading>` section, stopping at the next `## `. */
function bulletsUnder(md: string, headingTest: RegExp): string[] {
  const lines = md.split("\n");
  const startIdx = lines.findIndex((l) => headingTest.test(l.trim()));
  if (startIdx === -1) return [];
  const out: string[] = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^##\s/.test(line.trim())) break; // next section
    const m = line.match(/^-\s+(.+)/);
    if (m) out.push(STRIP_BOLD(m[1].trim()));
  }
  return out;
}

/**
 * Parse an agent's AGENT.md into its "can't do" (## Boundaries bullets) and
 * "tools" (## Skills - your toolkit bullets, g-036). Real charter text only -
 * an agent whose file has no matching section returns an empty array rather
 * than a fabricated placeholder.
 */
export function parseAgentCharter(md: string): AgentCharter {
  return {
    boundaries: bulletsUnder(md, /^##\s+Boundaries\b/i),
    tools: bulletsUnder(md, /^##\s+Skills\b/i),
  };
}

/** Read agents/<agentId>/AGENT.md and parse its charter. Null if the file doesn't exist. */
export function loadAgentCharter(agentId: string): AgentCharter | null {
  try {
    const md = readFileSync(path.join(ATLAS_HOME, "agents", agentId, "AGENT.md"), "utf-8");
    return parseAgentCharter(md);
  } catch {
    return null;
  }
}
