/**
 * plan/23 §6/§7.1 — training, body weight and the morning check-in, as pure functions shared by the app,
 * the MCP tools and the metrics. OpenGym stays the source of truth: `workouts`, `bodyMetrics` and
 * `trainingPlan` are read-only mirrors, and what a gym block "did" is derived from them, never stored as
 * a second opinion (a stored link would go stale the next time a sync revised a workout).
 */
import { addDaysToKey } from "@/lib/dates";
import { minutesFromTime } from "@/lib/schedule";
import type { BodyMetric, Checkin, ScheduleSlot, TrainingPlan, Workout } from "@/types";

export const WORKOUT_MATCH_TOLERANCE_MIN = 60;
export const WEIGHT_GOAL_KG = 77;
export const WEIGHT_RATE_BAND = { min: -0.5, max: -0.25 };
/** The trend label appears only once there are this many days of readings (spec §6). */
export const TREND_MIN_DAYS = 14;

/** "opengym:<routineId>" → the routine id. */
export const routineIdOf = (routineRef: string) => routineRef.replace(/^opengym:/, "");
export const routineRefOf = (routineId: string) => `opengym:${routineId}`;

export interface GymBlockMatch {
  date: string;
  slotId: string;
  title: string;
  startTime: string;
  endTime: string;
  routineRef?: string;
  /** The workout that falls inside this block (± 60 min) on this date, if any. */
  workoutId: string | null;
  durationMin: number | null;
  prs: string[];
  /** done: a workout matched. missed: the day is over and none did. upcoming: not yet. */
  state: "done" | "missed" | "upcoming";
}

export interface WorkoutMatching {
  blocks: GymBlockMatch[];
  /** Workouts with no gym block around them: shown as ghost blocks, placed in one tap. */
  unplanned: Workout[];
}

/**
 * Pairs each gym block with the workout that started inside it (± `tolerance` minutes) on that date, and
 * returns the workouts left over. A workout with no `startedAt` time can only be matched by date, to the
 * one gym block that day. A workout is paired with at most one block, a block with at most one workout.
 */
export function matchWorkouts(params: {
  schedules: { dateKey: string; slots: Pick<ScheduleSlot, "id" | "title" | "type" | "startTime" | "endTime" | "objectiveRef" | "status" | "rescheduledTo">[] }[];
  workouts: Workout[];
  /** Minutes past local midnight of an ISO instant. */
  minuteOf: (iso: string) => number;
  /** The local day an ISO instant is on. */
  dayOf: (iso: string) => string;
  /** The schedule day "now" is on, and the minute: a block of an earlier day, or one that has ended today, can be missed. */
  scheduleDay: string;
  minute: number;
  tolerance?: number;
}): WorkoutMatching {
  const tolerance = params.tolerance ?? WORKOUT_MATCH_TOLERANCE_MIN;
  const used = new Set<string>();
  const blocks: GymBlockMatch[] = [];
  const byDate = new Map<string, Workout[]>();
  for (const workout of params.workouts) byDate.set(workout.date, [...(byDate.get(workout.date) ?? []), workout]);
  for (const schedule of [...params.schedules].sort((a, b) => a.dateKey.localeCompare(b.dateKey))) {
    const gym = schedule.slots.filter((slot) => slot.type === "gym" && !slot.rescheduledTo);
    for (const slot of gym) {
      const start = minutesFromTime(slot.startTime);
      const end = minutesFromTime(slot.endTime);
      const candidates = (byDate.get(schedule.dateKey) ?? []).filter((workout) => !used.has(workout.id));
      const hit = candidates.find((workout) => {
        if (!workout.startedAt) return gym.length === 1;
        const at = params.minuteOf(workout.startedAt);
        return params.dayOf(workout.startedAt) === schedule.dateKey && at >= start - tolerance && at <= end + tolerance;
      });
      if (hit) used.add(hit.id);
      const over = schedule.dateKey < params.scheduleDay || (schedule.dateKey === params.scheduleDay && end <= params.minute);
      blocks.push({
        date: schedule.dateKey,
        slotId: slot.id,
        title: slot.title,
        startTime: slot.startTime,
        endTime: slot.endTime,
        routineRef: slot.objectiveRef?.kind === "workout" ? slot.objectiveRef.routineRef : undefined,
        workoutId: hit?.id ?? null,
        durationMin: hit?.durationMin ?? null,
        prs: hit?.prs ?? [],
        state: hit ? "done" : over ? "missed" : "upcoming"
      });
    }
  }
  return { blocks, unplanned: params.workouts.filter((workout) => !used.has(workout.id)).sort((a, b) => a.date.localeCompare(b.date)) };
}

/** The weekday plan's routine for a date (0 Sun – 6 Sat, as `getDay`). */
export function plannedRoutineOn(plan: Pick<TrainingPlan, "days"> | null | undefined, dateKey: string): { routineId: string; routineName: string } | null {
  if (!plan) return null;
  const weekday = new Date(`${dateKey}T12:00:00`).getDay();
  return plan.days?.[String(weekday)] ?? null;
}

export interface WeightPoint {
  date: string;
  weightKg: number;
  mean7d: number | null;
}

/** Daily points with a trailing 7-day mean (of the days that have readings), ascending. */
export function weightSeries(metrics: Pick<BodyMetric, "date" | "weightKg">[], from: string, to: string): WeightPoint[] {
  const sorted = [...metrics].filter((metric) => metric.date >= addDaysToKey(from, -6) && metric.date <= to).sort((a, b) => a.date.localeCompare(b.date));
  return sorted
    .filter((metric) => metric.date >= from)
    .map((metric) => {
      const window = sorted.filter((other) => other.date <= metric.date && other.date > addDaysToKey(metric.date, -7));
      return { date: metric.date, weightKg: metric.weightKg, mean7d: window.length ? Number((window.reduce((sum, other) => sum + other.weightKg, 0) / window.length).toFixed(2)) : null };
    });
}

/** The mean of the readings in the 7 days ending `to` (inclusive); null with none. */
export function weight7dMean(metrics: Pick<BodyMetric, "date" | "weightKg">[], to: string): number | null {
  const window = metrics.filter((metric) => metric.date <= to && metric.date > addDaysToKey(to, -7));
  return window.length ? Number((window.reduce((sum, metric) => sum + metric.weightKg, 0) / window.length).toFixed(2)) : null;
}

/**
 * Kg per week by least squares over the readings, or null until there are `TREND_MIN_DAYS` days between
 * the first and last reading (a label from a few days would mostly be noise).
 */
export function weightTrendPerWeek(metrics: Pick<BodyMetric, "date" | "weightKg">[]): number | null {
  const sorted = [...metrics].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length < 3) return null;
  const day = (key: string) => Date.parse(`${key}T12:00:00Z`) / 86_400_000;
  const x0 = day(sorted[0].date);
  const span = day(sorted[sorted.length - 1].date) - x0;
  if (span < TREND_MIN_DAYS) return null;
  const xs = sorted.map((metric) => day(metric.date) - x0);
  const ys = sorted.map((metric) => metric.weightKg);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  const denominator = xs.reduce((sum, x) => sum + (x - mx) ** 2, 0);
  if (denominator === 0) return null;
  const slope = xs.reduce((sum, x, i) => sum + (x - mx) * (ys[i] - my), 0) / denominator;
  return Number((slope * 7).toFixed(2));
}

const toMinutes = (clock: string) => minutesFromTime(clock);

/** Sleep hours: the stated number, else bed time → wake time (across midnight). */
export function sleepHoursOf(checkin: Pick<Checkin, "sleepHours" | "bedTime" | "wakeTime"> | undefined): number | null {
  if (!checkin) return null;
  if (typeof checkin.sleepHours === "number") return checkin.sleepHours;
  if (checkin.bedTime && checkin.wakeTime) {
    const bed = toMinutes(checkin.bedTime);
    const wake = toMinutes(checkin.wakeTime);
    const minutes = wake >= bed ? wake - bed : wake + 1440 - bed;
    return Number((minutes / 60).toFixed(2));
  }
  return null;
}

/** Within ±`band` minutes of the anchor on the clock (so 23:50 vs 00:10 is 20 minutes apart). */
export function wakeWithinAnchor(wakeTime: string | undefined, anchor: string, band = 30): boolean {
  if (!wakeTime) return false;
  const diff = Math.abs(toMinutes(wakeTime) - toMinutes(anchor));
  return Math.min(diff, 1440 - diff) <= band;
}

/** Every rating a check-in or the evening review gave on a day: the AM energy and the PM energy. */
export function energyRatings(day: { checkin?: Pick<Checkin, "energyAM">; review?: { energyRating?: number } }): number[] {
  return [day.checkin?.energyAM, day.review?.energyRating].filter((value): value is number => typeof value === "number");
}

export function checkinIsDone(checkin: Checkin | undefined): boolean {
  return Boolean(checkin && (checkin.wakeTime || checkin.bedTime || checkin.energyAM !== undefined || checkin.sleepHours !== undefined));
}
