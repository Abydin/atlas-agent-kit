import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { paths } from "@/lib/paths";
import { writeJsonAtomic } from "@/lib/jsonStore";
import {
  validateAgentSpec,
  removePantheonRow,
  removeVoices,
  removeCharacterPrompt,
  removeRelationshipsJson,
  removeModelRouting,
  removeAgentPermissions,
  type AgentSpec,
} from "@/lib/agentWriter";
import {
  VOICES_FILE,
  PROMPTS_FILE,
  MANIFEST_FILE,
  APPROVALS_FILE,
  AGENT_PERMISSIONS_FILE,
  agentDir,
  nativeDefPath,
  readText,
  readJson,
  readManifest,
  allowedVoices,
  existingNames,
  coerceSpec,
  planArtifacts,
  readApprovals,
  sweepApprovals,
  stageIntent,
  type FileOp,
} from "@/lib/agentForge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function writeJson(p: string, obj: unknown) {
  writeJsonAtomic(p, obj);
}

/* ── GET: form metadata (real-data selects + name availability + manifest) ── */
export async function GET() {
  return Response.json({
    voices: allowedVoices(),
    taken: existingNames(),
    statuses: ["core", "active", "future"],
    // manifest-tracked agents only - DELETE below is manifest-driven (t-130),
    // so this is exactly the set of agents the UI can offer to delete.
    manifest: readManifest().created,
  });
}

/**
 * Apply a fresh plan with the rollback journal + manifest. Synchronous, no
 * awaits. Throws after rolling back this call's writes on any failure.
 * This is the single chokepoint where Agent Builder artifacts hit disk.
 */
function applyArtifacts(spec: AgentSpec, plan: FileOp[]): string[] {
  const undo: Array<() => void> = [];
  const writtenPaths: string[] = [];
  try {
    for (const op of plan) {
      if (op.action === "modify") {
        const before = op.before ?? "";
        undo.push(() => writeFileSync(op.path, before, "utf-8"));
        writeFileSync(op.path, op.after, "utf-8");
      } else {
        // create - may need a fresh directory tree
        const dir = path.dirname(op.path);
        const createdDir = !existsSync(dir);
        const rootCreated = op.path.startsWith(agentDir(spec.slug))
          ? agentDir(spec.slug)
          : dir;
        if (createdDir) mkdirSync(dir, { recursive: true });
        undo.push(() => {
          // remove the file; if we created the agent dir tree, drop it whole
          if (op.path.startsWith(agentDir(spec.slug)) && existsSync(agentDir(spec.slug))) {
            rmSync(agentDir(spec.slug), { recursive: true, force: true });
          } else {
            rmSync(op.path, { force: true });
            if (createdDir && existsSync(rootCreated)) {
              rmSync(rootCreated, { recursive: true, force: true });
            }
          }
        });
        writeFileSync(op.path, op.after, "utf-8");
      }
      writtenPaths.push(op.path);
    }
  } catch (err) {
    // roll back this call's writes, newest first
    for (const fn of undo.reverse()) {
      try {
        fn();
      } catch {
        /* best-effort rollback */
      }
    }
    throw err;
  }

  // record manifest (undo record for the un-git-tracked native def)
  const manifest = readManifest();
  manifest.created.push({
    name: spec.name,
    slug: spec.slug,
    createdAt: new Date().toISOString(),
    paths: writtenPaths,
  });
  writeJson(MANIFEST_FILE, manifest);
  return writtenPaths;
}

/**
 * EXECUTE - apply a staged, approved intent. No spec in the request; everything
 * is re-derived from the stored intent. Fail-closed at every guard. Synchronous
 * read => write window (no awaits) so the executedAt idempotency guard can't
 * race the requester's poller.
 */
function handleExecute(intentId: string | undefined): Response {
  if (!intentId) return Response.json({ ok: false, error: "intentId required" }, { status: 400 });

  const store = readApprovals();
  const sweptChanged = sweepApprovals(store);
  const intent = store.approvals.find((a) => a.id === intentId);

  if (!intent) {
    if (sweptChanged) writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: "intent not found" }, { status: 404 });
  }
  if (intent.kind !== "agentbuilder.create") {
    if (sweptChanged) writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: "intent is not an agent-builder intent" }, { status: 400 });
  }
  // idempotency: a once-executed intent never runs again
  if (intent.executedAt) {
    if (sweptChanged) writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: "intent already executed", executedAt: intent.executedAt }, { status: 409 });
  }
  // fail-closed: expired (incl. just-swept) and denied never execute
  if (intent.status === "expired") {
    if (sweptChanged) writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: "intent expired" }, { status: 409 });
  }
  if (intent.status !== "approved") {
    if (sweptChanged) writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: `intent not approved (status: ${intent.status})` }, { status: 409 });
  }

  // TOCTOU: re-validate AND re-plan fresh from the stored spec. The stored plan
  // is display-only; never apply a frozen stage-time plan.
  const spec = coerceSpec(intent.spec as Partial<AgentSpec>);
  if (!spec) {
    intent.executeError = "stored spec invalid";
    writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: "stored spec invalid" }, { status: 422 });
  }
  const v = validateAgentSpec(spec, { existingNames: existingNames(), allowedVoices: allowedVoices() });
  if (!v.ok) {
    intent.executeError = `revalidation failed: ${v.errors.join(" · ")}`;
    writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: "revalidation failed", errors: v.errors }, { status: 422 });
  }

  let writtenPaths: string[];
  try {
    const plan = planArtifacts(spec);
    writtenPaths = applyArtifacts(spec, plan);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    intent.executeError = `execute failed, rolled back: ${msg}`;
    writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: `write failed, rolled back: ${msg}` }, { status: 500 });
  }

  intent.executedAt = new Date().toISOString();
  intent.executeError = undefined;
  writeJsonAtomic(APPROVALS_FILE, store);

  return Response.json({ ok: true, created: spec.name, slug: spec.slug, paths: writtenPaths, intentId });
}

/* ── POST: dryRun | stage | execute ──────────────────────────────────────── */
export async function POST(req: Request) {
  let body: { action?: string; spec?: Partial<AgentSpec>; intentId?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }

  const action = body.action;

  // execute carries no spec - branch before spec coercion
  if (action === "execute") return handleExecute(body.intentId);

  const spec = coerceSpec(body.spec);
  if (!spec) return Response.json({ ok: false, error: "spec required" }, { status: 400 });

  const v = validateAgentSpec(spec, {
    existingNames: existingNames(),
    allowedVoices: allowedVoices(),
  });
  if (!v.ok) {
    return Response.json({ ok: false, error: "validation failed", errors: v.errors }, { status: 422 });
  }

  let plan: FileOp[];
  try {
    plan = planArtifacts(spec);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: `plan failed: ${msg}` }, { status: 500 });
  }

  if (action === "dryRun") {
    return Response.json({
      ok: true,
      dryRun: true,
      diff: plan.map((f) => ({
        label: f.label,
        path: f.path,
        action: f.action,
        zone: f.zone,
        after: f.after,
      })),
    });
  }

  if (action !== "stage") {
    return Response.json({ ok: false, error: "action must be 'dryRun', 'stage', or 'execute'" }, { status: 400 });
  }

  // ── stage: write a pending intent, NO artifacts ───────────────────────────
  const { intentId, expiresAt } = stageIntent(spec, plan, {
    agent: "Hephaestus",
    agentColor: "#E8590C",
    actionLabel: `Create new agent "${spec.name}" - mutates the pantheon (9 artifacts incl. native def)`,
  });

  return Response.json({ ok: true, staged: true, intentId, expiresAt });
}

/* ── DELETE: manifest-driven inverse ─────────────────────────────────────── */
export async function DELETE(req: Request) {
  const key = (new URL(req.url).searchParams.get("name") || "").trim().toLowerCase();
  if (!key) return Response.json({ ok: false, error: "name required" }, { status: 400 });

  const manifest = readManifest();
  const idx = manifest.created.findIndex(
    (e) => e.name.toLowerCase() === key || e.slug.toLowerCase() === key,
  );
  if (idx === -1) {
    return Response.json({ ok: false, error: `no created agent "${key}" in manifest` }, { status: 404 });
  }
  const entry = manifest.created[idx];
  // a spec stub is enough for the removers (they key on name/slug only)
  const stub = { name: entry.name, slug: entry.slug } as AgentSpec;
  const removed: string[] = [];

  try {
    // 1. PANTHEON row + count
    const pantheonMd = readText(paths.pantheon);
    writeFileSync(paths.pantheon, removePantheonRow(pantheonMd, stub), "utf-8");
    removed.push("PANTHEON.md row");

    // 2. voices.json key
    const voicesObj = readJson<{ agents: Record<string, unknown> }>(VOICES_FILE);
    writeJson(VOICES_FILE, removeVoices(voicesObj, stub));
    removed.push("voices.json key");

    // 3. character_prompts.json key
    const promptsObj = readJson<{ prompts: Record<string, unknown> }>(PROMPTS_FILE);
    writeJson(PROMPTS_FILE, removeCharacterPrompt(promptsObj, stub));
    removed.push("character_prompts.json key");

    // 4. relationships.json key (text-level, format-preserving)
    const relText = readText(paths.agentRelationships);
    writeFileSync(paths.agentRelationships, removeRelationshipsJson(relText, stub), "utf-8");
    removed.push("relationships.json key");

    // 5. config/model-routing.json entry (text-level, format-preserving)
    const routingText = readText(paths.modelRouting);
    writeFileSync(paths.modelRouting, removeModelRouting(routingText, stub), "utf-8");
    removed.push("model-routing.json entry");

    // 6. cockpit/config/agent-permissions.json entry (text-level, format-preserving)
    const permsText = readText(AGENT_PERMISSIONS_FILE);
    writeFileSync(AGENT_PERMISSIONS_FILE, removeAgentPermissions(permsText, stub), "utf-8");
    removed.push("agent-permissions.json entry");

    // 7. agents/<slug>/ dir
    if (existsSync(agentDir(entry.slug))) {
      rmSync(agentDir(entry.slug), { recursive: true, force: true });
      removed.push("agents/<slug>/");
    }

    // 8. ~/.claude/agents/<slug>.md native def
    if (existsSync(nativeDefPath(entry.slug))) {
      rmSync(nativeDefPath(entry.slug), { force: true });
      removed.push("native def");
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: `delete failed: ${msg}`, removed }, { status: 500 });
  }

  // 9. drop manifest entry
  manifest.created.splice(idx, 1);
  writeJson(MANIFEST_FILE, manifest);
  removed.push("manifest entry");

  return Response.json({ ok: true, deleted: entry.name, removed });
}
