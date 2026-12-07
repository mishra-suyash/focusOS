import { getDay, parseISO } from "date-fns";
import { degreeCourseIds } from "@/lib/terms";
import { isModuleEnabled } from "@/lib/features";
import { isGoalActiveForDate } from "@/lib/goals";
import type { PlannedWork } from "@/lib/planned-work";
import { MINUTES_PER_REVISION } from "@/lib/revision";
import { DEFAULT_WORKING_WINDOW } from "@/lib/weekplan";
import type { Checkpoint, Course, Goal, LoadIndexBand, LoadIndexSnapshot, RevisionItem, Term, Topic, UserSettings } from "@/types";

export interface LoadIndexInputs {
  /** The day's planned sittings and what they're booked toward (`plannedWorkOf`, lib/planned-work.ts). */
  planned: PlannedWork;
  revisionDueCount: number;
  revisionsCompletedCount: number;
  checkpoints: Checkpoint[];
  courses: Course[];
  focusedMinutes: number;
  todayKey: string;
  /** Optional — omitted callers simply get 0 for the goal-target term, same as before Goals existed. */
  goals?: Goal[];
  terms?: Term[];
  /** plan/15 §5.1 — today is marked off (`Day.dayOff`). Short-circuits `computeRequiredMinutes` to
   *  0 before summing any of the other terms, so a day nobody intended to work reads as a clean day
   *  rather than "Behind." Optional, defaults to false — every existing caller keeps today's
   *  behavior until it's told otherwise. */
  isDayOff?: boolean;
  /** The weekdays the week planner calls working (`getDay` numbers). Weekly targets spread over
   *  these, and any other day asks only for what's planned on it. Absent = all seven. */
  workingDaysOfWeek?: number[];
}

/**
 * What a person's settings change about the Load Index, spread after the rest of the inputs. A module
 * that's off stops counting here, as it does in the planner: Goals off can't keep raising "required
 * today" from a page you can no longer reach.
 */
export function loadIndexScope(settings: Pick<UserSettings, "workingWindow" | "packId" | "enabledModules">) {
  return {
    workingDaysOfWeek: (settings.workingWindow ?? DEFAULT_WORKING_WINDOW).daysOfWeek,
    ...(isModuleEnabled(settings, "goals") ? {} : { goals: [] }),
    ...(isModuleEnabled(settings, "courses") ? {} : { courses: [], checkpoints: [] }),
    ...(isModuleEnabled(settings, "revise") ? {} : { revisionDueCount: 0, revisionsCompletedCount: 0 })
  };
}

function isNonWorkingDay(inputs: Pick<LoadIndexInputs, "todayKey" | "workingDaysOfWeek">): boolean {
  return Boolean(inputs.workingDaysOfWeek) && !inputs.workingDaysOfWeek!.includes(getDay(parseISO(inputs.todayKey)));
}

function daysBetween(laterKey: string, earlierKey: string): number {
  return Math.round((new Date(laterKey).getTime() - new Date(earlierKey).getTime()) / 86_400_000);
}

/** One checkpoint's prep for today: prepEstimateMin spread evenly over its prep lead window, 0 outside it. */
function checkpointPrepShare(checkpoint: Checkpoint, todayKey: string): number {
  if (!checkpoint.requiresPrep || checkpoint.status === "done" || checkpoint.status === "missed" || checkpoint.status === "submitted") return 0;
  const daysUntilDue = daysBetween(checkpoint.dueAt, todayKey);
  if (daysUntilDue < 0 || daysUntilDue > checkpoint.prepLeadDays || checkpoint.prepLeadDays <= 0) return 0;
  return checkpoint.prepEstimateMin / checkpoint.prepLeadDays;
}

/** prepEstimateMin spread evenly over the checkpoint's prep lead window, summed across every checkpoint whose window covers today. */
export function checkpointPrepOwedMinutes(checkpoints: Checkpoint[], todayKey: string): number {
  return checkpoints.reduce((sum, checkpoint) => sum + checkpointPrepShare(checkpoint, todayKey), 0);
}

/** The other half of the plan's required-minutes formula, alongside `goalTargetMinutesForDay` (lib/goals.ts) — courses carry their own weekly target independent of any goal. */
function isCourseLive(course: Course, todayKey: string): boolean {
  if (course.status === "dropped") return false;
  if (course.endDate && todayKey > course.endDate) return false;
  if (course.startDate && todayKey < course.startDate) return false;
  return true;
}

export function courseTargetMinutesForDay(courses: Course[], todayKey: string, daysInWeek = 7): number {
  return courses.filter((course) => isCourseLive(course, todayKey)).reduce((sum, course) => sum + (course.targetMinutesPerWeek ?? 0) / daysInWeek, 0);
}

/**
 * plan/20 §2 — what the day asks for: every planned sitting (deep work, reading, admin), plus each
 * standing target's daily share **less what the day's sittings already book toward it**. Before, only
 * deep-work blocks counted while every focus minute counted as done, so a planned reading day read as
 * "Overrun" and a goal sitting was counted twice (as a block and as the goal's share).
 */
export function computeRequiredMinutes(inputs: LoadIndexInputs): number {
  if (inputs.isDayOff) return 0;
  const planned = inputs.planned;
  if (isNonWorkingDay(inputs)) return planned.minutes;
  const daysInWeek = inputs.workingDaysOfWeek?.length || 7;
  const net = (share: number, booked: number) => Math.max(0, share - booked);
  const revision = net(inputs.revisionDueCount * MINUTES_PER_REVISION, planned.revisionQueue);
  // plan/23 §7.2 — degree-term courses are reported apart from the PhD plan: no prep share, no weekly share.
  const degree = degreeCourseIds(inputs.courses, inputs.terms ?? []);
  const prep = inputs.checkpoints.filter((checkpoint) => !degree.has(checkpoint.courseId)).reduce((sum, checkpoint) => sum + net(checkpointPrepShare(checkpoint, inputs.todayKey), planned.byCheckpoint[checkpoint.id] ?? 0), 0);
  const courses = inputs.courses
    .filter((course) => isCourseLive(course, inputs.todayKey) && !degree.has(course.id))
    .reduce((sum, course) => sum + net((course.targetMinutesPerWeek ?? 0) / daysInWeek, planned.byCourseRevision[course.id] ?? 0), 0);
  const goals = (inputs.goals ?? [])
    .filter((goal) => isGoalActiveForDate(goal, inputs.terms ?? [], inputs.todayKey) && goal.targetHoursPerWeek)
    .reduce((sum, goal) => {
      const booked = (planned.byGoal[goal.id] ?? 0) + goal.linked.courseIds.reduce((total, courseId) => total + (planned.byGoalCourse[courseId] ?? 0), 0);
      return sum + net(((goal.targetHoursPerWeek ?? 0) * 60) / daysInWeek, booked);
    }, 0);
  return planned.minutes + revision + prep + courses + goals;
}

export function computeActualMinutes(inputs: Pick<LoadIndexInputs, "focusedMinutes" | "revisionsCompletedCount">): number {
  return inputs.focusedMinutes + inputs.revisionsCompletedCount * MINUTES_PER_REVISION;
}

export function loadIndexBand(value: number): LoadIndexBand {
  if (value < 0.6) return "behind";
  if (value < 0.9) return "light";
  if (value <= 1.15) return "on_track";
  if (value <= 1.5) return "ahead";
  return "overrun";
}

export const loadIndexBandLabels: Record<LoadIndexBand, string> = {
  behind: "Behind",
  light: "Light day",
  on_track: "On track",
  ahead: "Ahead",
  overrun: "Overrun"
};

export const loadIndexBandStyles: Record<LoadIndexBand, string> = {
  behind: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
  light: "bg-amberline/15 text-amber-700 dark:text-amber-300",
  on_track: "bg-moss-600/10 text-moss-700 dark:text-moss-400",
  ahead: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  overrun: "bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300"
};

/**
 * Floors required at 30 minutes so a nearly-empty day doesn't divide-by-near-zero into a
 * meaningless spike — except a day off (plan/15 §5.5), where required is 0 on purpose, not
 * because too little got scheduled. Flooring that to 30 anyway would price a planned day off as
 * "Behind" (0 actual / 30 floor), which would wrongly break `computeLoadIndexStreak`'s on-track
 * streak the same week this feature was added to stop penalizing a day nobody intended to work.
 * A non-working day with nothing planned on it is the same case.
 */
export function buildLoadIndexSnapshot(inputs: LoadIndexInputs): LoadIndexSnapshot {
  const requiredMinutes = computeRequiredMinutes(inputs);
  const actualMinutes = computeActualMinutes(inputs);
  const value = inputs.isDayOff || (isNonWorkingDay(inputs) && requiredMinutes === 0) ? 1 : actualMinutes / Math.max(requiredMinutes, 30);
  return {
    requiredMinutes: Math.round(requiredMinutes),
    actualMinutes: Math.round(actualMinutes),
    value: Number(value.toFixed(2)),
    band: loadIndexBand(value),
    computedAt: new Date().toISOString()
  };
}

const DEBT_WINDOW_DAYS = 14;
const DEBT_CAP_HOURS = 40;

/**
 * Rolling 14-day sum of shortfall (plan §10.2), in hours, capped so a long
 * dry spell doesn't grow into an illegible number. `history` reads directly
 * off the already-stored `Day.loadIndex` snapshots — no new Firestore field.
 */
export function computeDebtHours(history: Pick<LoadIndexSnapshot, "requiredMinutes" | "actualMinutes">[]): number {
  const window = history.slice(-DEBT_WINDOW_DAYS);
  const shortfallMinutes = window.reduce((sum, day) => sum + Math.max(0, day.requiredMinutes - day.actualMinutes), 0);
  return Math.min(DEBT_CAP_HOURS, Number((shortfallMinutes / 60).toFixed(1)));
}

/**
 * The day records catch-up hours are measured over: only days after the person last cleared them
 * (`UserSettings.catchUpClearedOn`, the Workload card's "Clear"). The day of the clear doesn't count
 * either, so clearing on a bad evening doesn't bring that same day's shortfall back when it closes.
 * Nothing is deleted: the records stay as history, and removing the date restores the old figure.
 */
export function daysSinceCatchUpClear<T extends { date: string }>(days: T[], clearedOn?: string): T[] {
  return clearedOn ? days.filter((day) => day.date > clearedOn) : days;
}

/** The on-track streak lives in lib/streak.ts (`computeOnTrackStreak`): threshold, days off and forgiven slips. */

/**
 * `topics revised >= 1 time / topics logged` for one course (plan §10.2) —
 * "revised" means the topic's linked RevisionItem has at least one completed
 * rep, not just that a revision item exists for it.
 */
export function computeCourseCoverage(topics: Topic[], revisionItems: RevisionItem[], courseId: string): number {
  const courseTopics = topics.filter((topic) => topic.courseId === courseId && topic.status !== "retired");
  if (courseTopics.length === 0) return 0;
  const revisionById = new Map(revisionItems.map((item) => [item.id, item]));
  const revisedCount = courseTopics.filter((topic) => {
    const item = topic.revisionItemId ? revisionById.get(topic.revisionItemId) : undefined;
    return (item?.reps ?? 0) >= 1;
  }).length;
  return Number((revisedCount / courseTopics.length).toFixed(2));
}
