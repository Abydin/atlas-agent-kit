import { paths } from "@/lib/paths";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Team {
  id: string;
  name: string;
  agentNames: string[];
}

interface TeamStore {
  teams: Team[];
}

function readStore(): TeamStore {
  return readJsonStore<TeamStore>(paths.teams, { teams: [] });
}

function writeStore(store: TeamStore): void {
  writeJsonAtomic(paths.teams, store);
}

export async function GET() {
  try {
    return Response.json(readStore());
  } catch (err) {
    console.error("[api/teams] store read failed:", err);
    return Response.json({ error: "team store is corrupted" }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  let body: TeamStore;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!Array.isArray(body.teams)) {
    return Response.json({ error: "teams array required" }, { status: 400 });
  }
  try {
    writeStore(body);
    return Response.json(body);
  } catch (err) {
    console.error("[api/teams] PUT failed:", err);
    return Response.json({ error: "team store is corrupted" }, { status: 500 });
  }
}
