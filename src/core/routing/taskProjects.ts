import type { TaskRecord } from "../storage/taskRecordTypes";

/** The slice of the task record Use on reads: each task's project. */
export type ProjectTasks = {
  get(id: string): Pick<TaskRecord, "projectId"> | undefined;
  onChange(listener: () => void): () => void;
};

/**
 * `AccountSelectorOptions.projectOf` read from the task record: the project
 * a task is in, or null for an id that names no task. Routing asks once per
 * model of every evaluation, so each answer is kept until a task changes.
 */
export function taskProjects(tasks: ProjectTasks): (taskId: string) => string | null {
  const kept = new Map<string, string | null>();
  tasks.onChange(() => kept.clear());
  return (taskId) => {
    if (kept.has(taskId)) return kept.get(taskId) ?? null;
    const project = tasks.get(taskId)?.projectId ?? null;
    kept.set(taskId, project);
    return project;
  };
}
