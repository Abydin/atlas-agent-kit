import { paths } from "@/lib/paths";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Runtime {
  free_model_primary?: string;
  openrouter_model?: string;
  claude_capped?: boolean;
  claude_capped_until?: string | null;
  [key: string]: unknown;
}

function readRuntime(): Runtime {
  return readJsonStore<Runtime>(paths.runtime, {});
}

function writeRuntime(data: Runtime) {
  const existing = readRuntime();
  writeJsonAtomic(paths.runtime, { ...existing, ...data });
}

function isClaudeCapped(rt: Runtime): boolean {
  if (!rt.claude_capped) return false;
  const until = rt.claude_capped_until;
  if (!until) return true;
  try {
    return new Date() < new Date(until);
  } catch {
    return true;
  }
}

function resolveRoute(rt: Runtime): { model: string; mode: string; reason: string } {
  const capped = isClaudeCapped(rt);
  if (!capped) {
    return { model: "claude-sub", mode: "online", reason: "reasoning -> online (subscription)" };
  }
  const orModel = rt.openrouter_model || "openai/gpt-oss-120b:free";
  return {
    model: orModel,
    mode: "free-web",
    reason: "capped + $0 -> free-web (OpenRouter)",
  };
}

export async function GET() {
  let rt: Runtime;
  try {
    rt = readRuntime();
  } catch (err) {
    console.error("[api/router] runtime read failed:", err);
    return Response.json({ error: "runtime config is corrupted" }, { status: 500 });
  }
  const capped = isClaudeCapped(rt);
  const route = resolveRoute(rt);
  return Response.json({
    capped,
    claude_capped_flag: rt.claude_capped ?? false,
    claude_capped_until: rt.claude_capped_until ?? null,
    free_model_primary: rt.free_model_primary ?? "openrouter",
    openrouter_model: rt.openrouter_model ?? "openai/gpt-oss-120b:free",
    route,
  });
}

export async function POST(req: Request) {
  let body: { capped?: boolean; until?: string | null; openrouter_model?: string } = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "bad-request" }, { status: 400 });
  }

  const patch: Runtime = {};

  if (typeof body.capped === "boolean") {
    patch.claude_capped = body.capped;
    patch.claude_capped_until = body.until ?? null;
  }

  if (typeof body.openrouter_model === "string" && body.openrouter_model.trim()) {
    patch.openrouter_model = body.openrouter_model.trim();
  }

  if (Object.keys(patch).length === 0) {
    return Response.json({ ok: false, error: "nothing-to-update" }, { status: 400 });
  }

  try {
    writeRuntime(patch);
    const rt = readRuntime();
    const capped = isClaudeCapped(rt);
    const route = resolveRoute(rt);
    return Response.json({ ok: true, capped, route });
  } catch (err) {
    console.error("[api/router] POST failed:", err);
    return Response.json({ ok: false, error: "runtime config is corrupted" }, { status: 500 });
  }
}
