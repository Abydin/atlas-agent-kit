import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { isSecretKey } from "@/lib/configValidation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ATLAS_HOME =
  process.env.ATLAS_HOME || path.resolve(process.cwd(), "..");
const KEYS_ENV_PATH = path.join(ATLAS_HOME, "config", "keys.env");

type EnvEntry = {
  key: string;
  value: string;
  editable: false;
};

/**
 * Parse `export KEY="value"` or `export KEY=value` lines from a shell env file.
 * Skips comments, blank lines, and bare `export KEY` re-exports (no value).
 */
function parseKeysEnv(content: string): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    // match: export KEY="value" or export KEY=value (value must be present)
    const m = line.match(/^export\s+([A-Z0-9_]+)=["']?(.+?)["']?\s*$/);
    if (!m) continue;
    entries.push({ key: m[1], value: m[2] });
  }
  return entries;
}

export async function GET(): Promise<Response> {
  if (!existsSync(KEYS_ENV_PATH)) {
    return Response.json({ env: [] });
  }

  let raw: string;
  try {
    raw = readFileSync(KEYS_ENV_PATH, "utf-8");
  } catch {
    return Response.json({ env: [] });
  }

  const parsed = parseKeysEnv(raw);
  const env: EnvEntry[] = parsed
    .map(({ key, value }) => ({
      key,
      value: isSecretKey(key) ? "***" : value,
      editable: false as const,
    }));

  return Response.json({ env });
}
