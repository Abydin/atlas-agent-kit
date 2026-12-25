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

function extractUniversalRules(content: string): string[] {
  const lines = content.split("\n");
  const startIdx = lines.findIndex((l) => l.trim() === "## Universal rules");
  if (startIdx === -1) return [];

  const rules: string[] = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    // Stop at next ## heading
    if (/^## /.test(line)) break;
    // Collect bullet items
    const match = line.match(/^- (.+)/);
    if (match) {
      // Strip bold markers and trailing dashes-with-notes
      const text = match[1].replace(/\*\*/g, "").trim();
      rules.push(text);
    }
  }
  return rules;
}

export async function GET() {
  const home = process.env.HOME || "";
  const symlinkPath = `${home}/.claude/CLAUDE.md`;
  const realPath = resolveSymlink(symlinkPath);
  const targetPath = realPath.startsWith("/") ? realPath : symlinkPath;

  let rules: string[] = [];
  try {
    const content = readFileSync(targetPath, "utf-8");
    rules = extractUniversalRules(content);
  } catch {
    rules = [];
  }

  return Response.json({ rules });
}
