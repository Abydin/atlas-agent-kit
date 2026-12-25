import { listReconciled, reapSession } from "@/lib/sessions";
import { closeSession, clearSession, isAgentSessionName } from "@/lib/bridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// clearSession expects an agentId (it re-wraps via sessionNameFor); map a session id back to one.
function sessionIdToAgentId(id: string): string | null {
  if (id === "atlas") return null; // atlas session
  if (id.startsWith("agent-")) return id.slice(6);
  return id; // research-*/roundtable map through as-is
}

export async function GET() {
  try {
    return Response.json({ sessions: await listReconciled() });
  } catch (e) {
    console.error("[api/sessions] GET failed:", e);
    return Response.json({ error: "sessions unavailable" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  let body: { id?: string; action?: "clear" | "reap" };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!body.id || typeof body.id !== "string" || !body.action)
    return Response.json({ error: "id and action required" }, { status: 400 });
  // never reap/kill atlas; only agent sessions may be tmux-killed via the allowlist
  if (body.id === "atlas" && body.action === "reap") {
    return Response.json({ error: "atlas is not reapable" }, { status: 400 });
  }
  try {
    if (body.action === "clear") {
      if (body.id !== "atlas" && !isAgentSessionName(body.id)) {
        return Response.json({ error: "clear not supported for this session kind" }, { status: 400 });
      }
      await clearSession(sessionIdToAgentId(body.id));
      return Response.json({ ok: true });
    }
    if (body.action === "reap") {
      if (isAgentSessionName(body.id)) {
        const r = await closeSession(body.id);
        if (!r.closed) return Response.json({ ok: false, error: r.reason }, { status: 409 });
      }
      reapSession(body.id);
      return Response.json({ ok: true });
    }
    return Response.json({ error: "unknown action" }, { status: 400 });
  } catch (e) {
    console.error("[api/sessions] PATCH failed:", e);
    return Response.json({ error: "action failed" }, { status: 500 });
  }
}
