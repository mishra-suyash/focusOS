"use client";

import { useMemo } from "react";
import { GradeChip } from "@/components/coach/week-view";
import { useTodayBody } from "@/hooks/use-today-body";
import { useCoachData } from "@/hooks/use-coach-data";
import { checkinIsDone } from "@/lib/body";
import { gradeOf, mondayOf, weekProgress } from "@/lib/coach";
import { computeMetrics, METRIC_DEFS, type MetricValue } from "@/lib/metrics";

/** plan/23 §10 — on every Coach sub-tab: this week's PhD and Life grades (live) and what today asks for. */
export function CoachHeader() {
  const { inputs, coach } = useCoachData();
  const body = useTodayBody();
  const grades = useMemo(() => {
    const start = mondayOf(inputs.today);
    const through = weekProgress(start, inputs.today).elapsedThrough;
    const actuals = computeMetrics(inputs, start, through < start ? start : through);
    const pick = (group: "phd" | "life") => Object.fromEntries(METRIC_DEFS.filter((d) => d.group === group).map((d) => [d.key, actuals[d.key] as MetricValue]));
    return { phd: gradeOf(coach.rubrics.phd, pick("phd")), life: gradeOf(coach.rubrics.life, pick("life")) };
  }, [inputs, coach.rubrics]);
  const tick = (done: boolean) => <span className={done ? "text-moss-700 dark:text-moss-300" : "text-ink-500"}>{done ? "✓" : "✗"}</span>;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3" data-testid="coach-header">
      <GradeChip label="PhD" grade={grades.phd} />
      <GradeChip label="Life" grade={grades.life} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-ink-200 px-3 py-1.5 text-sm dark:border-ink-700">
        <span className="label">Today</span>
        <span>Workout: {body.todayRoutine ? <>{body.todayRoutine.routineName} {tick(body.workedOutToday)}</> : <span className="text-ink-500">{body.synced ? "rest" : "not synced"}</span>}</span>
        <span>Weigh-in {tick(body.weighedInToday)}</span>
        <span>Check-in {tick(checkinIsDone(body.todaysCheckin))}</span>
      </div>
    </div>
  );
}
