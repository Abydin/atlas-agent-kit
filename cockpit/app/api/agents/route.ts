import { loadAgents } from "@/lib/pantheon";
import { readRuntime, isClaudeCapped } from "@/lib/model";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const capped = isClaudeCapped(readRuntime());
  return Response.json({ agents: loadAgents(), capped });
}
