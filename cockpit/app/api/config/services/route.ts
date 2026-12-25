import { execFileClean } from "@/lib/childEnv";
import { CANONICAL, getServiceRows, type ServiceRow } from "@/lib/services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const run = execFileClean;

export type { ServiceRow };

export async function GET(): Promise<Response> {
  const services = await getServiceRows();
  return Response.json({ services });
}

export async function POST(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }

  if (typeof body !== "object" || body === null) {
    return Response.json({ error: "body must be a JSON object" }, { status: 400 });
  }

  const { label, action } = body as Record<string, unknown>;

  if (typeof label !== "string" || !CANONICAL.includes(label)) {
    return Response.json({ error: `unknown service label: ${String(label)}` }, { status: 400 });
  }

  if (action !== "start" && action !== "stop") {
    return Response.json({ error: "action must be 'start' or 'stop'" }, { status: 400 });
  }

  const uid = process.getuid?.() ?? 501;
  const target = `gui/${uid}/${label}`;

  try {
    if (action === "start") {
      await run("/bin/launchctl", ["kickstart", "-k", target], { timeout: 6000 });
    } else {
      await run("/bin/launchctl", ["kill", "SIGTERM", target], { timeout: 6000 });
    }
  } catch {
    // launchctl exits non-zero when service is already in target state - not fatal.
    // The next 6 s poll will show the real status.
  }

  return Response.json({ ok: true, label, action });
}
