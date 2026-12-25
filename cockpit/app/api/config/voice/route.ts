import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ATLAS_HOME =
  process.env.ATLAS_HOME ||
  path.resolve(process.cwd(), "..");
const VOICES_PATH = path.join(ATLAS_HOME, "voice", "voices.json");

export async function GET(): Promise<Response> {
  if (!existsSync(VOICES_PATH)) {
    return Response.json({ atlas: null });
  }
  try {
    const raw = readFileSync(VOICES_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    const atlas = parsed?.agents?.atlas ?? null;
    return Response.json({ atlas });
  } catch {
    return Response.json({ error: "parse error" }, { status: 500 });
  }
}
