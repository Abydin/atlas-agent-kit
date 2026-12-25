import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  existsSync: vi.fn(() => true),
  mkdirSync: vi.fn(),
  renameSync: vi.fn(),
}));

vi.mock("@/lib/paths", () => ({
  paths: { tasks: "/fake/tasks.json", tasksArchive: "/fake/tasks_archive.json" },
}));

import { readFileSync, writeFileSync } from "node:fs";

const TASK = {
  id: "t-123",
  agent: "hephaestus",
  agentColor: "#888",
  project: "atlas-agent-kit",
  desc: "test task",
  col: "todo",
  progress: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  notes: "",
};

function mockFiles(tasks: unknown, archive: unknown) {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
    if (p === "/fake/tasks.json") return JSON.stringify(tasks);
    if (p === "/fake/tasks_archive.json") return JSON.stringify(archive);
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

describe("DELETE /api/tasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("archives the task before removing it from the active store", async () => {
    mockFiles({ tasks: [TASK] }, { tasks: [] });
    const { DELETE } = await import("./route");
    const req = new Request("http://localhost/api/tasks?id=t-123", { method: "DELETE" });
    const res = await DELETE(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    const writeCalls = (writeFileSync as ReturnType<typeof vi.fn>).mock.calls;
    // find the write to the archive tmp file (written first, per archive-before-delete ordering)
    const archiveWrite = writeCalls.find((c) => String(c[0]).includes("tasks_archive.json"));
    const tasksWrite = writeCalls.find(
      (c) => String(c[0]).includes("tasks.json") && !String(c[0]).includes("archive")
    );
    expect(archiveWrite).toBeTruthy();
    expect(tasksWrite).toBeTruthy();

    const archived = JSON.parse(archiveWrite![1] as string);
    expect(archived.tasks).toHaveLength(1);
    expect(archived.tasks[0].id).toBe("t-123");
    expect(archived.tasks[0].archivedReason).toBe("deleted");
    expect(typeof archived.tasks[0].archivedAt).toBe("string");

    const remaining = JSON.parse(tasksWrite![1] as string);
    expect(remaining.tasks).toHaveLength(0);

    // archive write must happen before the active-store write (delete-before-archive would lose data on crash)
    const archiveIdx = writeCalls.indexOf(archiveWrite!);
    const tasksIdx = writeCalls.indexOf(tasksWrite!);
    expect(archiveIdx).toBeLessThan(tasksIdx);
  });

  it("appends to existing archive entries rather than overwriting them", async () => {
    const existingArchived = {
      id: "t-old",
      agent: "athena",
      agentColor: "#888",
      project: "atlas-agent-kit",
      desc: "old",
      col: "done",
      progress: 100,
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
      notes: "",
      archivedAt: "2025-01-02T00:00:00.000Z",
      archivedReason: "deleted",
    };
    mockFiles({ tasks: [TASK] }, { tasks: [existingArchived] });
    const { DELETE } = await import("./route");
    const req = new Request("http://localhost/api/tasks?id=t-123", { method: "DELETE" });
    await DELETE(req);

    const writeCalls = (writeFileSync as ReturnType<typeof vi.fn>).mock.calls;
    const archiveWrite = writeCalls.find((c) => String(c[0]).includes("tasks_archive.json"));
    const archived = JSON.parse(archiveWrite![1] as string);
    expect(archived.tasks).toHaveLength(2);
    expect(archived.tasks.map((t: { id: string }) => t.id)).toEqual(["t-old", "t-123"]);
  });

  it("returns 404 and does not write archive when task is not found", async () => {
    mockFiles({ tasks: [] }, { tasks: [] });
    const { DELETE } = await import("./route");
    const req = new Request("http://localhost/api/tasks?id=nope", { method: "DELETE" });
    const res = await DELETE(req);
    expect(res.status).toBe(404);
    expect(writeFileSync).not.toHaveBeenCalled();
  });

  it("returns 400 when id is missing", async () => {
    mockFiles({ tasks: [TASK] }, { tasks: [] });
    const { DELETE } = await import("./route");
    const req = new Request("http://localhost/api/tasks", { method: "DELETE" });
    const res = await DELETE(req);
    expect(res.status).toBe(400);
  });
});

describe("GET /api/tasks?archived=1", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("serves the archive store", async () => {
    const archived = { tasks: [{ ...TASK, archivedAt: "2026-01-02T00:00:00.000Z", archivedReason: "deleted" }] };
    mockFiles({ tasks: [] }, archived);
    const { GET } = await import("./route");
    const req = new Request("http://localhost/api/tasks?archived=1");
    const res = await GET(req);
    const body = await res.json();
    expect(body.tasks).toHaveLength(1);
    expect(body.tasks[0].archivedReason).toBe("deleted");
  });
});
