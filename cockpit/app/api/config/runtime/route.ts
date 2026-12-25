import { paths } from "@/lib/paths";
import { validateRuntimePatch } from "@/lib/configValidation";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RuntimeConfig = Record<string, unknown>;

function readRuntime(): RuntimeConfig {
  return readJsonStore<RuntimeConfig>(paths.runtime, { free_model_primary: false });
}

function stripInternal(config: RuntimeConfig): RuntimeConfig {
  return Object.fromEntries(
    Object.entries(config).filter(([k]) => !k.startsWith("_"))
  );
}

export async function GET(): Promise<Response> {
  try {
    const current = readRuntime();
    return Response.json({ settings: stripInternal(current) });
  } catch (err) {
    console.error("[api/config/runtime] read failed:", err);
    return Response.json({ error: "runtime config is corrupted" }, { status: 500 });
  }
}

export async function PATCH(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }

  const result = validateRuntimePatch(body);
  if (!result.valid) {
    return Response.json({ error: result.error }, { status: 400 });
  }

  try {
    const current = readRuntime();
    const next: RuntimeConfig = { ...current, ...result.data };

    // t-250 review fix #2: the cockpit is a second writer of claude_capped
    // alongside `atlas capped [on|off] [--hold]` (atlas.py cmd_capped). The
    // cockpit UI never exposes a hold control, so ANY plain claude_capped
    // write through this endpoint is by definition the auto-managed path -
    // keep capped_manual_hold in lockstep with cmd_capped's own semantics so
    // it can never linger stale: `on` here is not a `--hold`, and `off` here
    // is the same unconditional clear cmd_capped does. Without this, a prior
    // `atlas capped on --hold` followed by a cockpit toggle could leave a
    // hold in place that nobody asked for, silently blocking the g-104
    // reconciler's next auto-clear.
    if ("claude_capped" in result.data) {
      next.capped_manual_hold = false;
    }

    writeJsonAtomic(paths.runtime, next);
    return Response.json({ settings: stripInternal(next) });
  } catch (err) {
    console.error("[api/config/runtime] PATCH failed:", err);
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
