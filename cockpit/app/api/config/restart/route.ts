import { spawn } from "node:child_process";
import path from "node:path";
import { childEnv } from "@/lib/childEnv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ATLAS_HOME =
  process.env.ATLAS_HOME ||
  path.resolve(process.cwd(), "..");
const PLIST = path.join(ATLAS_HOME, "config", "com.atlas.cockpit.plist");
const LAUNCHCTL = process.env.LAUNCHCTL_BIN || "/bin/launchctl";
// Single-quote a path for /bin/sh so spaces and metacharacters stay literal.
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export async function POST(): Promise<Response> {
  // Detach so the child outlives this process. The `sleep 1` gives the HTTP
  // response time to flush before launchctl unload kills us.
  const child = spawn(
    "/bin/sh",
    ["-c", `sleep 1; ${shq(LAUNCHCTL)} unload ${shq(PLIST)}; ${shq(LAUNCHCTL)} load ${shq(PLIST)}`],
    { detached: true, stdio: "ignore", env: childEnv() }
  );
  child.unref();

  return Response.json({ ok: true, restarting: true });
}
