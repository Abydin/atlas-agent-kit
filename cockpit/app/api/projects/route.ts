import { readFileSync } from "node:fs";
import { paths } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type Project = {
  slug: string;
  name: string;
  mac: "local" | "remote";
  path: string;
  status: "active" | "favor" | "parked" | "dormant";
  codegraph: boolean;
  notes: string;
};

export async function GET() {
  let projects: Project[] = [];
  try {
    const raw = readFileSync(paths.projects, "utf-8");
    projects = JSON.parse(raw).projects ?? [];
  } catch {
    projects = [];
  }
  return Response.json({ projects });
}
