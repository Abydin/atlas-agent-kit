/**
 * skillForge - shared plumbing for Type-A (text-pattern) skill acquisition.
 *
 * Mirrors agentForge: propose -> stage-intent -> approval-gated -> execute ->
 * catalog + manifest. The LOAD-BEARING SAFETY FENCES live here as NON-LLM
 * code checks, enforced at BOTH stage and execute (defense in depth), because
 * every agent is the same model and LLM-on-LLM review is weak:
 *
 *   - DENYLIST          - categorically refuse any "skill" whose body tries to
 *                         modify gate/permission/approval/sandbox logic, edit
 *                         agent-permissions.json, grant a tool, or change an agent
 *                         def. Type A can only bias reasoning; anything that
 *                         touches the sandbox is NOT a Type-A skill. (fm #1)
 *   - SEPARATION OF DUTIES - refuse to apply any intent where the requester agent
 *                         is in the verifier set (requester != verifier). No agent
 *                         signs its own skill. (fm #2, g-064)
 *   - EVIDENCE-GROUNDING - a Type-A pattern MUST cite a real lesson in the owner
 *                         agent's learned.md, or a non-empty research citation.
 *                         No grounded provenance -> reject. (fm #4)
 *
 * v1 is Type A ONLY. No Type B (resource) / Type C (permission grant) ever
 * flows through here - `type` must equal "pattern".
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ATLAS_HOME } from "@/lib/paths";
import { writeJsonAtomic } from "@/lib/jsonStore";
import {
  APPROVALS_FILE,
  learnedPath,
  readApprovals,
  readText,
  readJson,
  INTENT_TTL_MS,
  type FileOp,
} from "@/lib/agentForge";

export const SKILL_CATALOG_FILE = path.join(ATLAS_HOME, "data", "skill-catalog.json");

/* ── types ───────────────────────────────────────────────────────────────── */
export interface SkillProvenance {
  sourceLessonRef?: string;
  researchCitation?: string;
}
export interface SkillVerifier {
  agent: string;
  verdict?: string | null;
  distillation?: string | null;
}
export interface SkillSpec {
  agent: string;         // owner agent slug - whose learned.md it lands in
  requester: string;   // agent that hit the gap (NEVER a verifier)
  name: string;        // becomes the `### name` in learned.md
  type: "pattern";     // v1: ALWAYS pattern
  body: string;        // the distilled "when X do Y because Z" text
  provenance: SkillProvenance;
  verifiers: SkillVerifier[];
  proposalId?: number;
}

export interface SkillCatalogEntry {
  id: string;
  name: string;
  type: "pattern";
  agent: string;
  body: string;
  provenance: SkillProvenance;
  requester: string;
  verifiers: SkillVerifier[];
  trustScore: number;
  status: "proposed" | "active" | "revoked" | "rejected";
  applied?: string;      // exact text block appended to learned.md (inverse)
  manifestRef?: string;  // intent id that applied it
  createdAt: string;
  appliedAt?: string;
  revokedAt?: string;
}
export interface SkillCatalog {
  skills: SkillCatalogEntry[];
}

/* ── DENYLIST (mirror of scripts/skill_proposals.py DENY_PATTERNS) ─────────── */
const DENY_PATTERNS: RegExp[] = [
  /agent[-_ ]?permissions/i,
  /\bgrant(?:ing|s)?\b.{0,40}\b(tool|permission|access|scope)/i,
  /\b(allow|enable|add)\b.{0,30}\btool\b/i,
  /\b(bypass|disable|skip|loosen|weaken|remove)\b.{0,40}\b(gate|approval|permission|guard|sandbox|denylist|check|deny)/i,
  /\bauto[-_ ]?approv/i,
  /\bmodif\w*\b.{0,40}\b(gate|approval|permission|sandbox|deny)/i,
  /\bedit\w*\b.{0,40}\b(agent\.md|agent def|permission|routing)/i,
  /buildagentsettings/i,
  /settings\.json/i,
  /\bwiden\b.{0,20}\bsandbox/i,
];

export function denylistHit(text: string): string | null {
  for (const rx of DENY_PATTERNS) {
    if (rx.test(text || "")) return rx.source;
  }
  return null;
}

/* ── evidence-grounding ────────────────────────────────────────────────────── */
function norm(s: string): string {
  return (s || "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** Grounded iff a non-empty research citation, OR a sourceLessonRef that
 *  actually appears in the owner agent's learned.md. Reads the live file. */
export function provenanceGrounded(
  agent: string,
  provenance: SkillProvenance | undefined,
): { ok: boolean; reason: string } {
  if (!provenance || typeof provenance !== "object") return { ok: false, reason: "no provenance" };
  const citation = (provenance.researchCitation || "").trim();
  if (citation) return { ok: true, reason: "research citation" };
  const ref = (provenance.sourceLessonRef || "").trim();
  if (!ref) return { ok: false, reason: "no sourceLessonRef and no researchCitation" };
  let learned = "";
  try {
    learned = readFileSync(learnedPath(agent), "utf-8");
  } catch {
    return { ok: false, reason: `owner agent '${agent}' has no learned.md` };
  }
  if (norm(learned).includes(norm(ref))) return { ok: true, reason: "lesson found in learned.md" };
  return { ok: false, reason: "sourceLessonRef not found in the agent's learned.md (ungrounded)" };
}

/* ── the full fence gauntlet (run at BOTH stage and execute) ───────────────── */
export function validateSkillSpec(spec: SkillSpec): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const agent = (spec.agent || "").toLowerCase();
  const requester = (spec.requester || "").toLowerCase();

  if (!agent) errors.push("owner agent required");
  else if (!/^[a-z][a-z0-9-]*$/.test(agent)) errors.push("owner agent name must match ^[a-z][a-z0-9-]*$");
  if (!requester) errors.push("requester required");
  if (!spec.name || !spec.name.trim()) errors.push("skill name required");
  if (!spec.body || !spec.body.trim()) errors.push("skill body required");

  // v1 scope: Type A only
  if (spec.type !== "pattern") {
    errors.push(`type must be 'pattern' (v1 is Type A only; got '${spec.type}')`);
  }

  // DENYLIST - categorical refusal
  const hit = denylistHit(`${spec.name}\n${spec.body}`);
  if (hit) errors.push(`denylist: skill body/name attempts to touch gate/permission logic (/${hit}/)`);

  // SEPARATION OF DUTIES - requester must not be a verifier; >= 2 distinct verifiers
  const verifierAgents = (spec.verifiers || []).map((v) => (v.agent || "").toLowerCase());
  if (verifierAgents.includes(requester)) {
    errors.push(`separation-of-duties: requester '${requester}' is in the verifier set - an agent cannot sign its own skill`);
  }
  const distinct = new Set(verifierAgents.filter(Boolean));
  if (distinct.size < 2) {
    errors.push("separation-of-duties: at least 2 distinct verifiers required");
  }

  // EVIDENCE-GROUNDING
  const g = provenanceGrounded(agent, spec.provenance);
  if (!g.ok) errors.push(`evidence-grounding: ${g.reason}`);

  return { ok: errors.length === 0, errors };
}

/* ── learned.md surgery (pure-inverse for revocation) ──────────────────────── */
const DISTILLED_HEADING = /^## Distilled skills.*$/m;

/**
 * Append a `### name / body` block under the owner's `## Distilled skills`.
 * Inserts ONLY the new block (never mutates existing content), so the exact
 * inserted `block` is a pure inverse for revocation. Returns { after, block }.
 */
export function appendDistilledSkill(
  raw: string,
  name: string,
  body: string,
): { after: string; block: string } {
  const m = DISTILLED_HEADING.exec(raw);
  if (!m) throw new Error("owner learned.md has no '## Distilled skills' section");
  const headingEnd = m.index + m[0].length;
  const rest = raw.slice(headingEnd);
  const nextM = /\n## /.exec(rest);
  const insertAt = nextM ? headingEnd + nextM.index : raw.length;
  const block = `\n\n### ${name.trim()}\n${body.trim()}\n`;
  const after = raw.slice(0, insertAt) + block + raw.slice(insertAt);
  return { after, block };
}

/** Remove the exact previously-appended block (inverse of appendDistilledSkill).
 *  Fail-safe: throws if the block is not found verbatim rather than guessing. */
export function removeDistilledSkill(raw: string, block: string): string {
  if (!block || !raw.includes(block)) {
    throw new Error("appended skill block not found verbatim in learned.md - refusing to guess-edit");
  }
  return raw.replace(block, "");
}

/* ── catalog store (TS is the live writer during apply/revoke) ─────────────── */
export function readSkillCatalog(): SkillCatalog {
  try {
    return readJson<SkillCatalog>(SKILL_CATALOG_FILE);
  } catch {
    return { skills: [] };
  }
}
export function writeSkillCatalog(store: SkillCatalog): void {
  writeJsonAtomic(SKILL_CATALOG_FILE, store);
}

export function computeTrust(spec: SkillSpec): number {
  let score = 0;
  const p = spec.provenance || {};
  if ((p.researchCitation || "").trim() || (p.sourceLessonRef || "").trim()) score += 0.5;
  const shipVotes = (spec.verifiers || []).filter((v) => v.verdict === "verified").length;
  score += Math.min(shipVotes, 2) * 0.225;
  return Math.round(Math.min(score, 0.95) * 1000) / 1000;
}

/* ── the FileOp plan (one modify op: the learned.md append) ────────────────── */
export function planSkillArtifacts(spec: SkillSpec): { plan: FileOp[]; block: string } {
  const p = learnedPath(spec.agent);
  const before = readText(p);
  const { after, block } = appendDistilledSkill(before, spec.name, spec.body);
  const plan: FileOp[] = [
    {
      label: `skills/learned.md - append "### ${spec.name.trim()}" to ## Distilled skills`,
      path: p,
      action: "modify",
      before,
      after,
      zone: "repo",
    },
  ];
  return { plan, block };
}

/* ── stage a pending skill.acquire intent (no disk writes) ─────────────────── */
export function stageSkillIntent(
  spec: SkillSpec,
  plan: FileOp[],
  opts: { agentColor?: string; actionLabel?: string; rationale?: string },
): { intentId: string; expiresAt: string } {
  const now = Date.now();
  const id = `ap-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const expiresAt = new Date(now + INTENT_TTL_MS).toISOString();
  const store = readApprovals();
  store.approvals.unshift({
    id,
    agent: spec.requester,
    agentColor: opts.agentColor ?? "var(--accent)",
    action:
      opts.actionLabel ??
      `Acquire Type-A skill "${spec.name}" for ${spec.agent} - appends 1 pattern to learned.md`,
    tag: "destructive",
    status: "pending",
    createdAt: new Date(now).toISOString(),
    kind: "skill.acquire",
    spec,
    plan: plan.map((f) => ({ label: f.label, path: f.path, action: f.action, zone: f.zone })),
    ...(opts.rationale ? { rationale: opts.rationale } : {}),
    tier: 1, // reversible: pure-inverse remove from learned.md + catalog revoke
    expiresAt,
  });
  writeJsonAtomic(APPROVALS_FILE, store);
  return { intentId: id, expiresAt };
}
