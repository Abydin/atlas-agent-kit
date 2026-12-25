import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { ATLAS_HOME, paths } from "@/lib/paths";
import { parseLearnedMd } from "@/lib/learnedSkills";
import { AGENT_NAME_RE } from "@/lib/agentForge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AGENTS = path.join(ATLAS_HOME, "agents");
const LEARN_STATE = path.join(ATLAS_HOME, "logs", "learn_state.json");

export async function GET() {
  let dirs: string[] = [];
  try {
    dirs = readdirSync(AGENTS).filter((d) => {
      if (!AGENT_NAME_RE.test(d)) return false;
      try {
        return statSync(path.join(AGENTS, d)).isDirectory();
      } catch {
        return false;
      }
    });
  } catch {
    return Response.json({ agents: [], total: 0, lastLearned: null });
  }

  const agents = [];
  let total = 0;
  for (const agent of dirs) {
    let md = "";
    try {
      md = readFileSync(path.join(AGENTS, agent, "skills", "learned.md"), "utf-8");
    } catch {
      continue; // no learned skills yet
    }
    const parsed = parseLearnedMd(md);
    // Distilled skills are the durable "skills" count; legacy (pre-distillation) files fall
    // back to counting their flat lesson list, same as before.
    const skills = parsed.distilledFormat ? parsed.distilled : [];
    const recentLessons = parsed.distilledFormat ? parsed.recentLessons : parsed.legacyLessons;
    const count = parsed.distilledFormat ? skills.length : recentLessons.length;
    if (!count && !recentLessons.length) continue;
    total += count;
    agents.push({ agent, count, recent: skills.slice(0, 4), recentLessons: recentLessons.slice(0, 4) });
  }
  agents.sort((a, b) => b.count - a.count);

  // last run + via, from the learn state
  let lastLearned: string | null = null;
  let lastVia: string | null = null;
  try {
    const st = JSON.parse(readFileSync(LEARN_STATE, "utf-8")) as Record<
      string,
      { ts?: string; via?: string }
    >;
    for (const v of Object.values(st)) {
      if (v.ts && (!lastLearned || v.ts > lastLearned)) {
        lastLearned = v.ts;
        lastVia = v.via ?? null;
      }
    }
  } catch {
    /* no state yet */
  }
  void paths;
  return Response.json({ agents, total, lastLearned, lastVia });
}
