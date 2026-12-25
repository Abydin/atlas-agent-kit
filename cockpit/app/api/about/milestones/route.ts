import { readFileSync, existsSync } from "node:fs";
import { paths } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Milestone {
  label: string;
  date?: string;
}

interface MilestoneStore {
  milestones: Milestone[];
}

function readStore(): MilestoneStore {
  if (!existsSync(paths.milestones)) return { milestones: [] };
  try {
    return JSON.parse(readFileSync(paths.milestones, "utf-8")) as MilestoneStore;
  } catch {
    return { milestones: [] };
  }
}

export async function GET() {
  return Response.json(readStore());
}
