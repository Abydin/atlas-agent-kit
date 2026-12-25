import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  stageOutwardIntent,
  isOutwardKind,
  OutwardGateError,
  type OutwardKind,
  type OutwardSpec,
} from "@/lib/outwardGate";
import { getPublisher, listChannels } from "@/lib/publishers/registry";
import { PublishValidationError } from "@/lib/publishers/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * STAGE an outward post/send intent (t-223). Cockpit-side only - agents are
 * denied raw curl POST (agent-permissions.json default.deny), so this route is
 * how an agent's drafted content actually becomes a pending approval the user
 * sees. Mirrors the /api/agents/skill "stage" action shape: validate ->
 * normalize -> pin -> stageOutwardIntent. NO send happens here.
 */
export async function POST(req: Request) {
  let body: Partial<OutwardSpec> & { kind?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }

  // a PRESENT but invalid kind is a caller bug - 400, never silently coerced;
  // an absent kind still defaults to post.publish
  if (body.kind !== undefined && !isOutwardKind(body.kind)) {
    return Response.json(
      { ok: false, error: `invalid kind "${body.kind}" - must be a valid outward kind` },
      { status: 400 },
    );
  }
  const kind: OutwardKind = isOutwardKind(body.kind) ? body.kind : "post.publish";

  const channel = String(body.channel ?? "").trim().toLowerCase();
  const spec: OutwardSpec = {
    agent: String(body.agent ?? "").trim(),
    channel,
    target: String(body.target ?? "").trim(),
    content: String(body.content ?? ""),
    ...(body.contentRef ? { contentRef: String(body.contentRef) } : {}),
  };

  if (!spec.agent || !spec.channel || !spec.target || !spec.content) {
    return Response.json(
      { ok: false, error: "spec requires agent, channel, target, and content" },
      { status: 400 },
    );
  }

  const adapter = getPublisher(channel);
  if (!adapter) {
    return Response.json(
      {
        ok: false,
        error: `unknown channel "${channel}" - known channels: ${listChannels().join(", ")}`,
        knownChannels: listChannels(),
      },
      { status: 400 },
    );
  }

  try {
    adapter.validate(spec);
  } catch (err) {
    const msg = err instanceof PublishValidationError ? err.message : (err as Error).message;
    return Response.json({ ok: false, error: msg }, { status: 422 });
  }

  // pin the artifact hash NOW so the executor can detect drift later
  if (spec.contentRef) {
    try {
      const onDisk = readFileSync(spec.contentRef, "utf-8");
      spec.contentSha256 = createHash("sha256").update(onDisk).digest("hex");
    } catch (err) {
      return Response.json(
        { ok: false, error: `cannot read contentRef ${spec.contentRef}: ${(err as Error).message}` },
        { status: 400 },
      );
    }
  }

  try {
    const { intentId, expiresAt } = stageOutwardIntent(kind, spec);
    return Response.json({ ok: true, staged: true, intentId, expiresAt, kind, channel });
  } catch (err) {
    if (err instanceof OutwardGateError) {
      return Response.json({ ok: false, error: err.message, code: err.code }, { status: 400 });
    }
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}
