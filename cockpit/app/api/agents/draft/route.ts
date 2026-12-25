import { readFileSync } from "node:fs";
import path from "node:path";
import { ATLAS_HOME } from "@/lib/paths";
import { loadAgents } from "@/lib/pantheon";
import {
  type Runtime,
  readRuntime,
  isClaudeCapped,
  callClaudeWithFailover,
  callOpenRouterPython,
} from "@/lib/model";
import { slugify } from "@/lib/agentWriter";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VOICES_FILE = path.join(ATLAS_HOME, "voice", "voices.json");
const ASK_SCRIPT = path.join(ATLAS_HOME, "scripts", "atlas_ask.py");

function allowedVoices(): string[] {
  try {
    const v = JSON.parse(readFileSync(VOICES_FILE, "utf-8")) as {
      agents: Record<string, { voice?: string }>;
    };
    return Array.from(
      new Set(Object.values(v.agents).map((g) => g.voice).filter(Boolean) as string[]),
    );
  } catch {
    return [];
  }
}

/** Pull the first balanced JSON object out of a model reply (handles ```json fences). */
function extractJson(text: string): unknown | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < candidate.length; i++) {
    const c = candidate[i];
    if (c === "{") depth++;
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

function buildPrompt(brief: string, voices: string[], taken: string[]): string {
  return `You are Atlas, drafting a new role-agent ("agent") for the user's pantheon - a roster of Greek/mythological deities, each a specialist sub-agent.

An agent bundle has: a display name (a fitting deity), a tmux-safe slug, a one-line role, a soul (trait/sound/secret/shadow/needs), a speech-rule character prompt, and persona body prose.

TASK: For the role brief below, WEB-SEARCH to identify the single best-fitting mythological/deity archetype (Greek preferred; another pantheon only if clearly better), then draft the full bundle in that deity's character.

ROLE BRIEF: "${brief}"

CONSTRAINTS:
- Do NOT reuse any of these existing names (case-insensitive): ${taken.join(", ") || "(none)"}.
- "suggestedVoice" MUST be exactly one of these kokoro voice ids: ${voices.join(", ")}. Pick one matching the deity's gender/character.
- "suggestedColor" must be a #RRGGBB hex.
- "status" must be one of: core, active, future (use "active" unless told otherwise).
- "slug" must be lowercase letters/digits/hyphens, starting with a letter (the deity's name, lowercased).
- "body" is markdown persona prose (a few short paragraphs: who they are, what they do, boundaries, who they report to - Atlas).
- "characterPrompt" gives concrete speech rules so the agent's text drips with character.

Reply with ONLY a JSON object (no prose, no markdown fences) of this exact shape:
{
  "name": "Deity",
  "slug": "deity",
  "role": "short role line",
  "status": "active",
  "suggestedColor": "#RRGGBB",
  "suggestedVoice": "<one of the allowed voices>",
  "description": "one-line description for the subagent registry",
  "body": "markdown persona body",
  "characterPrompt": "speech-rule system prompt",
  "soul": { "trait": "", "sound": "", "secret": "", "shadow": "", "needs": "", "fx": "warm", "line": "", "speed": 1.0 },
  "relationships": { "bonds": [], "respects": [], "tense": [], "conflict": [], "distant": [], "secret_influence": "", "shadow_trigger": "" },
  "rationale": "I chose <deity> because ... (2-3 sentences)"
}`;
}

export async function POST(req: Request) {
  let body: { brief?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const brief = String(body.brief ?? "").trim();
  if (!brief) return Response.json({ ok: false, error: "brief required" }, { status: 400 });

  const voices = allowedVoices();
  const taken = loadAgents().map((g) => g.name);
  const prompt = buildPrompt(brief, voices, taken);

  const rt: Runtime = readRuntime();
  const capped = isClaudeCapped(rt);

  let raw: string;
  let failedOver = false;
  try {
    if (capped) {
      // capped: OpenRouter shim (no live web search, but still drafts from knowledge)
      raw = await callOpenRouterPython(prompt, [{ role: "user", content: brief }], ASK_SCRIPT);
    } else {
      // Atlas via claude headless, WebSearch enabled so it can research the archetype.
      // t-311: a live usage-wall hit mid-request fails over to OpenRouter (loses
      // WebSearch, same degradation the capped branch above already accepts) instead
      // of a bare 502 - see callClaudeWithFailover; any other failure still 502s.
      const result = await callClaudeWithFailover(prompt, [{ role: "user", content: brief }], ASK_SCRIPT, {
        allowedTools: ["WebSearch"],
        timeoutMs: 180_000,
      });
      raw = result.answer;
      failedOver = result.failedOver;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: `draft failed: ${msg}` }, { status: 502 });
  }

  const parsed = extractJson(raw) as Record<string, unknown> | null;
  if (!parsed) {
    return Response.json(
      { ok: false, error: "could not parse a draft from Atlas", raw: raw.slice(0, 2000) },
      { status: 502 },
    );
  }

  // normalise into the form's field shape; guarantee a tmux-safe slug
  const name = String(parsed.name ?? "").trim();
  const draft = {
    name,
    slug: String(parsed.slug ?? slugify(name)).trim().toLowerCase() || slugify(name),
    role: String(parsed.role ?? "").trim(),
    status: String(parsed.status ?? "active"),
    color: String(parsed.suggestedColor ?? parsed.color ?? "").trim(),
    voice: String(parsed.suggestedVoice ?? parsed.voice ?? "").trim(),
    description: String(parsed.description ?? "").trim(),
    body: String(parsed.body ?? ""),
    characterPrompt: String(parsed.characterPrompt ?? ""),
    soul: parsed.soul ?? {},
    relationships: parsed.relationships ?? {},
  };
  const rationale = String(parsed.rationale ?? "");

  return Response.json({ ok: true, draft, rationale, capped: capped || failedOver });
}
