"use client";

import { degreeCourseIds } from "@/lib/terms";
import { orderBy } from "firebase/firestore";
import { useMemo } from "react";
import { useCurrentMinute } from "@/hooks/use-current-minute";
import { useCourseCheckpoints } from "@/hooks/use-course-checkpoints";
import { useDay } from "@/hooks/use-day";
import { useRevisionCounts } from "@/hooks/use-revision-counts";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useUserSettings } from "@/hooks/use-user-settings";
import { todayMetrics } from "@/lib/analytics";
import { scheduleDayKey } from "@/lib/dates";
import { buildLoadIndexSnapshot, loadIndexScope } from "@/lib/loadindex";
import { plannedWorkOf } from "@/lib/planned-work";
import { computeWorkloadPace, type WorkloadPace } from "@/lib/workload-pace";
import type { Course, DailySchedule, Goal, LoadIndexSnapshot, Paper, PomodoroSession, ScheduleSlot, Task, Term } from "@/types";

/**
 * The same live Workload computation the Dashboard's widget shows, recomputed from current data
 * on every render — never the stale cron/end-of-day snapshot saved on `Day.loadIndex`. Extracted
 * so every surface claiming to show "today's Workload" (Dashboard, the floating/PiP widget) agrees
 * on one number instead of drifting apart.
 */
export function useLiveLoadIndex(todayKey: string) {
  const { settings } = useUserSettings();
  const { items: tasks } = useUserCollection<Task>("tasks", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: sessions } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [orderBy("completedAt", "desc")], []));
  const { items: dailySchedules } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [orderBy("updatedAt", "desc")], []));
  const { items: terms } = useUserCollection<Term>("terms", useMemo(() => [orderBy("startDate", "desc")], []));
  const { items: courses } = useUserCollection<Course>("courses", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: goals } = useUserCollection<Goal>("goals", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: papers } = useUserCollection<Paper>("papers", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { allCheckpoints } = useCourseCheckpoints(courses);
  const { dueCount, reviewedTodayCount } = useRevisionCounts(todayKey);
  const { day } = useDay(todayKey);
  const dailySchedule = dailySchedules.find((item) => item.dateKey === todayKey);
  const metrics = todayMetrics(tasks, sessions);

  return buildLoadIndexSnapshot({
    planned: plannedWorkOf(dailySchedule?.slots ?? [], papers, degreeCourseIds(courses, terms)),
    revisionDueCount: dueCount,
    revisionsCompletedCount: reviewedTodayCount,
    checkpoints: allCheckpoints,
    courses,
    goals,
    terms,
    focusedMinutes: metrics.workloadMinutes,
    todayKey,
    isDayOff: Boolean(day?.dayOff),
    ...loadIndexScope(settings)
  });
}

/**
 * Workload's pace while the day runs (lib/workload-pace.ts): the Dashboard card and the floating
 * widget both read it through here, so they agree. Re-renders every minute, since a sitting ending
 * moves it. Pace runs only while `dateKey` is the date the clock is on (the day-frame rule): past
 * midnight a day that hasn't ended has no sittings still to come.
 */
export function useWorkloadPace(dateKey: string, snapshot: LoadIndexSnapshot, slots: ScheduleSlot[], isDayOff: boolean): WorkloadPace {
  const minute = useCurrentMinute();
  const { settings } = useUserSettings();
  return computeWorkloadPace({
    snapshot,
    slots,
    nowMinute: dateKey === scheduleDayKey() ? minute : undefined,
    isDayOff,
    workingWindow: settings.workingWindow
  });
}

/** `useLiveLoadIndex` plus its pace, for a surface that has neither the snapshot nor the slots to hand. */
export function useLiveWorkload(todayKey: string) {
  const snapshot = useLiveLoadIndex(todayKey);
  const { items: dailySchedules } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [orderBy("updatedAt", "desc")], []));
  const { day } = useDay(todayKey);
  const slots = dailySchedules.find((item) => item.dateKey === todayKey)?.slots ?? [];
  const pace = useWorkloadPace(todayKey, snapshot, slots, Boolean(day?.dayOff));
  return { snapshot, pace };
}
