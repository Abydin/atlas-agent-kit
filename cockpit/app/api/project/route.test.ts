import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
  readdirSync: vi.fn(() => []),
  existsSync: vi.fn(() => false),
  statSync: vi.fn(() => ({ isDirectory: () => false })),
}));

vi.mock("node:child_process", () => ({
  // promisify()'d callers need the callback invoked, or the promise hangs
  // forever - default to an immediate ENOENT so recentCommits() resolves fast.
  execFile: vi.fn((_cmd, _args, _opts, cb) => {
    const callback = typeof _opts === "function" ? _opts : cb;
    callback(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
  }),
}));

vi.mock("@/lib/paths", () => ({
  paths: {
    projects: "/fake/projects.json",
    tasks: "/fake/tasks.json",
    tasksArchive: "/fake/tasks_archive.json",
    dispatchLedger: "/fake/dispatch_ledger.jsonl",
  },
}));

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";

const REGISTRY = {
  projects: [
    { slug: "example-app", name: "Example App", mac: "remote", path: "~/x", status: "active", codegraph: false, notes: "" },
    { slug: "atlas-agent-kit", name: "Atlas", mac: "local", path: process.env.ATLAS_HOME || path.resolve(process.cwd(), ".."), status: "active", codegraph: true, notes: "" },
    { slug: "example-monorepo", name: "ExampleMonorepo", mac: "local", path: "~/Documents/example-monorepo", status: "active", codegraph: true, notes: "" },
  ],
};

const TASKS = {
  tasks: [
    { id: "t-1", project: "example-app", desc: "native app work", col: "todo" },
    { id: "t-2", project: "example-app-web", desc: "web checkout bug", col: "done" },
    { id: "t-3", project: "example-app-web", desc: "web perf pass", col: "in-progress" },
    { id: "t-4", project: "atlas", desc: "config diet", col: "done" },
    { id: "t-5", project: "atlas-agent-kit", desc: "cockpit build", col: "todo" },
    { id: "t-6", project: null, desc: "orphan task, no project", col: "backlog" },
  ],
};

function mockFiles() {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
    if (p === "/fake/projects.json") return JSON.stringify(REGISTRY);
    if (p === "/fake/tasks.json") return JSON.stringify(TASKS);
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFiles();
});

describe("GET /api/project - F1 task-project alias mapping", () => {
  it("folds example-app-web tasks into example-app", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/project?slug=example-app"));
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.tasks.map((t: { id: string }) => t.id).sort();
    // t-1 (native, direct match) + t-2/t-3 (aliased from example-app-web)
    expect(ids).toEqual(["t-1", "t-2", "t-3"]);
  });

  it("folds atlas tasks into atlas-agent-kit", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/project?slug=atlas-agent-kit"));
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.tasks.map((t: { id: string }) => t.id).sort();
    expect(ids).toEqual(["t-4", "t-5"]);
  });

  it("a project with no matching tasks (aliased or direct) returns an empty array, not an error", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/project?slug=example-monorepo"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tasks).toEqual([]);
  });

  it("a task with a non-string project value is skipped without throwing", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/project?slug=example-app"));
    expect(res.status).toBe(200);
    // t-6 (project: null) must not appear anywhere and must not crash the route
    const body = await res.json();
    expect(body.tasks.find((t: { id: string }) => t.id === "t-6")).toBeUndefined();
  });
});

describe("GET /api/project - directory tree (g-038)", () => {
  it("returns an empty tree for a project not readable on this Mac", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/project?slug=example-app"));
    const body = await res.json();
    expect(body.directoryTree).toEqual([]);
  });

  it("lists real top-level entries, dirs first, filtering out node_modules/.git/dotfiles", async () => {
    const absRoot = path.resolve(process.cwd(), "..");
    // true for the project root itself (onThisMac gate) and false for the
    // .git probe inside recentCommits(), so git log is never actually spawned.
    (existsSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => p === absRoot);
    (readdirSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p === absRoot) return ["cockpit", "agents", "README.md", "node_modules", ".git"];
      return [];
    });
    (statSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => ({
      isDirectory: () => p.endsWith("cockpit") || p.endsWith("agents"),
    }));
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/project?slug=atlas-agent-kit"));
    const body = await res.json();
    expect(body.directoryTree).toEqual([
      { name: "agents", type: "dir" },
      { name: "cockpit", type: "dir" },
      { name: "README.md", type: "file" },
    ]);
  });
});

describe("GET /api/project - latest report (g-038)", () => {
  it("returns null when the project has no tasks to correlate against the ledger", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/project?slug=example-monorepo"));
    const body = await res.json();
    expect(body.latestReport).toBeNull();
  });

  it("returns the newest dispatch-ledger entry whose taskId belongs to this project", async () => {
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
      if (p === "/fake/projects.json") return JSON.stringify(REGISTRY);
      if (p === "/fake/tasks.json") return JSON.stringify(TASKS);
      if (p === "/fake/dispatch_ledger.jsonl") {
        return [
          JSON.stringify({ dispatchId: "d-1", taskId: "t-4", agent: "hephaestus", status: "done", summary: "older", ts: "2026-07-01T00:00:00.000Z" }),
          JSON.stringify({ dispatchId: "d-2", taskId: "t-5", agent: "athena", status: "open", summary: "newer", ts: "2026-07-02T00:00:00.000Z" }),
          JSON.stringify({ dispatchId: "d-3", taskId: "t-1", agent: "hephaestus", status: "done", summary: "unrelated project", ts: "2026-07-03T00:00:00.000Z" }),
        ].join("\n");
      }
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const { GET } = await import("./route");
    // atlas-agent-kit's tasks are t-4 (aliased "atlas") and t-5
    const res = await GET(new Request("http://localhost/api/project?slug=atlas-agent-kit"));
    const body = await res.json();
    expect(body.latestReport).toEqual({ agent: "athena", status: "open", summary: "newer", ts: "2026-07-02T00:00:00.000Z" });
  });
});
