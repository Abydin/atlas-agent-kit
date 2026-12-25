import { listSessions, agentNameFromSession, agentColorFor } from "@/lib/bridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const metas = await listSessions();
  const sessions = metas.map((m) => {
    const agentId = agentNameFromSession(m.name);
    return {
      session: m.name,
      agentId,
      name: agentId.charAt(0).toUpperCase() + agentId.slice(1),
      color: agentColorFor(agentId),
      activity: m.activity,
    };
  });
  // sort by most recently active, atlas always first
  sessions.sort((a, b) => {
    if (a.agentId === "atlas") return -1;
    if (b.agentId === "atlas") return 1;
    return b.activity - a.activity;
  });
  return Response.json({ sessions });
}
