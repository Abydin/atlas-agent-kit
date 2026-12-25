/**
 * agentWriter - pure helpers for the Agent Builder (t-099).
 *
 * No filesystem access lives here. Every function takes data in and returns
 * data out so correctness is unit-tested, not clicked. The route layer
 * (api/agents/builder) owns all reads/writes and calls these to compute content.
 */

export type AgentStatus = "core" | "active" | "future";

export interface AgentSoul {
  trait: string;
  sound: string;
  secret: string;
  shadow: string;
  needs: string;
  fx: string;
  line: string;
  speed: number;
}

export interface AgentRelationships {
  bonds?: string[];
  respects?: string[];
  tense?: string[];
  conflict?: string[];
  distant?: string[];
  secret_influence?: string;
  shadow_trigger?: string;
}

export type AgentModel = "opus" | "sonnet" | "haiku";

/** the capped route target for config/model-routing.json; "defer" = never spawn while capped */
export type ModelCapped = { provider: "claude" | "local" | "openrouter"; model?: string } | "defer";

export interface AgentSpec {
  name: string; // display name, e.g. "Testbot"
  slug: string; // lowercase id / tmux session suffix, e.g. "testbot"
  role: string;
  status: AgentStatus;
  color: string; // #RRGGBB
  voice: string; // kokoro voice id
  reportsTo: string; // default "Atlas"
  description: string; // one-line; used in the native-def description frontmatter
  body: string; // persona prose (AGENT.md body + native def body)
  characterPrompt: string; // speech-rule system prompt
  soul: AgentSoul;
  relationships: AgentRelationships;
  model: AgentModel; // native-def `model:` frontmatter + model-routing "normal" tier
  modelCapped: ModelCapped; // model-routing "capped" tier
  tools: string[]; // native-def `tools:` frontmatter allowlist - never empty
  denyExtra: string[]; // cockpit/config/agent-permissions.json per-agent deny-only additions
}

export type ValidationResult =
  | { ok: true }
  | { ok: false; errors: string[] };

const RESERVED = new Set(["atlas", "zeus", "agent", "agents"]);
const SLUG_RE = /^[a-z][a-z0-9-]*$/; // tmux-safe: starts alpha, no spaces/flags
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const STATUSES: AgentStatus[] = ["core", "active", "future"];

export interface ValidateOpts {
  existingNames: string[];
  allowedVoices: string[];
}

/** Validate an agent spec. Pure - caller supplies the existing names + voice set. */
export function validateAgentSpec(spec: AgentSpec, opts: ValidateOpts): ValidationResult {
  const errors: string[] = [];

  if (!spec.name?.trim()) errors.push("name is required");
  if (!spec.slug || !SLUG_RE.test(spec.slug)) {
    errors.push(
      "slug must be tmux-safe: lowercase letters/digits/hyphens, starting with a letter",
    );
  }
  if (spec.slug && RESERVED.has(spec.slug.toLowerCase())) {
    errors.push(`slug "${spec.slug}" is reserved`);
  }
  if (spec.name && RESERVED.has(spec.name.toLowerCase())) {
    errors.push(`name "${spec.name}" is reserved`);
  }

  const lowerExisting = opts.existingNames.map((n) => n.toLowerCase());
  if (spec.name && lowerExisting.includes(spec.name.toLowerCase())) {
    errors.push(`an agent named "${spec.name}" already exists`);
  }
  if (spec.slug && lowerExisting.includes(spec.slug.toLowerCase())) {
    errors.push(`an agent with slug "${spec.slug}" already exists`);
  }

  if (!spec.role?.trim()) errors.push("role is required");
  if (!spec.color || !HEX_RE.test(spec.color)) errors.push("color must be a #RRGGBB hex value");
  if (!spec.voice || !opts.allowedVoices.includes(spec.voice)) {
    errors.push("voice must be one of the kokoro voices");
  }
  if (!STATUSES.includes(spec.status)) {
    errors.push(`status must be one of: ${STATUSES.join(", ")}`);
  }
  if (!spec.reportsTo?.trim()) errors.push("reports_to is required");
  if (!spec.body?.trim()) errors.push("body is required");

  const MODELS: AgentModel[] = ["opus", "sonnet", "haiku"];
  if (!MODELS.includes(spec.model)) errors.push(`model must be one of: ${MODELS.join(", ")}`);
  if (!Array.isArray(spec.tools) || spec.tools.length === 0) {
    errors.push("tools must be a non-empty array (native-def allowlist)");
  }
  if (!Array.isArray(spec.denyExtra)) errors.push("denyExtra must be an array");
  if (spec.modelCapped !== "defer") {
    const mc = spec.modelCapped;
    if (!mc || typeof mc !== "object" || !["claude", "local", "openrouter"].includes(mc.provider)) {
      errors.push('modelCapped must be "defer" or { provider: claude|local|openrouter, model? }');
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true };
}

/** Derive a tmux-safe slug from a free-text name. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/* ── repo/git artifacts (pure string renderers) ──────────────────────────── */

/** agents/<slug>/AGENT.md - persona source of truth. */
export function renderAgentMd(spec: AgentSpec): string {
  const fm = [
    "---",
    `agent: ${spec.name}`,
    `role: ${spec.role}`,
    `status: ${spec.status}`,
    `color: "${spec.color}"`,
    `voice: ${spec.voice}`,
    `reports_to: ${spec.reportsTo}`,
    "---",
  ].join("\n");
  return `${fm}\n\n${spec.body.trim()}\n`;
}

/** agents/<slug>/skills/learned.md - empty lessons seed. */
export function renderLearnedMd(spec: AgentSpec): string {
  return [
    `# ${spec.name} - learned skills`,
    "",
    "> Auto-distilled from completed tasks by the Slice-5 learning loop (local model, $0). Newest first.",
    "",
    "---",
    "",
  ].join("\n");
}

/**
 * ~/.claude/agents/<slug>.md - native subagent def (NOT git-tracked).
 *
 * Fixes the four template defects (spec §6):
 * 6.0 - always emits `tools` + `model` frontmatter (never inherits ambient
 *       default / falls to routing `default` = local qwen).
 * 6.1 - no dead "Agent"-dispatch recursion instruction; gaps are EMITted.
 * 6.2 - no duplicated research-routing blob; one pointer line to SPINE.md.
 * 6.3 - inlines the soul essence (trait + shadow) as a template constant
 *       instead of an unreliable "go read voices.json" instruction.
 * 6.4 - only documented frontmatter fields (name/description/tools/model);
 *       no cargo-culted `effort`.
 */
export function renderNativeDef(spec: AgentSpec): string {
  const fm = [
    "---",
    `name: ${spec.slug}`,
    `description: ${spec.description}`,
    `tools: ${spec.tools.join(", ")}`,
    `model: ${spec.model}`,
    "---",
  ].join("\n");

  const body = spec.body.trim();
  const footer = [
    "## Operating rules (template-owned; identical for every agent)",
    "- Research routing: route all web/platform fetches through `agent-reach` (`agent-reach doctor --json` first). Full policy: $ATLAS_HOME/agents/SPINE.md#research-routing.",
    "- Capability gap: EMIT `gap: {gap, task_context}` in your result and stop - do NOT dispatch other agents (subagents cannot spawn subagents). Atlas routes gaps to Hermes.",
    '- Completion: as your FINAL action run `python3 $ATLAS_HOME/scripts/ledger_append.py --task <id> --status done|failed|blocked --summary "<line>"`. Emit the claim; never edit the board.',
  ].join("\n");

  return `${fm}\n\nYou are **${spec.name}**, ${spec.role}. ${spec.soul.trait}\n\n${body}\n\nShadow: ${spec.soul.shadow} - name it when it trips.\n\n${footer}\n`;
}

/* ── PANTHEON.md roster-table surgery ────────────────────────────────────── */

const AGENTS_COUNT_RE = /(>\s*\*\*)(\d+)(\s*agents\.\*\*)/;

function pantheonRow(spec: AgentSpec): string {
  return `| ${spec.name} | ${spec.status} | ${spec.role} | \`${spec.color}\` | \`${spec.voice}\` | \`${spec.slug}/AGENT.md\` |`;
}

/** Insert the agent's roster row after the last table row, and bump the count. */
export function insertPantheonRow(md: string, spec: AgentSpec): string {
  const lines = md.split("\n");
  const quoteIdx = lines.findIndex((l) => AGENTS_COUNT_RE.test(l));
  if (quoteIdx === -1) {
    throw new Error("PANTHEON.md: could not find the '> **NN agents.**' count line");
  }
  // Walk backwards from the count line to the last roster row (a `|...|` line).
  let lastRow = -1;
  for (let i = quoteIdx - 1; i >= 0; i--) {
    if (lines[i].trim().startsWith("|")) {
      lastRow = i;
      break;
    }
  }
  if (lastRow === -1) throw new Error("PANTHEON.md: could not find the roster table");

  lines.splice(lastRow + 1, 0, pantheonRow(spec));

  // count line index shifted by the insert
  const newQuoteIdx = quoteIdx + 1;
  lines[newQuoteIdx] = lines[newQuoteIdx].replace(
    AGENTS_COUNT_RE,
    (_m, p1, n, p3) => `${p1}${parseInt(n, 10) + 1}${p3}`,
  );
  return lines.join("\n");
}

/** Remove the agent's roster row and decrement the count. Inverse of insert. */
export function removePantheonRow(md: string, spec: AgentSpec): string {
  const rowFile = `\`${spec.slug}/AGENT.md\``;
  const lines = md.split("\n");
  const rowIdx = lines.findIndex(
    (l) => l.trim().startsWith("|") && l.includes(rowFile),
  );
  if (rowIdx !== -1) lines.splice(rowIdx, 1);

  const quoteIdx = lines.findIndex((l) => AGENTS_COUNT_RE.test(l));
  if (quoteIdx !== -1) {
    lines[quoteIdx] = lines[quoteIdx].replace(
      AGENTS_COUNT_RE,
      (_m, p1, n, p3) => `${p1}${parseInt(n, 10) - 1}${p3}`,
    );
  }
  return lines.join("\n");
}

/* ── JSON merges (return a new object; FS layer serializes) ──────────────── */

type Dict = Record<string, unknown>;

/** voice/voices.json - append the agent's soul block under agents. */
export function upsertVoices<T extends { agents: Dict }>(obj: T, spec: AgentSpec): T {
  const block = {
    voice: spec.voice,
    speed: spec.soul.speed,
    fx: spec.soul.fx,
    trait: spec.soul.trait,
    sound: spec.soul.sound,
    secret: spec.soul.secret,
    shadow: spec.soul.shadow,
    needs: spec.soul.needs,
    line: spec.soul.line,
  };
  return { ...obj, agents: { ...obj.agents, [spec.slug]: block } };
}

export function removeVoices<T extends { agents: Dict }>(obj: T, spec: AgentSpec): T {
  const agents = { ...obj.agents };
  delete agents[spec.slug];
  return { ...obj, agents };
}

/** voice/character_prompts.json - append the speech-rule prompt under prompts. */
export function upsertCharacterPrompt<T extends { prompts: Dict }>(obj: T, spec: AgentSpec): T {
  return { ...obj, prompts: { ...obj.prompts, [spec.slug]: spec.characterPrompt } };
}

export function removeCharacterPrompt<T extends { prompts: Dict }>(obj: T, spec: AgentSpec): T {
  const prompts = { ...obj.prompts };
  delete prompts[spec.slug];
  return { ...obj, prompts };
}

/**
 * agents/relationships.json is hand-formatted with INLINE primitive arrays
 * (`"bonds": ["a", "b"]`) and some nested-array sections that JSON.stringify
 * would expand - a full parse+reserialize reformats the whole file. So we edit
 * the raw text, touching only the bytes inside the `agents` object and leaving the
 * rest byte-identical. These operate on (and return) the file's JSON string.
 */

/** String-aware index of the brace matching the `{` at openIdx. */
function matchBrace(s: string, openIdx: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = openIdx; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === "\\") i++; // skip escaped char
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function relBlock(spec: AgentSpec): string {
  const r = spec.relationships;
  const arr = (a?: string[]) => `[${(a ?? []).map((s) => JSON.stringify(s)).join(", ")}]`;
  return [
    `    ${JSON.stringify(spec.slug)}: {`,
    `      "bonds": ${arr(r.bonds)},`,
    `      "respects": ${arr(r.respects)},`,
    `      "tense": ${arr(r.tense)},`,
    `      "conflict": ${arr(r.conflict)},`,
    `      "distant": ${arr(r.distant)},`,
    `      "secret_influence": ${JSON.stringify(r.secret_influence ?? "")},`,
    `      "shadow_trigger": ${JSON.stringify(r.shadow_trigger ?? "")}`,
    `    }`,
  ].join("\n");
}

/** Insert the agent as the last entry inside the `agents` object (text-level). */
export function upsertRelationshipsJson(json: string, spec: AgentSpec): string {
  const gi = json.indexOf('"agents"');
  if (gi === -1) throw new Error("relationships.json: no agents object");
  const open = json.indexOf("{", gi);
  const close = matchBrace(json, open);
  if (close === -1) throw new Error("relationships.json: unbalanced agents object");

  // last non-whitespace char before the agents-closing brace
  let j = close - 1;
  while (j > open && /\s/.test(json[j])) j--;
  const empty = json[j] === "{";
  const insertAt = j + 1;
  const block = relBlock(spec);
  const inject = empty ? `\n${block}\n  ` : `,\n${block}`;
  return json.slice(0, insertAt) + inject + json.slice(insertAt);
}

/** Remove the agent's block from the `agents` object (inverse of insert). */
export function removeRelationshipsJson(json: string, spec: AgentSpec): string {
  const keyMarker = `\n    ${JSON.stringify(spec.slug)}: {`;
  const keyIdx = json.indexOf(keyMarker);
  if (keyIdx === -1) return json;
  const open = json.indexOf("{", keyIdx);
  const close = matchBrace(json, open);
  if (close === -1) return json;

  // block spans the key line (its leading newline at keyIdx) through the close brace
  let start = keyIdx; // points at the "\n" before the indent
  let end = close + 1; // just past the "}"

  // drop the separating comma: prefer a preceding comma, else a trailing one
  let p = start - 1;
  while (p > 0 && /[ \t]/.test(json[p])) p--;
  if (json[p] === ",") {
    start = p; // remove ", " before the block (covers ",\n<block>")
  } else {
    let q = end;
    while (q < json.length && /[ \t\n]/.test(json[q]) && json[q] !== ",") q++;
    if (json[q] === ",") end = q + 1;
  }
  return json.slice(0, start) + json.slice(end);
}

/**
 * Generic text-level "insert as the last entry of a `{key}` object" surgery,
 * shared by model-routing and agent-permissions. `keyIdx` locates the exact
 * opening `"` of the target object's key so callers can disambiguate when a
 * key name (e.g. "agents") repeats at different nesting depths in the file.
 */
function insertLastEntry(json: string, keyIdx: number, block: string): string {
  const open = json.indexOf("{", keyIdx);
  const close = matchBrace(json, open);
  if (close === -1) throw new Error("insertLastEntry: unbalanced object");
  let j = close - 1;
  while (j > open && /\s/.test(json[j])) j--;
  const empty = json[j] === "{";
  const insertAt = j + 1;
  const inject = empty ? `\n${block}\n  ` : `,\n${block}`;
  return json.slice(0, insertAt) + inject + json.slice(insertAt);
}

/** Inverse of insertLastEntry: drop the `"slug": { ... }` block, comma-safe. */
function removeEntry(json: string, slug: string, indent = "    "): string {
  const keyMarker = `\n${indent}${JSON.stringify(slug)}: {`;
  const keyIdx = json.indexOf(keyMarker);
  if (keyIdx === -1) return json;
  const open = json.indexOf("{", keyIdx);
  const close = matchBrace(json, open);
  if (close === -1) return json;

  let start = keyIdx;
  let end = close + 1;
  let p = start - 1;
  while (p > 0 && /[ \t]/.test(json[p])) p--;
  if (json[p] === ",") {
    start = p;
  } else {
    let q = end;
    while (q < json.length && /[ \t\n]/.test(json[q]) && json[q] !== ",") q++;
    if (json[q] === ",") end = q + 1;
  }
  return json.slice(0, start) + json.slice(end);
}

/* ── config/model-routing.json (text-level; the file is hand-column-aligned,
   so a JSON.parse+stringify round trip would reformat every existing row -
   surgery only touches the bytes of the inserted entry) ────────────────── */

function modelRoutingBlock(spec: AgentSpec): string {
  const normal = `{ "provider": "claude", "model": "${spec.model}" }`;
  const capped =
    spec.modelCapped === "defer"
      ? `{ "provider": "defer" }`
      : `{ "provider": "${spec.modelCapped.provider}"${spec.modelCapped.model ? `, "model": "${spec.modelCapped.model}"` : ""} }`;
  return `    ${JSON.stringify(spec.slug)}: { "normal": ${normal}, "capped": ${capped} }`;
}

/** Insert the agent's routing entry as the last entry of the top-level `agents` object. */
export function upsertModelRouting(json: string, spec: AgentSpec): string {
  const gi = json.indexOf('"agents"');
  if (gi === -1) throw new Error("model-routing.json: no agents object");
  return insertLastEntry(json, gi, modelRoutingBlock(spec));
}

/** Remove the agent's routing entry. Inverse of upsertModelRouting. */
export function removeModelRouting(json: string, spec: AgentSpec): string {
  return removeEntry(json, spec.slug, "    ");
}

/* ── cockpit/config/agent-permissions.json (text-level; the file contains a
   --escaped `_note` string a JSON.stringify round-trip would
   re-render as a literal em-dash - surgery avoids touching unrelated
   bytes). The file has TWO `"agents"` keys at different nesting depths
   (top-level `agents`, and `cappedReadOnly.agents`) - the top-level one is
   indented exactly 2 spaces, so `\n  "agents": {` disambiguates it. ────── */

function agentPermissionsBlock(spec: AgentSpec): string {
  const deny = spec.denyExtra.length
    ? `[${spec.denyExtra.map((s) => JSON.stringify(s)).join(", ")}]`
    : "[]";
  return [`    ${JSON.stringify(spec.slug)}: {`, `      "deny": ${deny}`, `    }`].join("\n");
}

/** Insert the agent's deny-only entry as the last entry of the top-level `agents` object. */
export function upsertAgentPermissions(json: string, spec: AgentSpec): string {
  const marker = '\n  "agents": {';
  const gi = json.indexOf(marker);
  if (gi === -1) throw new Error('agent-permissions.json: no top-level "agents" object');
  return insertLastEntry(json, gi + 1, agentPermissionsBlock(spec));
}

/** Remove the agent's deny-only entry. Inverse of upsertAgentPermissions. */
export function removeAgentPermissions(json: string, spec: AgentSpec): string {
  return removeEntry(json, spec.slug, "    ");
}
