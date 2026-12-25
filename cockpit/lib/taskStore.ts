import { paths } from "@/lib/paths";
import { readJsonStore, writeJsonAtomic } from "@/lib/jsonStore";

/**
 * Single vetted read/write path for the board's tasks.json (t-153). Extracted
 * out of app/api/tasks/route.ts so every mutator - the board's own PATCH and
 * the dispatch chokepoints in chat/send/route.ts - goes through the same
 * readTaskStore/writeTaskStore pair. No route may open a second writer.
 */

export type ColId = "todo" | "in-progress" | "done" | "blocked" | "cancelled";

export interface Task {
  id: string;
  agent: string;
  agentColor: string;
  project: string;
  desc: string;
  col: ColId;
  progress: number;
  createdAt: string;
  updatedAt: string;
  notes: string;
}

export interface TaskStore {
  tasks: Task[];
}

export function readTaskStore(): TaskStore {
  return readJsonStore<TaskStore>(paths.tasks, { tasks: [] });
}

export function writeTaskStore(store: TaskStore): void {
  writeJsonAtomic(paths.tasks, store);
}

// Columns eligible to auto-flip on dispatch. "backlog" isn't a live ColId
// today but is accepted defensively per the board-accuracy spec (g-082) -
// anything else (in-progress itself, done, blocked, cancelled, unknown) is
// left alone.
const FLIPPABLE_COLS = new Set<string>(["todo", "backlog"]);

/**
 * Best-effort START flip: when an agent dispatch carries a taskId, move that
 * task's board column from todo/backlog to in-progress so the board reflects
 * active work (t-153 / g-082). Idempotent and never clobbers an
 * already-active or terminal column. Never throws - a missing task, a
 * corrupt store, or any other failure here must never fail or delay the
 * dispatch that called it; log and move on.
 */
export function flipTaskInProgress(taskId: string | null | undefined): void {
  if (!taskId || !/^t-/.test(taskId)) return;
  try {
    const store = readTaskStore();
    const idx = store.tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) return;
    const current = store.tasks[idx];
    if (!FLIPPABLE_COLS.has(current.col)) return; // already active/terminal - leave it
    store.tasks[idx] = {
      ...current,
      col: "in-progress",
      updatedAt: new Date().toISOString(),
    };
    writeTaskStore(store);
  } catch (err) {
    console.warn(`[taskStore] flipTaskInProgress(${taskId}) failed (best-effort, ignored):`, err);
  }
}
