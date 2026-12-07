"use client";

import { orderBy, where } from "firebase/firestore";
import { useMemo } from "react";
import { useUserCollection } from "@/hooks/use-user-collection";
import { scheduleDayKey, sessionSlotDayKey, todayKey } from "@/lib/dates";
import type { DailySchedule, PomodoroSession, Task } from "@/types";

/**
 * What Coach → Code reads: the sessions logged in code-reading blocks (queried by `codebaseId`, so a
 * module's minutes are the same in the app as over MCP, not "the latest 400 sessions"), the implementation
 * and code sessions for the outcomes list, the tasks, and the day documents for linked blocks.
 */
export function useCodeWork() {
  const { items: codeSessions } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [where("codebaseId", ">", "")], []));
  const { items: implSessions } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [where("track", "in", ["impl", "code"])], []));
  const { items: tasks } = useUserCollection<Task>("tasks", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: schedules } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [], []));
  const slotInputs = useMemo(
    () => ({ schedules: schedules.map((schedule) => ({ dateKey: schedule.dateKey ?? schedule.id, slots: schedule.slots ?? [] })), sessions: codeSessions, slotDateOf: sessionSlotDayKey, today: scheduleDayKey() }),
    [schedules, codeSessions]
  );
  const recentImpl = useMemo(() => [...implSessions].sort((a, b) => b.completedAt.localeCompare(a.completedAt)), [implSessions]);
  return { codeSessions, implSessions: recentImpl, tasks, slotInputs, today: todayKey() };
}

/** What Coach → Degree & admin reads: the tasks and the day documents (planned blocks per task). */
export function useDegreeWork() {
  const { items: tasks } = useUserCollection<Task>("tasks", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: schedules } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [], []));
  const slotInputs = useMemo(
    () => ({ schedules: schedules.map((schedule) => ({ dateKey: schedule.dateKey ?? schedule.id, slots: schedule.slots ?? [] })), sessions: [] as PomodoroSession[], slotDateOf: sessionSlotDayKey, today: scheduleDayKey() }),
    [schedules]
  );
  return { tasks, slotInputs, today: todayKey() };
}
