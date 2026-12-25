import { readFileSync } from "node:fs";
import { paths } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Gap {
  id: string;
  project: string;
  area?: string;
  gap?: string;
  title?: string;
  type?: string;
  category?: string;
  severity: "critical" | "high" | "med" | "low";
  status: string;
  relatedTask?: string | null;
  task?: string | null;
  notes?: string;
  description?: string;
  fixNote?: string;
  fixCommit?: string;
  createdAt?: string;
  updatedAt?: string;
  discoveredAt?: string;
  resolvedAt?: string | null;
}

interface GapStore {
  _doc?: string;
  gaps: Gap[];
}

function readStore(): GapStore {
  try {
    return JSON.parse(readFileSync(paths.gaps, "utf-8")) as GapStore;
  } catch {
    return { gaps: [] };
  }
}

export async function GET() {
  return Response.json(readStore());
}
