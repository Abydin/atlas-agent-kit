import { readFileSync } from "node:fs";
import path from "node:path";
import { ATLAS_HOME } from "@/lib/paths";
import { loadAgents } from "@/lib/pantheon";
import { parseLearnedMd } from "@/lib/learnedSkills";
import { readDispatchHistory } from "@/lib/dispatchHistory";
import { AGENT_NAME_RE } from "@/lib/agentForge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AGENTS = path.join(ATLAS_HOME, "agents");
const VOICES = path.join(ATLAS_HOME, "voice", "voices.json");

export async function GET(req: Request) {
  const name = (new URL(req.url).searchParams.get("name") || "").toLowerCase();
  if (!name) return Response.json({ error: "no name" }, { status: 400 });
  // The name becomes a path segment below; only a plain agent slug is accepted.
  if (!AGENT_NAME_RE.test(name)) return Response.json({ error: "invalid name" }, { status: 400 });

  const card = loadAgents().find((g) => g.name.toLowerCase() === name);

  let soul: Record<string, string> | null = null;
  try {
    soul = JSON.parse(readFileSync(VOICES, "utf-8")).agents[name] ?? null;
  } catch {
    /* no bible */
  }

  let parsed = parseLearnedMd("");
  try {
    parsed = parseLearnedMd(readFileSync(path.join(AGENTS, name, "skills", "learned.md"), "utf-8"));
  } catch {
    /* none learned yet */
  }
  // Legacy (pre-distillation) files render as a flat lesson list, same as before.
  const skills = parsed.distilledFormat ? parsed.distilled : [];
  const recentLessons = (parsed.distilledFormat ? parsed.recentLessons : parsed.legacyLessons).slice(0, 12);

  // Recent dispatches for this agent - from the real dispatch ledger (the single
  // writer all live dispatches go through). The harness DOES auto-write
  // subagents/*.meta.json sidecars for Agent-tool dispatches (t-312,
  // lib/agentActivity.ts consumes them for the live Dispatch tree) - but that's
  // presence/timing only, not the durable history this panel needs, so it stays
  // ledger-sourced here.
  const { entries } = readDispatchHistory();
  const tasks = entries
    .filter((e) => e.agent.toLowerCase() === name)
    .slice(0, 12)
    .map((e) => ({
      task: e.summary || `[${e.status}] ${e.taskId || e.dispatchId}`,
      date: e.ts ? e.ts.slice(0, 10) : "",
      dispatchId: e.dispatchId,
      status: e.status,
    }));

  return Response.json({
    name,
    color: card?.color || "#7896b4",
    role: card?.role || soul?.role || "",
    status: card?.status || "",
    soul: soul
      ? { trait: soul.trait, sound: soul.sound, secret: soul.secret, shadow: soul.shadow, needs: soul.needs }
      : null,
    voice: soul ? { voice: soul.voice, fx: soul.fx, line: soul.line } : null,
    skills,
    recentLessons,
    distilledFormat: parsed.distilledFormat,
    tasks,
  });
}
