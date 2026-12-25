import { readFileSync, writeFileSync } from "node:fs";
import { writeJsonAtomic } from "@/lib/jsonStore";
import {
  APPROVALS_FILE,
  learnedPath,
  readApprovals,
  sweepApprovals,
  type FileOp,
} from "@/lib/agentForge";
import {
  validateSkillSpec,
  planSkillArtifacts,
  stageSkillIntent,
  removeDistilledSkill,
  readSkillCatalog,
  writeSkillCatalog,
  computeTrust,
  type SkillSpec,
  type SkillCatalogEntry,
} from "@/lib/skillForge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/* ── spec coercion (mirror coerceSpec) ─────────────────────────────────────── */
function coerceSkillSpec(raw: unknown): SkillSpec | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const prov = (r.provenance ?? {}) as Record<string, unknown>;
  const verifiers = Array.isArray(r.verifiers)
    ? (r.verifiers as Record<string, unknown>[]).map((v) => ({
        agent: String(v.agent ?? "").trim().toLowerCase(),
        verdict: v.verdict == null ? null : String(v.verdict),
        distillation: v.distillation == null ? null : String(v.distillation),
      }))
    : [];
  return {
    agent: String(r.agent ?? "").trim().toLowerCase(),
    requester: String(r.requester ?? "").trim().toLowerCase(),
    name: String(r.name ?? "").trim(),
    type: (r.type === "pattern" ? "pattern" : r.type) as SkillSpec["type"],
    body: String(r.body ?? ""),
    provenance: {
      sourceLessonRef: prov.sourceLessonRef ? String(prov.sourceLessonRef) : undefined,
      researchCitation: prov.researchCitation ? String(prov.researchCitation) : undefined,
    },
    verifiers,
    ...(r.proposalId !== undefined ? { proposalId: Number(r.proposalId) } : {}),
  };
}

const AGENT_COLORS: Record<string, string> = {
  athena: "#818cf8", mnemosyne: "#a78bfa", hephaestus: "#fb923c", hermes: "#fbbf24",
  phobos: "#f87171", ares: "#ef4444", atlas: "#22d3ee",
};

/* ── EXECUTE: apply a staged, approved skill.acquire intent ────────────────── */
function handleExecute(intentId: string | undefined): Response {
  if (!intentId) return Response.json({ ok: false, error: "intentId required" }, { status: 400 });

  const store = readApprovals();
  const swept = sweepApprovals(store);
  const intent = store.approvals.find((a) => a.id === intentId);
  const persist = () => { if (swept) writeJsonAtomic(APPROVALS_FILE, store); };

  if (!intent) { persist(); return Response.json({ ok: false, error: "intent not found" }, { status: 404 }); }
  if (intent.kind !== "skill.acquire") { persist(); return Response.json({ ok: false, error: "intent is not a skill.acquire intent" }, { status: 400 }); }
  if (intent.executedAt) { persist(); return Response.json({ ok: false, error: "intent already executed", executedAt: intent.executedAt }, { status: 409 }); }
  if (intent.status === "expired") { persist(); return Response.json({ ok: false, error: "intent expired" }, { status: 409 }); }
  if (intent.status !== "approved") { persist(); return Response.json({ ok: false, error: `intent not approved (status: ${intent.status})` }, { status: 409 }); }

  const spec = coerceSkillSpec(intent.spec);
  if (!spec) {
    intent.executeError = "stored spec invalid";
    writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: "stored spec invalid" }, { status: 422 });
  }

  // FAIL-CLOSED FENCE at the executor: SoD + denylist + evidence-grounding are
  // re-run here from the stored spec. This is the load-bearing code gate - an
  // intent where requester ∈ verifiers, or a gate-touching body, or ungrounded
  // provenance, NEVER applies even if it somehow reached "approved".
  const v = validateSkillSpec(spec);
  if (!v.ok) {
    intent.executeError = `fence refusal: ${v.errors.join(" · ")}`;
    writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: "fence refusal", errors: v.errors }, { status: 422 });
  }

  // re-plan fresh from disk (TOCTOU): stored plan is display-only
  let plan: FileOp[];
  let block: string;
  try {
    const r = planSkillArtifacts(spec);
    plan = r.plan;
    block = r.block;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    intent.executeError = `plan failed: ${msg}`;
    writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: `plan failed: ${msg}` }, { status: 500 });
  }

  // apply the single learned.md FileOp with rollback, then write the catalog
  const op = plan[0];
  const before = op.before ?? "";
  try {
    writeFileSync(op.path, op.after, "utf-8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    intent.executeError = `write failed: ${msg}`;
    writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: `write failed: ${msg}` }, { status: 500 });
  }

  const entry: SkillCatalogEntry = {
    id: `sk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: spec.name.trim(),
    type: "pattern",
    agent: spec.agent,
    body: spec.body.trim(),
    provenance: spec.provenance,
    requester: spec.requester,
    verifiers: spec.verifiers,
    trustScore: computeTrust(spec),
    status: "active",
    applied: block,
    manifestRef: intentId,
    createdAt: new Date().toISOString(),
    appliedAt: new Date().toISOString(),
  };
  try {
    const cat = readSkillCatalog();
    cat.skills.push(entry);
    writeSkillCatalog(cat);
  } catch (err) {
    // roll back the learned.md write so we never leave a skill applied with no
    // catalog row (which would be unrevocable)
    try { writeFileSync(op.path, before, "utf-8"); } catch { /* best effort */ }
    const msg = err instanceof Error ? err.message : String(err);
    intent.executeError = `catalog write failed, rolled back learned.md: ${msg}`;
    writeJsonAtomic(APPROVALS_FILE, store);
    return Response.json({ ok: false, error: `catalog write failed, rolled back: ${msg}` }, { status: 500 });
  }

  intent.executedAt = new Date().toISOString();
  intent.executeError = undefined;
  writeJsonAtomic(APPROVALS_FILE, store);
  return Response.json({ ok: true, applied: spec.name, agent: spec.agent, skillId: entry.id, path: op.path, intentId });
}

/* ── POST: dryRun | stage | execute ────────────────────────────────────────── */
export async function POST(req: Request) {
  let body: { action?: string; spec?: unknown; intentId?: string };
  try { body = await req.json(); }
  catch { return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 }); }

  if (body.action === "execute") return handleExecute(body.intentId);

  const spec = coerceSkillSpec(body.spec);
  if (!spec) return Response.json({ ok: false, error: "spec required" }, { status: 400 });

  const v = validateSkillSpec(spec);
  if (!v.ok) return Response.json({ ok: false, error: "validation failed", errors: v.errors }, { status: 422 });

  let plan: FileOp[];
  try {
    plan = planSkillArtifacts(spec).plan;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: `plan failed: ${msg}` }, { status: 500 });
  }

  if (body.action === "dryRun") {
    return Response.json({
      ok: true, dryRun: true,
      diff: plan.map((f) => ({ label: f.label, path: f.path, action: f.action, zone: f.zone, after: f.after })),
    });
  }

  if (body.action !== "stage") {
    return Response.json({ ok: false, error: "action must be 'dryRun', 'stage', or 'execute'" }, { status: 400 });
  }

  const { intentId, expiresAt } = stageSkillIntent(spec, plan, {
    agentColor: AGENT_COLORS[spec.requester] ?? "var(--accent)",
    rationale: spec.proposalId ? `from skill proposal #${spec.proposalId}` : undefined,
  });
  return Response.json({ ok: true, staged: true, intentId, expiresAt });
}

/* ── DELETE: revoke - inverse remove from learned.md + catalog status ──────── */
export async function DELETE(req: Request) {
  const id = (new URL(req.url).searchParams.get("id") || "").trim();
  if (!id) return Response.json({ ok: false, error: "skill id required" }, { status: 400 });

  const cat = readSkillCatalog();
  const entry = cat.skills.find((s) => s.id === id);
  if (!entry) return Response.json({ ok: false, error: `no skill "${id}" in catalog` }, { status: 404 });
  if (entry.status !== "active") {
    return Response.json({ ok: false, error: `skill "${id}" is not active (status: ${entry.status})` }, { status: 409 });
  }
  if (!entry.applied) {
    return Response.json({ ok: false, error: "skill has no recorded applied block - cannot safely revoke" }, { status: 422 });
  }

  const p = learnedPath(entry.agent);
  let raw: string;
  try { raw = readFileSync(p, "utf-8"); }
  catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: `cannot read learned.md: ${msg}` }, { status: 500 });
  }

  let after: string;
  try { after = removeDistilledSkill(raw, entry.applied); }
  catch (err) {
    // fail-safe: block not found verbatim - refuse rather than corrupt the file
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: `revoke aborted: ${msg}` }, { status: 409 });
  }

  try { writeFileSync(p, after, "utf-8"); }
  catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: `write failed: ${msg}` }, { status: 500 });
  }

  entry.status = "revoked";
  entry.revokedAt = new Date().toISOString();
  writeSkillCatalog(cat);
  return Response.json({ ok: true, revoked: entry.name, agent: entry.agent, skillId: id });
}
