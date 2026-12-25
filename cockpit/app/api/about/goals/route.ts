import { execFileSync } from "node:child_process";
import { childEnv } from "@/lib/childEnv";
import { readFileSync } from "node:fs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveSymlink(symlinkPath: string): string {
  try {
    return execFileSync("readlink", [symlinkPath], { encoding: "utf-8", env: childEnv() }).trim();
  } catch {
    return symlinkPath;
  }
}

function extractOpenItems(content: string): string[] {
  const lines = content.split("\n");
  const startIdx = lines.findIndex((l) => /^## Open items/i.test(l.trim()));
  if (startIdx === -1) return [];

  const items: string[] = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    // Stop at next ## heading
    if (/^## /.test(line)) break;
    // Match numbered list items: "1. **...**" or "1. ..."
    const match = line.match(/^\d+\.\s+(.+)/);
    if (match) {
      // Strip bold markers
      const text = match[1].replace(/\*\*/g, "").trim();
      items.push(text);
    }
  }
  return items;
}

export async function GET() {
  const home = process.env.HOME || "";
  const symlinkPath = `${home}/.claude/atlas-session.md`;
  const realPath = resolveSymlink(symlinkPath);
  const targetPath = realPath.startsWith("/") ? realPath : symlinkPath;

  let goals: string[] = [];
  try {
    const content = readFileSync(targetPath, "utf-8");
    goals = extractOpenItems(content);
  } catch {
    goals = [];
  }

  return Response.json({ goals });
}
