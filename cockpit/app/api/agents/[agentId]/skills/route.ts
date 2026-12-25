import { NextRequest } from "next/server";
import { readFileSync } from "fs";
import { join } from "path";
import { ATLAS_HOME } from "@/lib/paths";
import { parseLearnedMd } from "@/lib/learnedSkills";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Skill = { title: string; summary: string };

/** An acquired (skill-catalog) skill: the provenance/verifier/trust overlay on
 *  top of the plain distilled skill, plus the id so the panel can revoke it. */
type AcquiredSkill = {
  id: string;
  name: string;
  type: string;
  provenance: { sourceLessonRef?: string; researchCitation?: string };
  verifiers: { agent: string; verdict?: string | null }[];
  trustScore: number;
  status: string;
  appliedAt?: string;
};

function readAcquired(agentId: string): AcquiredSkill[] {
  try {
    const raw = readFileSync(join(ATLAS_HOME, "data", "skill-catalog.json"), "utf8");
    const cat = JSON.parse(raw) as { skills?: Record<string, unknown>[] };
    return (cat.skills ?? [])
      .filter((s) => s.agent === agentId && s.status === "active")
      .map((s) => ({
        id: String(s.id),
        name: String(s.name),
        type: String(s.type ?? "pattern"),
        provenance: (s.provenance ?? {}) as AcquiredSkill["provenance"],
        verifiers: (s.verifiers ?? []) as AcquiredSkill["verifiers"],
        trustScore: Number(s.trustScore ?? 0),
        status: String(s.status),
        appliedAt: s.appliedAt ? String(s.appliedAt) : undefined,
      }));
  } catch {
    return [];
  }
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ agentId: string }> }
) {
  const { agentId } = await params;
  // Sanitize: only lowercase letters
  if (!/^[a-z]+$/.test(agentId)) {
    return Response.json({ skills: [], error: "invalid agentId" }, { status: 400 });
  }
  // Real "skills learnt" is the distilled `## Distilled skills` section of
  // skills/learned.md (see agents/SKILL-FORMAT.md), not the raw task-dated
  // activity log below it (g-095, g-061). An agent with no distillation yet
  // (or a not-yet-migrated legacy file) honestly returns an empty list
  // instead of falling back to task titles.
  const filePath = join(ATLAS_HOME, "agents", agentId, "skills", "learned.md");
  let skills: Skill[] = [];
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = parseLearnedMd(raw);
    if (parsed.distilledFormat) {
      skills = parsed.distilled.map((s) => ({ title: s.title, summary: s.body }));
    }
  } catch {
    /* none learned yet */
  }
  return Response.json({ skills, acquired: readAcquired(agentId) });
}
