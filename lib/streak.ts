import { getDay, parseISO } from "date-fns";
import type { LoadIndexSnapshot, UserSettings } from "@/types";

/**
 * The on-track streak: consecutive days whose Workload reached the person's threshold. One definition,
 * read by the dashboard, /plan/week and the MCP overview, so they can't disagree about the number.
 *
 * - **Threshold**: `UserSettings.streakThreshold`, one of 0.8 / 0.9 / 1.0 (default 0.9, what the streak
 *   always used). A day counts when its Workload value is at least that.
 * - **Days that don't count either way**: a day off, and a non-working weekday with nothing planned on
 *   it, are skipped: they neither add to the streak nor break it. So is today while it is still short
 *   of the threshold: a day in progress is not a missed one.
 * - **Tolerated slips**: a long streak survives the odd bad day. Every {@link DAYS_PER_FORGIVEN_SLIP}
 *   counted days earn one slip: `earned = floor(days / 7)`. A day under the threshold spends one if one is
 *   banked, and then the streak carries on unchanged: the forgiven day adds nothing to the count and
 *   isn't one of the days that earn the next slip. Two misses in a row are never forgiven (that is a
 *   lapse, not a slip) and, with no slip banked, a miss ends the streak. Ending it resets the count
 *   and the bank, so the next streak earns its slips afresh.
 *   So: 6 days then a miss ends it; 7 days, a miss, then more days carries on at 7, 8, 9...; 14 days
 *   can absorb two misses if they aren't back to back.
 *
 * `days` must be chronological, most recent last. It walks the records it is given (a calendar day with
 * no record at all, say the app was never opened, is not a record and is not a miss).
 */
export const STREAK_THRESHOLDS = [0.8, 0.9, 1.0] as const;
export const DEFAULT_STREAK_THRESHOLD = 0.9;
export const DAYS_PER_FORGIVEN_SLIP = 7;

export function streakThresholdOf(settings: Pick<UserSettings, "streakThreshold">): number {
  const value = settings.streakThreshold;
  return STREAK_THRESHOLDS.find((threshold) => threshold === value) ?? DEFAULT_STREAK_THRESHOLD;
}

export interface StreakDay {
  date: string;
  /** The day's Workload value (`LoadIndexSnapshot.value`). */
  value: number;
  /** `LoadIndexSnapshot.requiredMinutes`: what the day asked for. Absent = unknown, so a non-working day counts. */
  requiredMinutes?: number;
  dayOff?: boolean;
}

export interface StreakResult {
  /** Days that reached the threshold since the streak began (forgiven days are not in it). */
  days: number;
  /** Slips this streak has absorbed. */
  forgiven: number;
  /** The days those were (yyyy-MM-dd), oldest first. */
  forgivenDates: string[];
  /** Slips banked and not yet spent. */
  slipsBanked: number;
  /** Counted days until the next slip is earned (0 when one is banked already). */
  daysToNextSlip: number;
}

/** Stored day records, as the streak reads them. A record with no Workload snapshot isn't a streak day. */
export function streakDaysOf(days: { date: string; loadIndex?: Pick<LoadIndexSnapshot, "value" | "requiredMinutes">; dayOff?: unknown }[]): StreakDay[] {
  return days
    .filter((day) => day.loadIndex)
    .map((day) => ({ date: day.date, value: day.loadIndex!.value, requiredMinutes: day.loadIndex!.requiredMinutes, dayOff: Boolean(day.dayOff) }));
}

export function computeOnTrackStreak(
  days: StreakDay[],
  options: { threshold?: number; workingDaysOfWeek?: number[]; todayKey?: string } = {}
): StreakResult {
  const threshold = options.threshold ?? DEFAULT_STREAK_THRESHOLD;
  let counted = 0;
  let forgivenDates: string[] = [];
  let lastWasMiss = false;
  for (const day of days) {
    if (day.dayOff) continue;
    const nonWorking = options.workingDaysOfWeek ? !options.workingDaysOfWeek.includes(getDay(parseISO(day.date))) : false;
    if (nonWorking && (day.requiredMinutes ?? 1) === 0) continue;
    const reached = day.value >= threshold - 1e-9;
    if (day.date === options.todayKey && !reached) continue;
    if (reached) {
      counted += 1;
      lastWasMiss = false;
      continue;
    }
    const banked = Math.floor(counted / DAYS_PER_FORGIVEN_SLIP) - forgivenDates.length;
    if (!lastWasMiss && banked >= 1) {
      forgivenDates = [...forgivenDates, day.date];
      lastWasMiss = true;
    } else {
      counted = 0;
      forgivenDates = [];
      lastWasMiss = false;
    }
  }
  const slipsBanked = Math.max(0, Math.floor(counted / DAYS_PER_FORGIVEN_SLIP) - forgivenDates.length);
  return {
    days: counted,
    forgiven: forgivenDates.length,
    forgivenDates,
    slipsBanked,
    daysToNextSlip: slipsBanked > 0 ? 0 : DAYS_PER_FORGIVEN_SLIP - (counted % DAYS_PER_FORGIVEN_SLIP)
  };
}

/** The one line every surface shows beside the count, so the dashboard, /plan/week and Claude word it alike. */
export function describeStreakSlips(streak: StreakResult): string | null {
  if (streak.forgiven === 0) return null;
  const last = streak.forgivenDates[streak.forgivenDates.length - 1];
  return `${streak.forgiven} slip${streak.forgiven === 1 ? "" : "s"} forgiven (latest ${last})`;
}
