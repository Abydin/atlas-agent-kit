import type { ViewId } from "@/components/NavRail";
import { AGENT_NAMES } from "@/lib/agents";

export type Command = { id: string; phrases: string[]; view?: ViewId; label: string };

// Navigation commands. Anything that doesn't match a command is a message to Atlas.
export const COMMANDS: Command[] = [
  { id: "fleet", view: "fleet", label: "Fleet", phrases: ["fleet", "the fleet", "crew", "the crew", "agents", "the agents", "dispatch tree", "roster"] },
  { id: "projects", view: "projects", label: "Projects", phrases: ["projects", "the projects", "project registry", "my projects"] },
  { id: "learning", view: "learning", label: "Learning Ground", phrases: ["learning", "learning ground", "skills", "lessons", "what are the agents learning"] },
  { id: "reports", view: "reports", label: "Reports", phrases: ["reports", "report", "the brief", "morning brief", "rulings", "watch state"] },
  { id: "terminal", view: "terminal", label: "Terminal", phrases: ["terminal", "the terminal", "shell", "console"] },
  { id: "approvals", view: "approvals", label: "Approvals", phrases: ["approvals", "approval", "gates", "pending gates"] },
];

// AGENT_NAMES is now the single source of truth in lib/agents.ts.
export { AGENT_NAMES };

const STRIP = /^(show me|let me see|let me|take me to|go to|open|bring up|pull up|switch to|who is|tell me about)\s+/i;

/** "show me ares" / "open athena" → the agent name; whole-word match only. */
export function matchAgent(input: string): string | null {
  const q = input.toLowerCase().replace(/[?.!]+$/, "").replace(STRIP, "").replace(/^(the\s+)?agent\s+/, "").trim();
  if (q.split(/\s+/).length > 3) return null;
  const tokens = q.split(/\s+/);
  for (const g of AGENT_NAMES) if (tokens.includes(g)) return g;
  return null;
}

/**
 * Match short navigation phrases only; longer input is a chat message to Atlas.
 * "show me the fleet" → fleet · "let me see learning" → learning · "what's the SSE bug?" → chat.
 */
export function matchCommand(input: string): Command | null {
  let q = input.toLowerCase().trim().replace(/[?.!]+$/, "");
  q = q.replace(STRIP, "").replace(/^the\s+/, "").trim();
  if (q.split(/\s+/).length > 4) return null; // too long → it's a real message
  for (const c of COMMANDS) {
    for (const p of c.phrases) {
      if (q === p || q === c.id) return c;
      // allow a tight contains only when the query is short
      if (q.length <= 18 && (q.includes(p) || (p.length >= 4 && p.includes(q)))) return c;
    }
  }
  return null;
}
