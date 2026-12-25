import { paths } from "@/lib/paths";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";
import { readTaskStore, writeTaskStore, type Task, type TaskStore } from "@/lib/taskStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ArchivedTask extends Task {
  archivedAt: string;
  archivedReason: string;
}

interface ArchiveStore {
  tasks: ArchivedTask[];
}

function readArchive(): ArchiveStore {
  return readJsonStore<ArchiveStore>(paths.tasksArchive, { tasks: [] });
}

function writeArchive(store: ArchiveStore): void {
  writeJsonAtomic(paths.tasksArchive, store);
}

/** Append a deleted/cancelled task to the archive store (used by DELETE). */
function archiveTask(task: Task, archivedReason: string): void {
  const archive = readArchive();
  archive.tasks.push({
    ...task,
    archivedAt: new Date().toISOString(),
    archivedReason,
  });
  writeArchive(archive);
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  try {
    if (searchParams.get("archived") === "1") {
      return Response.json(readArchive());
    }
    return Response.json(readTaskStore());
  } catch (err) {
    console.error("[api/tasks] store read failed:", err);
    return Response.json({ error: "task store is corrupted" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  let body: Partial<Task>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!body.desc || !body.agent) {
    return Response.json({ error: "desc and agent required" }, { status: 400 });
  }
  try {
    const store = readTaskStore();
    const now = new Date().toISOString();
    const all = [...store.tasks, ...readArchive().tasks];
    // Bounded to 1-6 digits: the normalized sequential id space (t-1..t-999999).
    // Excludes pre-migration legacy timestamp ids (13 digits, e.g. t-1783006107410)
    // that Athena confirmed stay as historical breadcrumbs in the archive - an
    // unbounded \d+ would pick those up as the "max" and mint a 13-digit id.
    const nextNum = all.reduce((max, t) => {
      const m = /^t-(\d{1,6})$/.exec(t.id);
      return m ? Math.max(max, parseInt(m[1], 10)) : max;
    }, 0) + 1;
    const task: Task = {
      id: `t-${nextNum}`,
      agent: body.agent,
      agentColor: body.agentColor ?? "#888",
      project: body.project ?? "atlas-agent-kit",
      desc: body.desc,
      col: body.col ?? "todo",
      progress: body.progress ?? 0,
      createdAt: now,
      updatedAt: now,
      notes: body.notes ?? "",
    };
    store.tasks.push(task);
    writeTaskStore(store);
    return Response.json(task, { status: 201 });
  } catch (err) {
    console.error("[api/tasks] POST failed:", err);
    return Response.json({ error: "task store is corrupted" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  let body: Partial<Task> & { id: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!body.id) {
    return Response.json({ error: "id required" }, { status: 400 });
  }
  try {
    const store = readTaskStore();
    const idx = store.tasks.findIndex((t) => t.id === body.id);
    if (idx === -1) {
      return Response.json({ error: "task not found" }, { status: 404 });
    }
    store.tasks[idx] = {
      ...store.tasks[idx],
      ...body,
      id: store.tasks[idx].id,
      updatedAt: new Date().toISOString(),
    };
    writeTaskStore(store);
    return Response.json(store.tasks[idx]);
  } catch (err) {
    console.error("[api/tasks] PATCH failed:", err);
    return Response.json({ error: "task store is corrupted" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) return Response.json({ error: "id required" }, { status: 400 });
  try {
    const store = readTaskStore();
    const task = store.tasks.find((t) => t.id === id);
    if (!task) {
      return Response.json({ error: "task not found" }, { status: 404 });
    }
    store.tasks = store.tasks.filter((t) => t.id !== id);
    archiveTask(task, "deleted");
    writeTaskStore(store);
    return Response.json({ ok: true });
  } catch (err) {
    console.error("[api/tasks] DELETE failed:", err);
    return Response.json({ error: "task store is corrupted" }, { status: 500 });
  }
}
