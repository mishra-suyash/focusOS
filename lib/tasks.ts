import type { Task, TaskStatus } from "@/types";

/**
 * Plan §11.2 F5 — unchecking a task used to always write "todo", discarding "in_progress". Marking
 * a task done now stashes its current status in `previousStatus` so the checkbox's implicit
 * "todo" guess can be overridden by whatever the task actually was. Also normalizes `completedAt`
 * to match: set when landing on "done", cleared everywhere else.
 */
export function computeStatusPatch(task: Task, next: TaskStatus): Pick<Task, "status" | "completedAt"> & Partial<Pick<Task, "previousStatus" | "dismissedAt" | "dismissReason">> {
  // plan/21 F2 — finishing a dismissed task un-dismisses it: it was done after all.
  const undismiss = task.dismissedAt ? { dismissedAt: undefined, dismissReason: undefined } : {};
  if (next === "done") {
    return { status: "done", previousStatus: task.status, completedAt: new Date().toISOString(), ...undismiss };
  }
  if (task.status === "done" && next === "todo") {
    return { status: task.previousStatus ?? "todo", completedAt: undefined };
  }
  return { status: next, completedAt: undefined };
}

/**
 * plan/21 F2 — where a task stands, for every list that asks "is this still to do?". `done` and
 * `dismissed` are stored (`status`, `dismissedAt`); `expired` is derived from `expiresOn` and the day,
 * never written back, so it needs no nightly job and can't drift. An expired or dismissed task is out
 * of every open list, overdue count, planning offer and calendar push, like a done one, but it is not
 * counted as done.
 */
export type TaskState = "open" | "done" | "dismissed" | "expired";

export function taskState(task: Pick<Task, "status" | "dismissedAt" | "expiresOn">, todayKey: string): TaskState {
  if (task.status === "done") return "done";
  if (task.dismissedAt) return "dismissed";
  if (task.expiresOn && task.expiresOn < todayKey) return "expired";
  return "open";
}

/** Still to do today: not done, not dismissed, not past its `expiresOn`. */
export function isOpenTask(task: Pick<Task, "status" | "dismissedAt" | "expiresOn">, todayKey: string): boolean {
  return taskState(task, todayKey) === "open";
}

/** Finished in any way (done, dismissed or expired): its sittings are released, its series moves on. */
export function isClosedTask(task: Pick<Task, "status" | "dismissedAt" | "expiresOn">, todayKey: string): boolean {
  return !isOpenTask(task, todayKey);
}
