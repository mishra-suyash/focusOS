"use client";

import { limit, orderBy } from "firebase/firestore";
import { useMemo } from "react";
import { useFeatures } from "@/hooks/use-features";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useUserSettings } from "@/hooks/use-user-settings";
import { dateKeyOfIso, scheduleDayKey, sessionSlotDayKey, todayKey } from "@/lib/dates";
import { DEFAULT_GUIDE_NAME, guideSummary } from "@/lib/guide";
import type { DailySchedule, FeedbackItem, Meeting, PomodoroSession, Task } from "@/types";

/**
 * The light read for Today's chip and capture card: the meetings and their feedback, and nothing else,
 * and nothing at all while Guide meetings is off (a module that is off costs no reads).
 */
export function useGuideCore() {
  const { isEnabled } = useFeatures();
  const { settings } = useUserSettings();
  const enabled = isEnabled("guideMeetings");
  const { items: meetings, loading: meetingsLoading } = useUserCollection<Meeting>("meetings", useMemo(() => [orderBy("createdAt", "desc")], []), enabled);
  const { items: feedback, loading: feedbackLoading } = useUserCollection<FeedbackItem>("feedbackItems", useMemo(() => [orderBy("createdAt", "desc")], []), enabled);
  const today = todayKey();
  const guideName = settings.coach?.guideName?.trim() || DEFAULT_GUIDE_NAME;
  const summary = useMemo(() => guideSummary(meetings, feedback, today, dateKeyOfIso), [meetings, feedback, today]);
  return { enabled, meetings, feedback, today, guideName, summary, loading: meetingsLoading || feedbackLoading };
}

/**
 * The Guide meetings page's read: the core plus the day documents, recent sessions and tasks its linked
 * blocks, prep and action items need. Only the page itself calls this, and only while the module is on.
 */
export function useGuideData() {
  const core = useGuideCore();
  const { items: schedules } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [], []), core.enabled);
  const { items: sessions } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [orderBy("completedAt", "desc"), limit(400)], []), core.enabled);
  const { items: tasks } = useUserCollection<Task>("tasks", useMemo(() => [orderBy("createdAt", "desc")], []), core.enabled);
  const slotInputs = useMemo(
    () => ({ schedules: schedules.map((schedule) => ({ dateKey: schedule.dateKey ?? schedule.id, slots: schedule.slots ?? [] })), sessions, slotDateOf: sessionSlotDayKey, today: scheduleDayKey() }),
    [schedules, sessions]
  );
  return { ...core, sessions, tasks, schedules, slotInputs };
}
