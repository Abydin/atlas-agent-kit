import { paths } from "@/lib/paths";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RuntimeConfig = {
  _comment?: string;
  free_model_primary: string | boolean;
  openrouter_model?: string;
  claude_capped?: boolean;
  claude_capped_until?: string;
  [key: string]: unknown;
};

function readRuntime(): RuntimeConfig {
  return readJsonStore<RuntimeConfig>(paths.runtime, { free_model_primary: false });
}

export async function GET() {
  try {
    return Response.json(readRuntime());
  } catch (err) {
    console.error("[api/models/config] read failed:", err);
    return Response.json({ error: "runtime config is corrupted" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  let body: Partial<RuntimeConfig>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }

  if (!("free_model_primary" in body)) {
    return Response.json({ error: "free_model_primary required" }, { status: 400 });
  }

  try {
    const current = readRuntime();
    const next: RuntimeConfig = { ...current, free_model_primary: body.free_model_primary! };
    writeJsonAtomic(paths.runtime, next);
    return Response.json(next);
  } catch (err) {
    console.error("[api/models/config] PATCH failed:", err);
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
