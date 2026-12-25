import { execFileClean } from "@/lib/childEnv";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const run = execFileClean;

const ATLAS_HOME =
  process.env.ATLAS_HOME ||
  path.resolve(process.cwd(), "..");

const ALLOWED: Record<string, string> = {
  wakeword: path.join(ATLAS_HOME, "voice", "wakeword.log"),
  stt: path.join(ATLAS_HOME, "voice", "stt_server.log"),
  tts: path.join(ATLAS_HOME, "voice", "tts_server.log"),
  cockpit: path.join(ATLAS_HOME, "logs", "cockpit.log"),
};

export async function GET(req: Request): Promise<Response> {
  const name = new URL(req.url).searchParams.get("name") ?? "wakeword";
  const logPath = ALLOWED[name];
  if (!logPath) return Response.json({ error: "unknown log" }, { status: 400 });

  try {
    const { stdout } = await run("/usr/bin/tail", ["-n", "120", logPath], {
      timeout: 3000,
    });
    return Response.json({ name, lines: stdout });
  } catch {
    return Response.json({ name, lines: "" });
  }
}
