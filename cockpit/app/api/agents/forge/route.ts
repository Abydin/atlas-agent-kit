import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { CLAUDE_HOME, paths } from "@/lib/paths";
import {
  type Runtime,
  readRuntime,
  isClaudeCapped,
  callClaudeHeadless,
} from "@/lib/model";
import { validateAgentSpec, slugify, type AgentSpec } from "@/lib/agentWriter";
import {
  allowedVoices,
  existingNames,
  coerceSpec,
  planArtifacts,
  stageIntent,
  nativeDefPath,
  readText,
} from "@/lib/agentForge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROMETHEUS_COLOR = "#FCC419";
const PROMETHEUS_SLUG = "prometheus";

/** Pull the first balanced JSON object out of a model reply (handles ```json fences). */
function extractJson(text: string): unknown | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  for (let i = start; i < candidate.length; i++) {
    const c = candidate[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(candidate.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** One-line `description:` frontmatter for every OTHER registered native def - injected so
 * classification runs on real data, not a hoped-for grep the headless model might skip. */
function loadAgentDescriptions(): { slug: string; description: string }[] {
  const dir = path.join(CLAUDE_HOME, "agents");
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".md") && f !== `${PROMETHEUS_SLUG}.md`);
  } catch {
    return [];
  }
  const out: { slug: string; description: string }[] = [];
  for (const f of files) {
    try {
      const text = readFileSync(path.join(dir, f), "utf-8");
      const m = text.match(/^description:\s*(.+)$/m);
      if (m) out.push({ slug: f.replace(/\.md$/, ""), description: m[1].trim() });
    } catch {
      /* skip unreadable defs */
    }
  }
  return out;
}

interface ForgeBody {
  need?: string;
  constraints?: {
    model?: string;
    mustHaveTools?: string[];
    forbiddenTools?: string[];
    status?: string;
    name?: string;
  };
}

function buildForgePrompt(
  need: string,
  constraints: ForgeBody["constraints"],
  pantheonMd: string,
  relationshipsJson: string,
  descriptions: { slug: string; description: string }[],
  voices: string[],
  taken: string[],
): string {
  return `You are Prometheus, the agent-forger. You are given a need statement and must first decide whether it names a genuinely NEW agent, or whether an EXISTING agent / a SKILL / a REDUNDANT duplicate already owns it. Refusing to forge is a first-class success - do not invent a new agent just because you can.

INJECTED CONTEXT (classify on THIS - do not assume you can grep for more):

--- PANTHEON.md (roster table + role boundaries) ---
${pantheonMd}

--- relationships.json ---
${relationshipsJson}

--- one-line description per registered agent ---
${descriptions.map((d) => `${d.slug}: ${d.description}`).join("\n")}

NEED STATEMENT: "${need}"
${constraints && Object.keys(constraints).length ? `CONSTRAINTS (from the user, honor if given): ${JSON.stringify(constraints)}` : ""}

OVERLAP VERDICT - exactly one of:
- NEW: genuinely distinct role, no existing owner.
- EXTENSION: an existing agent already owns this domain - name the agent + the exact charter line or skills/ file to add.
- SKILL: a reusable capability, not a role - recommend a skill under the owning agent's skills/, or a plugin via Hermes.
- REDUNDANT: near-duplicate of an existing agent - name the overlap.

If NOT "NEW", reply with ONLY this JSON (no prose, no fences):
{ "verdict": "EXTENSION"|"SKILL"|"REDUNDANT", "rationale": "why, naming the specific agent/file", "recommendation": "the routed recommendation" }

If "NEW": WEB-SEARCH to identify the single best-fitting mythological/deity archetype (Greek preferred; another pantheon only if clearly better) - do NOT reuse any of these existing names (case-insensitive): ${taken.join(", ") || "(none)"}. Design the FULL birth certificate:
- "model" MUST be one of "opus" | "sonnet" | "haiku" - pick a tier proportional to the role's consequence and weight (opus for judgment-heavy/rare/consequential roles, sonnet for regular build/research work, haiku for high-volume low-judgment work).
- "modelCapped" is either the string "defer" (never spawn while Claude is capped - the safe default for anything consequential) or an object { "provider": "local"|"openrouter", "model": "<model id>" } for a role that can safely degrade.
- "tools" MUST be a non-empty array of the exact native-def tool names this agent needs (e.g. "Read", "Grep", "Glob", "Bash", "Skill", "WebSearch", "WebFetch", "mcp__codegraph__codegraph_explore", "mcp__codegraph__codegraph_search", "mcp__codegraph__codegraph_impact"). Never leave it empty.
- "denyExtra" is an array of extra agent-permissions deny-only rules (default []; only add to TIGHTEN, never to loosen the hardened default).
- "suggestedVoice" MUST be exactly one of: ${voices.join(", ")}.
- "suggestedColor" a #RRGGBB hex, visually distinct from existing agent colors.
- "status" one of: core, active, future (use "active" unless told otherwise).
- "slug" lowercase letters/digits/hyphens, starting with a letter.
- "body" markdown persona prose: what the agent does, how it works, its boundaries (does NOT do X - that's <other agent>'s job). Do NOT write an opening "You are <Name>..." sentence - the template prepends that. Do NOT include a research-routing block, an Agent-dispatch/recursion instruction, or an "effort" field anywhere - the template owns those and forbids duplicating them.
- "characterPrompt" concrete speech rules matching the soul's sound.
- "soul": { trait, sound, secret, shadow (the real flaw this agent must guard against), needs, fx, line, speed }.
- "relationships": { bonds, respects, tense, conflict, distant, secret_influence, shadow_trigger } - derived from role boundaries, not guessed at random.

Reply with ONLY this JSON (no prose, no fences):
{
  "verdict": "NEW",
  "rationale": "the overlap verdict reasoning + archetype choice + why these tools/model/relationships (the user approves on this)",
  "spec": {
    "name": "Deity", "slug": "deity", "role": "short role line", "status": "active",
    "suggestedColor": "#RRGGBB", "suggestedVoice": "<one of the allowed voices>",
    "description": "one-line description for the subagent registry",
    "body": "markdown persona body", "characterPrompt": "speech-rule system prompt",
    "model": "opus|sonnet|haiku", "modelCapped": "defer",
    "tools": ["Read", "..."], "denyExtra": [],
    "soul": { "trait": "", "sound": "", "secret": "", "shadow": "", "needs": "", "fx": "warm", "line": "", "speed": 1.0 },
    "relationships": { "bonds": [], "respects": [], "tense": [], "conflict": [], "distant": [], "secret_influence": "", "shadow_trigger": "" }
  }
}`;
}

export async function POST(req: Request) {
  let body: ForgeBody;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const need = String(body.need ?? "").trim();
  if (!need) return Response.json({ ok: false, error: "need statement required" }, { status: 400 });

  // Forging mints a persistent agent - consequential and rare. Never design on a
  // degraded fallback model; make the user wait until Claude is uncapped. Unlike
  // agents/draft, there is NO OpenRouter fallback here.
  const rt: Runtime = readRuntime();
  if (isClaudeCapped(rt)) {
    return Response.json(
      { ok: false, error: "forging deferred while Claude is capped - retry when uncapped" },
      { status: 409 },
    );
  }

  const pantheonMd = readText(paths.pantheon);
  const relationshipsJson = readText(paths.agentRelationships);
  const descriptions = loadAgentDescriptions();
  const voices = allowedVoices();
  const taken = existingNames();

  let promSystemPrompt: string;
  try {
    promSystemPrompt = readText(nativeDefPath(PROMETHEUS_SLUG));
  } catch {
    return Response.json(
      { ok: false, error: "Prometheus's own native def is missing - cannot forge without it" },
      { status: 500 },
    );
  }

  const prompt = buildForgePrompt(need, body.constraints, pantheonMd, relationshipsJson, descriptions, voices, taken);

  let raw: string;
  try {
    raw = await callClaudeHeadless(promSystemPrompt, [{ role: "user", content: prompt }], {
      allowedTools: ["WebSearch"],
      timeoutMs: 180_000,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: `forge failed: ${msg}` }, { status: 502 });
  }

  const parsed = extractJson(raw) as Record<string, unknown> | null;
  if (!parsed) {
    return Response.json(
      { ok: false, error: "could not parse a verdict from Prometheus", raw: raw.slice(0, 2000) },
      { status: 502 },
    );
  }

  const verdict = String(parsed.verdict ?? "");
  if (verdict !== "NEW") {
    if (!["EXTENSION", "SKILL", "REDUNDANT"].includes(verdict)) {
      return Response.json(
        { ok: false, error: `unrecognized verdict "${verdict}"`, raw: raw.slice(0, 2000) },
        { status: 502 },
      );
    }
    // refuse path: writes NOTHING
    return Response.json({
      ok: true,
      verdict,
      recommendation: String(parsed.recommendation ?? parsed.rationale ?? ""),
    });
  }

  // ── NEW: normalize into AgentSpec shape, validate, plan, stage ─────────────
  const rawSpec = (parsed.spec ?? {}) as Record<string, unknown>;
  const name = String(rawSpec.name ?? "").trim();
  const normalized: Partial<AgentSpec> = {
    name,
    slug: String(rawSpec.slug ?? slugify(name)).trim().toLowerCase() || slugify(name),
    role: String(rawSpec.role ?? "").trim(),
    status: (String(rawSpec.status ?? "active") as AgentSpec["status"]),
    color: String(rawSpec.suggestedColor ?? rawSpec.color ?? "").trim(),
    voice: String(rawSpec.suggestedVoice ?? rawSpec.voice ?? "").trim(),
    description: String(rawSpec.description ?? "").trim(),
    body: String(rawSpec.body ?? ""),
    characterPrompt: String(rawSpec.characterPrompt ?? ""),
    soul: (rawSpec.soul ?? {}) as AgentSpec["soul"],
    relationships: (rawSpec.relationships ?? {}) as AgentSpec["relationships"],
    model: rawSpec.model as AgentSpec["model"],
    modelCapped: (rawSpec.modelCapped ?? "defer") as AgentSpec["modelCapped"],
    tools: Array.isArray(rawSpec.tools) ? (rawSpec.tools as string[]) : [],
    denyExtra: Array.isArray(rawSpec.denyExtra) ? (rawSpec.denyExtra as string[]) : [],
  };
  const spec = coerceSpec(normalized);
  if (!spec) {
    return Response.json({ ok: false, error: "Prometheus's NEW spec was malformed" }, { status: 502 });
  }

  const v = validateAgentSpec(spec, { existingNames: taken, allowedVoices: voices });
  if (!v.ok) {
    return Response.json(
      { ok: false, error: "Prometheus's design failed validation", errors: v.errors },
      { status: 422 },
    );
  }

  let plan;
  try {
    plan = planArtifacts(spec);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: `plan failed: ${msg}` }, { status: 500 });
  }

  const rationale = String(parsed.rationale ?? "");
  const { intentId, expiresAt } = stageIntent(spec, plan, {
    agent: "Prometheus",
    agentColor: PROMETHEUS_COLOR,
    actionLabel: `Forge new agent "${spec.name}" - mutates the pantheon (9 artifacts incl. native def)`,
    rationale,
  });

  return Response.json({
    ok: true,
    verdict: "NEW",
    intentId,
    expiresAt,
    rationale,
    spec: { name: spec.name, slug: spec.slug, role: spec.role },
    // display-only plan snapshot so the inline create-confirm (t-130) can show
    // exactly what will land on disk before the user confirms.
    plan: plan.map((f) => ({ label: f.label, path: f.path, action: f.action, zone: f.zone })),
  });
}
