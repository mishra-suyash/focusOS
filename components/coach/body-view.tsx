"use client";

import { useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { PlaceBlockDialog, type PlaceBlockRequest } from "@/components/plan/place-block-dialog";
import { useBodyData } from "@/hooks/use-body-data";
import { matchWorkouts, TREND_MIN_DAYS, WEIGHT_GOAL_KG, WEIGHT_RATE_BAND, weightSeries, weightTrendPerWeek } from "@/lib/body";
import { addDaysToKey } from "@/lib/dates";
import { mondayOf } from "@/lib/coach";
import { currentMinute } from "@/lib/schedule";
import type { Workout } from "@/types";

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function WeightChart({ points, trend }: { points: ReturnType<typeof weightSeries>; trend: number | null }) {
  if (points.length === 0) return <p className="text-sm text-ink-500">No weigh-ins in this window yet.</p>;
  const w = 560;
  const h = 170;
  const pad = 28;
  const values = points.flatMap((p) => [p.weightKg, p.mean7d ?? p.weightKg]).concat([WEIGHT_GOAL_KG]);
  const min = Math.floor(Math.min(...values) - 1);
  const max = Math.ceil(Math.max(...values) + 1);
  const dayIndex = (date: string) => (Date.parse(`${date}T12:00:00Z`) - Date.parse(`${points[0].date}T12:00:00Z`)) / 86_400_000;
  const span = Math.max(1, dayIndex(points[points.length - 1].date));
  const x = (date: string) => pad + (dayIndex(date) / span) * (w - pad * 2);
  const y = (kg: number) => pad / 2 + (1 - (kg - min) / (max - min)) * (h - pad);
  const first = points[0];
  // The target-rate band, anchored on the first 7-day mean and fanned over the window.
  const anchor = first.mean7d ?? first.weightKg;
  const last = points[points.length - 1].date;
  const weeks = dayIndex(last) / 7;
  const band = `${x(first.date)},${y(anchor)} ${x(last)},${y(anchor + WEIGHT_RATE_BAND.min * weeks)} ${x(last)},${y(anchor + WEIGHT_RATE_BAND.max * weeks)}`;
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label={`Weight, ${points.length} readings, latest ${points[points.length - 1].weightKg} kilograms`}>
        <polygon points={band} className="fill-moss-500/15" />
        {WEIGHT_GOAL_KG >= min && WEIGHT_GOAL_KG <= max ? (
          <g>
            <line x1={pad} x2={w - pad} y1={y(WEIGHT_GOAL_KG)} y2={y(WEIGHT_GOAL_KG)} stroke="currentColor" strokeDasharray="4 4" className="text-amberline" />
            <text x={w - pad} y={y(WEIGHT_GOAL_KG) - 3} textAnchor="end" className="fill-current text-[10px] text-ink-500">goal {WEIGHT_GOAL_KG} kg</text>
          </g>
        ) : null}
        <polyline fill="none" stroke="currentColor" strokeWidth={2} className="text-moss-600" points={points.filter((p) => p.mean7d !== null).map((p) => `${x(p.date)},${y(p.mean7d!)}`).join(" ")} />
        {points.map((p) => <circle key={p.date} cx={x(p.date)} cy={y(p.weightKg)} r={2.5} className="fill-ink-500" />)}
        <text x={2} y={y(max) + 8} className="fill-current text-[10px] text-ink-500">{max}</text>
        <text x={2} y={y(min)} className="fill-current text-[10px] text-ink-500">{min}</text>
      </svg>
      <p className="mt-1 text-xs text-ink-500">
        Dots: each weigh-in. Line: 7-day mean. Shaded: the {WEIGHT_RATE_BAND.min} to {WEIGHT_RATE_BAND.max} kg/week target band.{" "}
        {trend === null ? `The trend shows once readings span ${TREND_MIN_DAYS} days.` : `Trend: ${trend > 0 ? "+" : ""}${trend} kg/week.`}
      </p>
    </div>
  );
}

function MuscleBalance({ workouts, today }: { workouts: Workout[]; today: string }) {
  const sets = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const workout of workouts.filter((item) => item.date > addDaysToKey(today, -30))) for (const [muscle, count] of Object.entries(workout.muscleSets ?? {})) totals[muscle] = (totals[muscle] ?? 0) + count;
    return Object.entries(totals).sort((a, b) => b[1] - a[1]);
  }, [workouts, today]);
  if (sets.length === 0) return <p className="text-sm text-ink-500">No muscle-group data in the synced workouts yet.</p>;
  const max = Math.max(...sets.map(([, count]) => count));
  return (
    <ul className="space-y-1 text-sm">
      {sets.map(([muscle, count]) => (
        <li key={muscle} className="flex items-center gap-2">
          <span className="w-24 truncate capitalize">{muscle}</span>
          <span className="h-2 rounded-full bg-moss-600" style={{ width: `${(count / max) * 100}%`, minWidth: 4 }} />
          <span className="text-xs text-ink-500">{count}</span>
        </li>
      ))}
    </ul>
  );
}

export function CoachBody() {
  const { user } = useAuth();
  const body = useBodyData();
  const [placing, setPlacing] = useState<PlaceBlockRequest | null>(null);
  const monday = mondayOf(body.today);
  const weekDates = Array.from({ length: 7 }, (_, i) => addDaysToKey(monday, i));
  const matching = useMemo(
    () =>
      matchWorkouts({
        schedules: body.schedules.filter((s) => weekDates.includes(s.dateKey ?? s.id)).map((s) => ({ dateKey: s.dateKey ?? s.id, slots: s.slots ?? [] })),
        workouts: body.workouts.filter((w) => weekDates.includes(w.date)),
        minuteOf: (iso) => currentMinute(new Date(iso)),
        dayOf: body.dayOf,
        scheduleDay: body.scheduleDay,
        minute: body.minute
      }),
    [body.schedules, body.workouts, body.scheduleDay, body.minute, monday]
  );
  const weekWorkouts = body.workouts.filter((w) => weekDates.includes(w.date));
  const points = weightSeries(body.bodyMetrics, addDaysToKey(body.today, -59), body.today);
  const trend = weightTrendPerWeek(body.bodyMetrics);

  if (!body.synced) {
    return (
      <section className="card p-5 text-sm">
        <h2 className="mb-1 text-lg font-semibold">Body</h2>
        <p className="text-ink-500">Nothing has been synced from OpenGym yet. Butler&apos;s morning run (or you, in a chat with both connected) calls <code>sync_opengym</code> with the last 14 days; this tab fills in from that.</p>
      </section>
    );
  }
  return (
    <div className="space-y-6">
      <section className="card p-4" aria-label="This week's training">
        <h2 className="mb-3 text-lg font-semibold">This week</h2>
        <ul className="grid gap-2 sm:grid-cols-7">
          {weekDates.map((date) => {
            const planned = body.plan?.days?.[String(new Date(`${date}T12:00:00`).getDay())];
            const gym = matching.blocks.filter((block) => block.date === date);
            const done = body.workouts.filter((w) => w.date === date);
            return (
              <li key={date} className={`rounded-md border p-2 text-xs ${date === body.today ? "border-moss-600" : "border-ink-200 dark:border-ink-700"}`}>
                <p className="font-medium">{DAY[new Date(`${date}T12:00:00`).getDay()]} <span className="text-ink-500">{date.slice(8)}</span></p>
                <p className="mt-1 text-ink-500">{planned ? planned.routineName : "Rest"}</p>
                {done.map((w) => (
                  <p key={w.id} className="mt-1 text-moss-700 dark:text-moss-300">✓ {w.durationMin} min{w.prs?.length ? ` · ${w.prs.length} PR` : ""}</p>
                ))}
                {done.length === 0 && gym.some((g) => g.state === "missed") ? <p className="mt-1 text-red-600 dark:text-red-400">✗ missed</p> : null}
                {done.length === 0 && planned && date >= body.today && gym.length === 0 && user ? (
                  <button className="btn-secondary mt-1 px-1.5 py-0 text-[11px]" onClick={() => setPlacing({ heading: `Schedule ${planned.routineName}`, title: `Gym: ${planned.routineName}`, type: "gym", objective: { kind: "workout", routineRef: `opengym:${planned.routineId}`, routineName: planned.routineName }, minutes: 60, range: { min: 15, max: 180 } })}>Schedule</button>
                ) : null}
              </li>
            );
          })}
        </ul>
        <p className="mt-3 text-xs text-ink-500">{weekWorkouts.length} workout{weekWorkouts.length === 1 ? "" : "s"} done this week.</p>
        {matching.unplanned.length > 0 ? (
          <div className="mt-3 rounded-md border border-dashed border-ink-300 p-2 text-sm dark:border-ink-600">
            <p className="label mb-1">Workouts with no gym block</p>
            <ul className="space-y-1">
              {matching.unplanned.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center gap-2">
                  <span>{w.date} · {w.routineName ?? "Workout"} · {w.durationMin} min</span>
                  <button className="btn-secondary px-1.5 py-0 text-xs" onClick={() => setPlacing({ heading: "Place a gym block for this workout", title: `Gym: ${w.routineName ?? "Workout"}`, type: "gym", objective: w.routineId ? { kind: "workout", routineRef: `opengym:${w.routineId}`, routineName: w.routineName } : undefined, minutes: Math.max(15, Math.round(w.durationMin)), range: { min: 15, max: 180 } })}>Place a block</button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
      <section className="card p-4" aria-label="Weight">
        <h2 className="mb-2 text-lg font-semibold">Weight</h2>
        <WeightChart points={points} trend={trend} />
      </section>
      <section className="card p-4" aria-label="Muscle balance">
        <h2 className="mb-2 text-lg font-semibold">Muscle balance, last 30 days</h2>
        <MuscleBalance workouts={body.workouts} today={body.today} />
      </section>
      {placing ? <PlaceBlockDialog request={placing} onClose={() => setPlacing(null)} /> : null}
    </div>
  );
}
