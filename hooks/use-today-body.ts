"use client";

import { where } from "firebase/firestore";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useDay } from "@/hooks/use-day";
import { useFeatures } from "@/hooks/use-features";
import { useUserCollection } from "@/hooks/use-user-collection";
import { plannedRoutineOn } from "@/lib/body";
import { todayKey } from "@/lib/dates";
import { subscribeDoc } from "@/lib/firestore";
import type { BodyMetric, TrainingPlan, Workout } from "@/types";

/**
 * Today's slice of training and body, for the morning card and the Coach header: today's check-in (the day
 * document Today already reads), the weekday plan, today's weigh-in and today's workouts, and nothing else.
 * No subscriptions at all while the Coach module is off.
 */
export function useTodayBody() {
  const { user } = useAuth();
  const { isEnabled } = useFeatures();
  const enabled = isEnabled("coach");
  const today = todayKey();
  const { day } = useDay(today);
  const [plan, setPlan] = useState<TrainingPlan | null>(null);
  const [reading, setReading] = useState<BodyMetric | null>(null);
  const { items: workoutsToday } = useUserCollection<Workout>("workouts", useMemo(() => [where("date", "==", today)], [today]), enabled);

  useEffect(() => {
    if (!user || !enabled) return;
    const stopPlan = subscribeDoc<TrainingPlan>(user.uid, "trainingPlan", "current", setPlan);
    const stopReading = subscribeDoc<BodyMetric>(user.uid, "bodyMetrics", today, setReading);
    return () => {
      stopPlan();
      stopReading();
    };
  }, [user, enabled, today]);

  return {
    enabled,
    today,
    todayRoutine: plannedRoutineOn(plan, today),
    workedOutToday: workoutsToday.length > 0,
    weighedInToday: Boolean(reading),
    todaysCheckin: day?.checkin,
    /** OpenGym has been synced at least once (its weekday plan is there): the weigh-in prompt only makes sense then. */
    synced: Boolean(plan)
  };
}
