import { readFileSync } from "node:fs";
import { paths } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let lines: string[] = [];
  try {
    const raw = readFileSync(paths.brief, "utf-8");
    lines = raw.split("\n").filter((l) => l.trim() !== "");
    lines = lines.slice(-30);
  } catch {
    lines = ["(morning brief unavailable)"];
  }
  return Response.json({ lines });
}
