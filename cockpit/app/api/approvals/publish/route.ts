import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  assertOutwardIntentApproved,
  claimOutwardIntentForExecution,
  isOutwardKind,
  OutwardGateError,
  type OutwardKind,
  type OutwardSpec,
} from "@/lib/outwardGate";
import { getPublisher, listChannels } from "@/lib/publishers/registry";
import { PublishValidationError } from "@/lib/publishers/types";
import { readKeysEnv } from "@/lib/keysEnv";
import { alertOwner } from "@/lib/alerts";
import { APPROVALS_FILE, readApprovals } from "@/lib/agentForge";
import { writeJsonAtomic } from "@/lib/jsonStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * EXECUTE an outward post/send intent (post.publish | message.send). This is the
 * SOLE sanctioned outward path (t-1783072719821, rewired for t-223's pluggable
 * poster). It refuses to send unless a matching owner-APPROVED, un-expired,
 * un-executed intent backs the call, and it is the ONLY caller of an
 * adapter's publish(). The raw send/post tool paths stay separately denied to
 * every agent in agent-permissions.json default.deny.
 *
 * ANTI-SWAP GUARANTEE: the request body carries NO content/channel/target.
 * The only send-truth is `intent.spec`, read fresh from approvals.json AFTER
 * the gate check - a caller cannot swap in different copy or a different
 * destination than what the user actually approved.
 *
 * MODES: "dry-run" (default, fail-safe) returns the would-send payload and
 * never claims/publishes - the previous route's preventive behavior, kept
 * permanently. "live" runs the real pipe: claim (at-most-once burn) ->
 * adapter.publish -> persist PublishResult, or a SANITIZED executeError on
 * failure (the approval stays burnt either way - re-stage to retry).
 */
export async function POST(req: Request) {
  let body: { intentId?: string; kind?: string; mode?: "live" | "dry-run" };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }

  const intentId = body.intentId;
  if (!intentId) return Response.json({ ok: false, error: "intentId required" }, { status: 400 });

  const mode = body.mode ?? "dry-run"; // fail-safe default: never send by accident
  if (mode !== "live" && mode !== "dry-run") {
    return Response.json({ ok: false, error: 'mode must be "live" or "dry-run"' }, { status: 400 });
  }

  const expectedKind: OutwardKind | undefined = isOutwardKind(body.kind) ? body.kind : undefined;

  // ── 1. THE GATE (unchanged contract) ────────────────────────────────────────
  let intent;
  try {
    intent = assertOutwardIntentApproved(intentId, expectedKind);
  } catch (err) {
    if (err instanceof OutwardGateError) {
      return Response.json({ ok: false, error: err.message, code: err.code }, { status: 403 });
    }
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }

  // send-truth is intent.spec ONLY - the request body's content/channel/target
  // (if a caller tried to sneak any in) are never read past this point.
  const spec = intent.spec as OutwardSpec;

  const refuse = (message: string, code: string, extra: Record<string, unknown> = {}) => {
    alertOwner("legal", "warn", `outward publish refused: ${message}`, {
      dedupeKey: `legal:outward-publish:${intentId}:${code}`,
    });
    return Response.json({ ok: false, error: message, code, ...extra }, { status: 403 });
  };

  // ── 2. registry dispatch ────────────────────────────────────────────────────
  const adapter = getPublisher(spec.channel);
  if (!adapter) {
    return refuse(
      `no publisher registered for channel "${spec.channel}" (known: ${listChannels().join(", ")})`,
      "unknown-channel",
    );
  }

  // ── 3. creds - fail closed, names only, never the values ───────────────────
  const creds = readKeysEnv(adapter.requiredEnv);
  const missing = adapter.requiredEnv.filter((name) => !creds[name]);
  if (missing.length > 0) {
    return refuse(`missing credentials for ${adapter.channel}: ${missing.join(", ")}`, "needs-setup", { missing });
  }

  // ── 4. adapter-level validation (TOCTOU re-check; stage already ran this) ───
  try {
    adapter.validate(spec);
  } catch (err) {
    const msg = err instanceof PublishValidationError ? err.message : (err as Error).message;
    return refuse(msg, "invalid-spec");
  }

  // ── 5. content pinning - the approved artifact must not have drifted ───────
  if (spec.contentRef) {
    if (!spec.contentSha256) {
      return refuse(`intent ${intentId} has a contentRef but no pinned contentSha256`, "content-drift");
    }
    let onDisk: string;
    try {
      onDisk = readFileSync(spec.contentRef, "utf-8");
    } catch (err) {
      return refuse(`cannot read contentRef ${spec.contentRef}: ${(err as Error).message}`, "content-drift");
    }
    const actualSha256 = createHash("sha256").update(onDisk).digest("hex");
    if (actualSha256 !== spec.contentSha256) {
      return refuse(
        `content drift on ${spec.contentRef}: approved sha256 ${spec.contentSha256} != current ${actualSha256}`,
        "content-drift",
      );
    }
  }

  // ── 6. dry-run: return would-send, touch nothing ────────────────────────────
  if (mode === "dry-run") {
    return Response.json({
      ok: true,
      dryRun: true,
      intentId,
      channel: adapter.channel,
      wouldSend: { target: spec.target, content: spec.content, agent: spec.agent },
    });
  }

  // ── 7. live: at-most-once claim, THEN publish ───────────────────────────────
  let claimed;
  try {
    claimed = claimOutwardIntentForExecution(intentId);
  } catch (err) {
    if (err instanceof OutwardGateError) {
      return Response.json({ ok: false, error: err.message, code: err.code }, { status: 403 });
    }
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }

  try {
    const result = await adapter.publish(spec, creds);
    // whitelist-copy: never persist or return a raw adapter/platform response -
    // a sloppy adapter echoing auth headers must not land them in approvals.json
    const publishResult = { platformPostId: result.platformPostId, url: result.url };
    persistIntentField(intentId, "publishResult", publishResult);
    return Response.json({
      ok: true,
      executed: intentId,
      kind: claimed.kind,
      channel: adapter.channel,
      result: publishResult,
    });
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const sanitized = sanitizeCreds(raw, creds);
    persistIntentField(intentId, "executeError", sanitized);
    alertOwner("legal", "critical", `outward publish FAILED (approval burnt): ${sanitized}`, {
      dedupeKey: `legal:outward-publish-fail:${intentId}`,
    });
    return Response.json({ ok: false, error: sanitized, code: "publish-failed" }, { status: 502 });
  }
}

/** Strip every loaded credential VALUE out of a message before it is ever persisted or returned. */
function sanitizeCreds(message: string, creds: Record<string, string>): string {
  let out = message;
  for (const value of Object.values(creds)) {
    if (!value) continue;
    out = out.split(value).join("[REDACTED]");
  }
  return out;
}

/** Read-mutate-write a single field onto the (already-claimed) intent record. */
function persistIntentField(intentId: string, field: "publishResult" | "executeError", value: unknown): void {
  const store = readApprovals();
  const rec = store.approvals.find((a) => a.id === intentId);
  if (!rec) return; // shouldn't happen - claim just confirmed it exists
  (rec as unknown as Record<string, unknown>)[field] = value;
  writeJsonAtomic(APPROVALS_FILE, store);
}
