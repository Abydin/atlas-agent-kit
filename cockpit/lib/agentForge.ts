/**
 * agentForge - shared plumbing for the Agent Builder (t-099) and the agent-forge
 * route (Prometheus, t-1783004680569). File locations, spec coercion, the
 * 9-artifact plan, and the stage-an-intent writer live here so both routes
 * share one source of truth (DRY) rather than diverging.
 *
 * No route-only concerns live here: `execute` (apply-to-disk + rollback
 * journal + manifest) and `DELETE` (manifest-driven inverse) stay in
 * app/api/agents/builder/route.ts - the screen calls those directly.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ATLAS_HOME, CLAUDE_HOME, paths } from "@/lib/paths";
import { loadAgents } from "@/lib/pantheon";
import { writeJsonAtomic } from "@/lib/jsonStore";
import {
  validateAgentSpec,
  renderAgentMd,
  renderLearnedMd,
  renderNativeDef,
  insertPantheonRow,
  upsertVoices,
  upsertCharacterPrompt,
  upsertRelationshipsJson,
  upsertModelRouting,
  upsertAgentPermissions,
  type AgentSpec,
} from "@/lib/agentWriter";

/* ── file locations ──────────────────────────────────────────────────────── */
export const VOICES_FILE = path.join(ATLAS_HOME, "voice", "voices.json");
export const PROMPTS_FILE = path.join(ATLAS_HOME, "voice", "character_prompts.json");
export const MANIFEST_FILE = path.join(ATLAS_HOME, "data", "created-agents.json");
export const APPROVALS_FILE = path.join(ATLAS_HOME, "data", "approvals.json");
export const AGENT_PERMISSIONS_FILE = path.join(ATLAS_HOME, "cockpit", "config", "agent-permissions.json");

export const agentDir = (slug: string) => path.join(ATLAS_HOME, "agents", slug);
export const agentMdPath = (slug: string) => path.join(agentDir(slug), "AGENT.md");
export const learnedPath = (slug: string) => path.join(agentDir(slug), "skills", "learned.md");
export const nativeDefPath = (slug: string) => path.join(CLAUDE_HOME, "agents", `${slug}.md`);

/* ── small fs helpers ────────────────────────────────────────────────────── */
export function readText(p: string): string {
  return readFileSync(p, "utf-8");
}
export function readJson<T>(p: string): T {
  return JSON.parse(readFileSync(p, "utf-8")) as T;
}

/* ── manifest ────────────────────────────────────────────────────────────── */
export interface ManifestEntry {
  name: string;
  slug: string;
  createdAt: string;
  paths: string[]; // every file path this build wrote/created
}
export interface Manifest {
  created: ManifestEntry[];
}
export function readManifest(): Manifest {
  try {
    return readJson<Manifest>(MANIFEST_FILE);
  } catch {
    return { created: [] };
  }
}

/* ── voice set (kokoro voices currently in use) ──────────────────────────── */
export function allowedVoices(): string[] {
  try {
    const v = readJson<{ agents: Record<string, { voice?: string }> }>(VOICES_FILE);
    return Array.from(
      new Set(Object.values(v.agents).map((g) => g.voice).filter(Boolean) as string[]),
    );
  } catch {
    return [];
  }
}

export function existingNames(): string[] {
  const fromRoster = loadAgents().map((g) => g.name);
  const fromManifest = readManifest().created.map((e) => e.name);
  return Array.from(new Set([...fromRoster, ...fromManifest]));
}

/** Agent names and slugs become directory and file names, so they must be plain. */
export const AGENT_NAME_RE = /^[a-z][a-z0-9-]*$/;
export const isValidAgentName = (name: string) => AGENT_NAME_RE.test(name.toLowerCase());

/* ── spec coercion ───────────────────────────────────────────────────────── */
export function coerceSpec(raw: Partial<AgentSpec> | undefined): AgentSpec | null {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.name ?? "").trim();
  const slug = String(raw.slug ?? "").trim().toLowerCase();
  if (!isValidAgentName(name) || (slug !== "" && !AGENT_NAME_RE.test(slug))) return null;
  return {
    name,
    slug,
    role: String(raw.role ?? "").trim(),
    status: (raw.status ?? "active") as AgentSpec["status"],
    color: String(raw.color ?? "").trim(),
    voice: String(raw.voice ?? "").trim(),
    reportsTo: String(raw.reportsTo ?? "Atlas").trim() || "Atlas",
    description: String(raw.description ?? "").trim(),
    body: String(raw.body ?? ""),
    characterPrompt: String(raw.characterPrompt ?? ""),
    soul: {
      trait: String(raw.soul?.trait ?? ""),
      sound: String(raw.soul?.sound ?? ""),
      secret: String(raw.soul?.secret ?? ""),
      shadow: String(raw.soul?.shadow ?? ""),
      needs: String(raw.soul?.needs ?? ""),
      fx: String(raw.soul?.fx ?? "none"),
      line: String(raw.soul?.line ?? ""),
      speed: typeof raw.soul?.speed === "number" ? raw.soul.speed : 1.0,
    },
    relationships: {
      bonds: raw.relationships?.bonds ?? [],
      respects: raw.relationships?.respects ?? [],
      tense: raw.relationships?.tense ?? [],
      conflict: raw.relationships?.conflict ?? [],
      distant: raw.relationships?.distant ?? [],
      secret_influence: raw.relationships?.secret_influence ?? "",
      shadow_trigger: raw.relationships?.shadow_trigger ?? "",
    },
    model: (["opus", "sonnet", "haiku"].includes(String(raw.model)) ? raw.model : "sonnet") as AgentSpec["model"],
    modelCapped: (raw.modelCapped ?? "defer") as AgentSpec["modelCapped"],
    tools: Array.isArray(raw.tools) ? raw.tools.map(String) : [],
    denyExtra: Array.isArray(raw.denyExtra) ? raw.denyExtra.map(String) : [],
  };
}

/* ── artifact plan (shared by dry-run + commit) ──────────────────────────── */
export type FileOp = {
  label: string;
  path: string;
  action: "create" | "modify";
  before: string | null;
  after: string;
  zone: "repo" | "harness";
};

/**
 * Compute the full set of file writes for a spec, reading the current on-disk
 * content of the in-place files so the diff is real. Reads only; writes nothing.
 * Native def is LAST so commit honours the spawn-dependency order: by the time
 * the agent is dispatchable, its routing + permissions entries already exist.
 */
export function planArtifacts(spec: AgentSpec): FileOp[] {
  if (!AGENT_NAME_RE.test(spec.slug)) throw new Error(`invalid agent slug: ${JSON.stringify(spec.slug)}`);
  const voicesObj = readJson<{ agents: Record<string, unknown> }>(VOICES_FILE);
  const promptsObj = readJson<{ prompts: Record<string, unknown> }>(PROMPTS_FILE);
  const relText = readText(paths.agentRelationships);
  const pantheonMd = readText(paths.pantheon);
  const routingText = readText(paths.modelRouting);
  const permsText = readText(AGENT_PERMISSIONS_FILE);

  return [
    {
      label: "AGENT.md (persona)",
      path: agentMdPath(spec.slug),
      action: "create",
      before: null,
      after: renderAgentMd(spec),
      zone: "repo",
    },
    {
      label: "skills/learned.md",
      path: learnedPath(spec.slug),
      action: "create",
      before: null,
      after: renderLearnedMd(spec),
      zone: "repo",
    },
    {
      label: "PANTHEON.md roster row",
      path: paths.pantheon,
      action: "modify",
      before: pantheonMd,
      after: insertPantheonRow(pantheonMd, spec),
      zone: "repo",
    },
    {
      label: "voices.json (soul + voice)",
      path: VOICES_FILE,
      action: "modify",
      before: JSON.stringify(voicesObj, null, 2) + "\n",
      after: JSON.stringify(upsertVoices(voicesObj, spec), null, 2) + "\n",
      zone: "repo",
    },
    {
      label: "character_prompts.json (speech)",
      path: PROMPTS_FILE,
      action: "modify",
      before: JSON.stringify(promptsObj, null, 2) + "\n",
      after: JSON.stringify(upsertCharacterPrompt(promptsObj, spec), null, 2) + "\n",
      zone: "repo",
    },
    {
      label: "relationships.json (pairing)",
      path: paths.agentRelationships,
      action: "modify",
      before: relText,
      after: upsertRelationshipsJson(relText, spec),
      zone: "repo",
    },
    {
      label: "config/model-routing.json (spawn model)",
      path: paths.modelRouting,
      action: "modify",
      before: routingText,
      after: upsertModelRouting(routingText, spec),
      zone: "repo",
    },
    {
      label: "cockpit/config/agent-permissions.json (deny-only)",
      path: AGENT_PERMISSIONS_FILE,
      action: "modify",
      before: permsText,
      after: upsertAgentPermissions(permsText, spec),
      zone: "repo",
    },
    {
      label: "~/.claude/agents native def (chattable)",
      path: nativeDefPath(spec.slug),
      action: "create",
      before: null,
      after: renderNativeDef(spec),
      zone: "harness",
    },
  ];
}

/* ── intent store (shares api/approvals schema; record shape kept in sync) ── */
export type IntentStatus = "pending" | "approved" | "denied" | "expired";
export interface PlanItem {
  label: string;
  path: string;
  action: "create" | "modify";
  zone: string;
}
export interface Intent {
  id: string;
  agent: string;
  agentColor: string;
  action: string;
  tag: string;
  status: IntentStatus;
  createdAt: string;
  resolvedAt?: string;
  kind?: string;
  spec?: unknown;
  plan?: PlanItem[];
  rationale?: string;
  tier?: 0 | 1 | 2;
  expiresAt?: string;
  executedAt?: string;
  executeError?: string;
}
export interface ApprovalsStore { approvals: Intent[] }

/** intent time-to-live: a pending Agent Builder/forge intent past this is fail-closed */
export const INTENT_TTL_MS = 15 * 60 * 1000;

/**
 * Per-kind PENDING TTL overrides (t-223, Athena decision 3). post.publish gets
 * 24h so an overnight-drafted post survives to the user's morning approval;
 * every other kind (skill.acquire, agentbuilder.create, message.send, …) keeps
 * the tight 15-min default. Note this is the PENDING window only - once
 * approved, an outward intent must execute within the short
 * OUTWARD_EXECUTE_WINDOW_MS (outwardGate), so a long-pending post never turns
 * into a long-lived armed approval.
 */
export const INTENT_TTL_BY_KIND: Record<string, number> = {
  "post.publish": 24 * 60 * 60 * 1000,
};

export function intentTtlMs(kind?: string): number {
  return (kind !== undefined && INTENT_TTL_BY_KIND[kind]) || INTENT_TTL_MS;
}

export function readApprovals(): ApprovalsStore {
  try {
    return readJson<ApprovalsStore>(APPROVALS_FILE);
  } catch {
    return { approvals: [] };
  }
}

/** lazy sweep: pending intents past expiresAt become expired (never auto-approve) */
export function sweepApprovals(store: ApprovalsStore): boolean {
  const now = Date.now();
  let changed = false;
  for (const a of store.approvals) {
    if (a.status === "pending" && a.expiresAt && Date.parse(a.expiresAt) < now) {
      a.status = "expired";
      a.resolvedAt = new Date().toISOString();
      changed = true;
    }
  }
  return changed;
}

/**
 * Stage a pending `agentbuilder.create` intent - NO artifacts touch disk here.
 * "Staged" = a full spec + a display-only plan snapshot living in
 * approvals.json with a 15-min TTL. Shared by the manual builder (attributes
 * to Hephaestus) and the forge route (attributes to Prometheus, with a
 * rationale).
 */
export function stageIntent(
  spec: AgentSpec,
  plan: FileOp[],
  opts: { agent: string; agentColor: string; actionLabel: string; rationale?: string },
): { intentId: string; expiresAt: string } {
  const now = Date.now();
  const id = `ap-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const expiresAt = new Date(now + INTENT_TTL_MS).toISOString();
  const intent: Intent = {
    id,
    agent: opts.agent,
    agentColor: opts.agentColor,
    action: opts.actionLabel,
    tag: "destructive",
    status: "pending",
    createdAt: new Date(now).toISOString(),
    kind: "agentbuilder.create",
    spec,
    plan: plan.map((f) => ({ label: f.label, path: f.path, action: f.action, zone: f.zone })),
    ...(opts.rationale ? { rationale: opts.rationale } : {}),
    tier: 1, // reversible local: journal + manifest backstop
    expiresAt,
  };

  const store = readApprovals();
  store.approvals.unshift(intent);
  writeJsonAtomic(APPROVALS_FILE, store);

  return { intentId: id, expiresAt };
}

export { validateAgentSpec };
export type { AgentSpec };
