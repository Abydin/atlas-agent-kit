export interface Subtask {
  n: number;
  desc: string;
  agent: string;
  done: boolean;
}

/**
 * Completion % to display for a task. When the task has subtasks, derive it
 * from the done-count (done/total). Otherwise fall back to the task's own
 * progress field.
 */
export function subtaskProgress(
  taskProgress: number,
  subtasks: Subtask[] | undefined
): number {
  if (!subtasks || subtasks.length === 0) return taskProgress;
  const done = subtasks.filter((s) => s.done).length;
  return Math.round((done / subtasks.length) * 100);
}
