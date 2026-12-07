"use client";

import { limit, orderBy } from "firebase/firestore";
import { useMemo } from "react";
import { useFeatures } from "@/hooks/use-features";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useUserSettings } from "@/hooks/use-user-settings";
import { coachSettingsOf } from "@/lib/coach";
import { dateKeyOfIso, scheduleDayKey, sessionDayKey, todayKey } from "@/lib/dates";
import type { MetricInputs } from "@/lib/metrics";
import { currentMinute } from "@/lib/schedule";
import type { DailySchedule, Day, Paper, PomodoroSession, WeeklyTargets } from "@/types";

/** One subscription set for Coach → Week: everything `computeMetrics` reads, plus the weekly-target docs and Coach settings. */
export function useCoachData() {
  const { settings } = useUserSettings();
  const { enabledModules } = useFeatures();
  const { items: sessions, loading: sessionsLoading } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [orderBy("completedAt", "desc")], []));
  const { items: schedules } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [], []));
  const { items: days } = useUserCollection<Day>("days", useMemo(() => [], []));
  const { items: papers } = useUserCollection<Paper>("papers", useMemo(() => [], []));
  const { items: targets } = useUserCollection<WeeklyTargets>("weeklyTargets", useMemo(() => [], []));
  const { items: activity } = useUserCollection<{ id: string; at: string; tool: string; title?: string; actingAs?: string; targetType?: string }>("mcpActivity", useMemo(() => [orderBy("at", "desc"), limit(150)], []));
  const today = todayKey();
  const scheduleDay = scheduleDayKey();
  const minute = currentMinute();

  const inputs: MetricInputs = useMemo(
    () => ({
      sessions,
      sessionDay: sessionDayKey,
      minuteOf: (iso) => currentMinute(new Date(iso)),
      dayOf: dateKeyOfIso,
      schedules: schedules.map((schedule) => ({ dateKey: schedule.dateKey ?? schedule.id, slots: schedule.slots ?? [] })),
      days: days.map((day) => ({ date: day.date ?? day.id, dayOff: day.dayOff, review: day.review })),
      papers,
      modules: enabledModules,
      today,
      scheduleDay,
      minute
    }),
    [sessions, schedules, days, papers, enabledModules, today, scheduleDay, minute]
  );

  return { inputs, sessions, targets, activity, settings, coach: coachSettingsOf(settings.coach), loading: sessionsLoading };
}
