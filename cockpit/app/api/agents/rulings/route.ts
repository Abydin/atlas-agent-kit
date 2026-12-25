import { readFileSync } from "fs";
import { join } from "path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseRulings(raw: string): string[] {
  const rulings: string[] = [];
  // Each ruling block starts with ## date · task-id · title
  const blocks = raw.split(/\n(?=##\s)/);
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed.startsWith("## ")) continue;
    // Collect all meaningful lines: header + bullet lines
    const lines = trimmed.split("\n");
    const header = lines[0].replace(/^##\s+/, "").trim();
    // Find the Ruling: line for a tight snippet
    const rulingLine = lines.find((l) => l.startsWith("- Ruling:"));
    const snippet = rulingLine
      ? `${header} - ${rulingLine.replace(/^-\s*Ruling:\s*/, "").trim()}`
      : header;
    rulings.push(snippet);
  }
  return rulings;
}

export async function GET() {
  const filePath = join(
    process.env.ATLAS_HOME ?? "/home/user/atlas-agent-kit",
    "agents",
    "RULINGS.md"
  );
  try {
    const raw = readFileSync(filePath, "utf8");
    return Response.json({ rulings: parseRulings(raw) });
  } catch {
    return Response.json({ rulings: [] });
  }
}
