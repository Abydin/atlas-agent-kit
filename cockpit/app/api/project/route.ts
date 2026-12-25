import { execFileClean } from "@/lib/childEnv";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { paths } from "@/lib/paths";
import { readDispatchHistory } from "@/lib/dispatchHistory";
import type { Project } from "@/app/api/projects/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const run = execFileClean;
const HOME = process.env.HOME || "";

type Commit = { hash: string; date: string; subject: string };
type MemoryEntry = { name: string; description: string; type: string };
type ProjectTask = {
  id: string;
  desc: string;
  col: string;
  priority: string | null;
  agent: string | null;
  updatedAt: string | null;
};

// Tasks carry a free-form `project` field that doesn't always match a registry
// slug 1:1 (e.g. "example-app-web" is the web half of "example-app",
// filed under a different string than the registry slug).
// This alias table folds those known synonyms in so a real project's tasks
// never silently vanish just because the task-writer used a different label.
// Keys are task `project` values, values are the registry slug they belong to.
const PROJECT_ALIASES: Record<string, string> = {
  "example-app-web": "example-app",
  // "atlas" tasks are Atlas/cockpit hygiene work (config diet, memory cleanup)
  // with no dedicated registry entry; that work lives in this repo, so
  // fold it there rather than let it vanish or need a bespoke "unmapped" panel.
  atlas: "atlas-agent-kit",
};

// Read tasks.json (read-only) and return this project's tasks, matching by
// registry slug directly or via PROJECT_ALIASES. A project with no matching
// tasks yields an empty array, not an error.
function tasksForProject(slug: string): ProjectTask[] {
  let all: Array<Record<string, unknown>> = [];
  try {
    const parsed = JSON.parse(readFileSync(paths.tasks, "utf-8"));
    all = Array.isArray(parsed) ? parsed : (parsed.tasks ?? []);
  } catch {
    return [];
  }
  return all
    .filter((t) => {
      if (!t || typeof t.project !== "string") return false;
      const resolved = PROJECT_ALIASES[t.project] ?? t.project;
      return resolved === slug;
    })
    .map((t) => ({
      id: String(t.id ?? ""),
      desc: String(t.desc ?? ""),
      col: String(t.col ?? "todo"),
      priority: (t.priority as string) ?? null,
      agent: (t.agent as string) ?? null,
      updatedAt: (t.updatedAt as string) ?? null,
    }));
}

// Task ids from tasks_archive.json for this project (folded through the same
// alias table) - an archived/deleted task can still be the taskId a dispatch
// ledger entry references, so "latest report" needs to see it too.
function archivedTaskIdsForProject(slug: string): string[] {
  let all: Array<Record<string, unknown>> = [];
  try {
    const parsed = JSON.parse(readFileSync(paths.tasksArchive, "utf-8"));
    all = Array.isArray(parsed) ? parsed : (parsed.tasks ?? []);
  } catch {
    return [];
  }
  return all
    .filter((t) => {
      if (!t || typeof t.project !== "string") return false;
      const resolved = PROJECT_ALIASES[t.project] ?? t.project;
      return resolved === slug;
    })
    .map((t) => String(t.id ?? ""));
}

type LatestReport = { agent: string; status: string; summary: string; ts: string } | null;

// Most recent dispatch-ledger entry whose taskId belongs to this project
// (g-038) - the dispatch ledger has no project field of its own, so the join
// is by taskId membership. readDispatchHistory() already returns newest-first.
function latestReportForTasks(taskIds: Set<string>): LatestReport {
  if (taskIds.size === 0) return null;
  const { entries } = readDispatchHistory();
  const match = entries.find((e) => taskIds.has(e.taskId));
  if (!match) return null;
  return { agent: match.agent, status: match.status, summary: match.summary, ts: match.ts };
}

// Noise every dev repo has that a project "directory" panel shouldn't show.
const DIR_TREE_IGNORE = new Set([
  "node_modules", ".git", ".next", "dist", "build", ".DS_Store", "__pycache__",
]);

// Real top-level directory listing of the project's own path (g-038) - no
// fabricated structure, just what's actually on disk right now. Sorted
// dirs-first then alphabetically; caps at 60 entries so a huge repo root
// doesn't blow up the response.
function dirTree(absPath: string): Array<{ name: string; type: "dir" | "file" }> {
  let names: string[];
  try {
    names = readdirSync(absPath);
  } catch {
    return [];
  }
  const entries = names
    .filter((n) => !DIR_TREE_IGNORE.has(n) && !n.startsWith("."))
    .map((n) => {
      let type: "dir" | "file" = "file";
      try {
        type = statSync(path.join(absPath, n)).isDirectory() ? "dir" : "file";
      } catch {
        type = "file";
      }
      return { name: n, type };
    });
  entries.sort((a, b) => (a.type !== b.type ? (a.type === "dir" ? -1 : 1) : a.name.localeCompare(b.name)));
  return entries.slice(0, 60);
}

/** Expand a registry path's leading "~" the same way every project entry stores it. */
function expandHome(p: string): string {
  return p.startsWith("~") ? path.join(HOME, p.slice(1)) : p;
}

/** Claude Code's per-project memory dirs are keyed by the absolute path with "/" -> "-". */
function memoryDirFor(absPath: string): string {
  const key = absPath.replace(/\//g, "-");
  return path.join(HOME, ".claude", "projects", key, "memory");
}

async function recentCommits(absPath: string): Promise<Commit[]> {
  if (!existsSync(path.join(absPath, ".git"))) return [];
  try {
    const { stdout } = await run("git", ["log", "-10", "--date=short", "--pretty=format:%h|%ad|%s"], {
      cwd: absPath,
    });
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [hash, date, ...rest] = line.split("|");
        return { hash, date, subject: rest.join("|") };
      });
  } catch {
    return [];
  }
}

function memoryIndex(absPath: string): MemoryEntry[] {
  const dir = memoryDirFor(absPath);
  const indexFile = path.join(dir, "MEMORY.md");
  if (!existsSync(indexFile)) return [];
  let files: Set<string>;
  try {
    files = new Set(readdirSync(dir));
  } catch {
    files = new Set();
  }
  const entries: MemoryEntry[] = [];
  const md = readFileSync(indexFile, "utf-8");
  for (const line of md.split("\n")) {
    // "- [Title](file.md) - one-line hook"
    const m = line.match(/^-\s*\[([^\]]+)\]\(([^)]+)\)\s*[--]?\s*(.*)$/);
    if (!m) continue;
    const [, title, file, hook] = m;
    let type = "";
    if (files.has(file)) {
      try {
        const body = readFileSync(path.join(dir, file), "utf-8");
        const tm = body.match(/type:\s*(\w+)/);
        if (tm) type = tm[1];
      } catch {
        /* ignore */
      }
    }
    entries.push({ name: title, description: hook, type });
  }
  return entries;
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  // Accept either ?slug=cockpit (new canonical) or ?name=... (fallback for old callers)
  const slug = params.get("slug") || params.get("name") || "";
  if (!slug) return Response.json({ error: "no slug" }, { status: 400 });

  let registry: Project[] = [];
  try {
    registry = JSON.parse(readFileSync(paths.projects, "utf-8")).projects ?? [];
  } catch {
    registry = [];
  }
  // Match by slug first, then fall back to name equality for any legacy callers
  const project = registry.find((p) => p.slug === slug) ?? registry.find((p) => p.name === slug);
  if (!project) return Response.json({ error: "not found" }, { status: 404 });

  const absPath = expandHome(project.path);
  // Git/filesystem introspection only works for projects that actually live on this
  // machine ("local") -- remote projects' paths don't exist here, so this naturally
  // and silently degrades to registry-only data for those.
  const onThisMac = project.mac === "local" && existsSync(absPath);

  const [commits, memory] = onThisMac
    ? [await recentCommits(absPath), memoryIndex(absPath)]
    : [[], []];

  // Directory tree only makes sense if the path is actually readable from
  // this Mac - same onThisMac gate as commits/memory above.
  const directoryTree = onThisMac ? dirTree(absPath) : [];

  // Tasks match on the project's registry slug against each task's `project`
  // field (aliased via PROJECT_ALIASES for known synonyms). Read-only - this
  // route never mutates tasks.json.
  const tasks = tasksForProject(project.slug);

  // Latest report: newest dispatch-ledger entry for any task (open or
  // archived) that belongs to this project.
  const projectTaskIds = new Set([
    ...tasks.map((t) => t.id),
    ...archivedTaskIdsForProject(project.slug),
  ]);
  const latestReport = latestReportForTasks(projectTaskIds);

  return Response.json({ project, commits, memory, onThisMac, tasks, directoryTree, latestReport });
}
