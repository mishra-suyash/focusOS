/**
 * plan/23 §7.2/§7.3 — the online degree and admin, as pure functions: what is due, how many sittings it
 * still needs, and which deadlines are at risk. Used by Coach → Degree & admin, `get_overview`
 * (`degreeDeadlines14d`) and `get_coach_week`.
 *
 * Degree courses are ordinary courses that sit in a `degree` term. Their work is a checkpoint (an
 * assessment with a due date) or a task; "sittings still needed" comes from a task's own estimate less
 * the sessions already done, since an assessment alone has no estimate to count.
 */
import { addDaysToKey } from "@/lib/dates";
import { degreeCourseIds } from "@/lib/terms";
import { refersToTask, slotRefsWhere, type SlotRefInputs } from "@/lib/slotrefs";
import type { Checkpoint, Course, Task, Term } from "@/types";

export const AT_RISK_MIN_SITTINGS = 2;
export const AT_RISK_DAYS = 3;

export interface DegreeItem {
  kind: "checkpoint" | "task";
  id: string;
  title: string;
  courseId?: string;
  courseName?: string;
  dueDate: string;
  daysLeft: number;
  /** From the task's estimate less the sessions done; null for an assessment, which has no estimate. */
  sittingsLeft: number | null;
  /** Future blocks already planned for it. */
  blocksPlanned: number;
  /** At least two sittings remain and under three days are left (spec §7.2). */
  atRisk: boolean;
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
const OPEN_CHECKPOINT = (checkpoint: Pick<Checkpoint, "status">) => !["done", "submitted", "missed"].includes(checkpoint.status);
const isOpenTask = (task: Pick<Task, "status" | "dismissedAt">) => task.status !== "done" && !task.dismissedAt;

export function isAtRisk(sittingsLeft: number | null, daysLeft: number): boolean {
  return sittingsLeft !== null && sittingsLeft >= AT_RISK_MIN_SITTINGS && daysLeft < AT_RISK_DAYS;
}

export function degreeItems(params: {
  courses: Pick<Course, "id" | "name" | "termId">[];
  terms: Pick<Term, "id" | "kind">[];
  checkpoints: Pick<Checkpoint, "id" | "courseId" | "title" | "dueAt" | "status">[];
  tasks: Pick<Task, "id" | "title" | "status" | "dismissedAt" | "dueDate" | "courseId" | "area" | "estimatedPomodoros" | "completedPomodoros">[];
  slotRefInputs: SlotRefInputs;
  today: string;
  horizonDays: number;
}): DegreeItem[] {
  const degree = degreeCourseIds(params.courses, params.terms);
  const courseName = new Map(params.courses.map((course) => [course.id, course.name]));
  const until = addDaysToKey(params.today, params.horizonDays);
  const items: DegreeItem[] = [];
  for (const checkpoint of params.checkpoints) {
    const due = checkpoint.dueAt.slice(0, 10);
    if (!degree.has(checkpoint.courseId) || !OPEN_CHECKPOINT(checkpoint) || due > until) continue;
    const daysLeft = daysBetween(params.today, due);
    items.push({ kind: "checkpoint", id: checkpoint.id, title: checkpoint.title, courseId: checkpoint.courseId, courseName: courseName.get(checkpoint.courseId), dueDate: due, daysLeft, sittingsLeft: null, blocksPlanned: 0, atRisk: false });
  }
  for (const task of params.tasks) {
    const isDegree = task.area === "degree" || (task.courseId !== undefined && degree.has(task.courseId));
    if (!isDegree || !isOpenTask(task) || !task.dueDate || task.dueDate > until) continue;
    const sittingsLeft = task.estimatedPomodoros !== undefined ? Math.max(0, task.estimatedPomodoros - (task.completedPomodoros ?? 0)) : null;
    const daysLeft = daysBetween(params.today, task.dueDate);
    const blocks = slotRefsWhere(params.slotRefInputs, refersToTask(task.id)).filter((ref) => ref.timing !== "past" && ref.date <= task.dueDate!).length;
    items.push({ kind: "task", id: task.id, title: task.title, courseId: task.courseId, courseName: task.courseId ? courseName.get(task.courseId) : undefined, dueDate: task.dueDate, daysLeft, sittingsLeft, blocksPlanned: blocks, atRisk: isAtRisk(sittingsLeft, daysLeft) });
  }
  return items.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

/** Admin and personal tasks due within the horizon (by area when set, else by the task's own category). */
export function adminItems(params: { tasks: Pick<Task, "id" | "title" | "status" | "dismissedAt" | "dueDate" | "area" | "category">[]; today: string; horizonDays: number }) {
  const until = addDaysToKey(params.today, params.horizonDays);
  return params.tasks
    .filter((task) => isOpenTask(task) && task.dueDate && task.dueDate <= until && (task.area ? task.area === "admin" || task.area === "personal" : task.category === "admin" || task.category === "personal"))
    .map((task) => ({ id: task.id, title: task.title, dueDate: task.dueDate!, daysLeft: daysBetween(params.today, task.dueDate!), overdue: task.dueDate! < params.today }))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}
