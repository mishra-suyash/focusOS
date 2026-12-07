"use client";

import { orderBy } from "firebase/firestore";
import { useMemo } from "react";
import { useUserCollection } from "@/hooks/use-user-collection";
import { dateKeyOfIso, scheduleDayKey, todayKey } from "@/lib/dates";
import { plannedRoutineOn } from "@/lib/body";
import { currentMinute } from "@/lib/schedule";
import type { BodyMetric, DailySchedule, Day, TrainingPlan, Workout } from "@/types";

/** OpenGym's mirrors plus the schedules and days the Body and Energy tabs read. */
export function useBodyData() {
  const { items: workouts } = useUserCollection<Workout>("workouts", useMemo(() => [orderBy("date", "desc")], []));
  const { items: bodyMetrics } = useUserCollection<BodyMetric>("bodyMetrics", useMemo(() => [orderBy("date", "desc")], []));
  const { items: plans } = useUserCollection<TrainingPlan>("trainingPlan", useMemo(() => [], []));
  const { items: schedules } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [], []));
  const { items: days } = useUserCollection<Day>("days", useMemo(() => [], []));
  const today = todayKey();
  const plan = plans.find((item) => item.id === "current") ?? null;
  const synced = workouts.length > 0 || bodyMetrics.length > 0 || Boolean(plan);
  return {
    workouts,
    bodyMetrics,
    plan,
    schedules,
    days,
    synced,
    today,
    scheduleDay: scheduleDayKey(),
    minute: currentMinute(),
    dayOf: dateKeyOfIso,
    todayRoutine: plannedRoutineOn(plan, today),
    weighedInToday: bodyMetrics.some((metric) => metric.date === today),
    todaysCheckin: days.find((day) => (day.date ?? day.id) === today)?.checkin
  };
}
