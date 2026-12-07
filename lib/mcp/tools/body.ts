/**
 * plan/23 P3 — training, body weight and the morning check-in over MCP.
 *   get_body      — read: the week's plan against what was done, weight with its trend, the mirrors.
 *   sync_opengym  — the one write path into the OpenGym mirrors (Butler or the person): the server can't call
 *                   OpenGym itself, so whoever can (Butler's morning run, a chat with both connectors) passes
 *                   what OpenGym says. Mirrors are read-only to everything else.
 *   log_checkin   — the person only: wake, bed, sleep, energy, mood.
 */
import { requireScopes, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { saveDailySchedule, saveDayFields, userCol } from "@/lib/admin-writes";
import { checkinIsDone, matchWorkouts, plannedRoutineOn, sleepHoursOf, TREND_MIN_DAYS, WEIGHT_GOAL_KG, WEIGHT_RATE_BAND, weight7dMean, weightSeries, weightTrendPerWeek } from "@/lib/body";
import { addDaysToKey, zonedMinute } from "@/lib/dates";
import { actorInput, butlerNever, diff, runWrite, type ActivityChange } from "@/lib/mcp/activity";
import { compact, fail, ok, type ToolContext } from "@/lib/mcp/context";
import type { BodyMetric, Checkin, DailySchedule, Day, TrainingPlan, Workout } from "@/types";

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const needsWrite = requireScopes("read", "write");
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "yyyy-MM-dd");
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:mm");
const idempotencyKey = z.string().max(200).optional().describe("Optional. Repeating a call with the same key returns the first result instead of writing twice.");
const plainId = z.string().min(1).max(200).refine((id) => !id.includes("/"), "no slashes");

/** Everything the body figures read, in one pass. */
export async function bodyData(ctx: ToolContext) {
  const [workouts, bodyMetrics, plan] = await Promise.all([ctx.list<Workout>("workouts"), ctx.list<BodyMetric>("bodyMetrics"), ctx.get<TrainingPlan>("trainingPlan", "current")]);
  return { workouts, bodyMetrics, plan, synced: workouts.length > 0 || bodyMetrics.length > 0 || Boolean(plan) };
}

/**
 * The "today" part of `get_overview.coach` and `get_coach_week`: today's planned workout, weigh-in and
 * check-in. Four targeted reads (the plan, today's workouts, today's reading, today's day): the overview
 * is the call Butler makes most, so it must not list every workout and reading ever synced.
 */
export async function todayBody(ctx: ToolContext) {
  const frame = await ctx.frame();
  const [plan, workoutSnap, reading, day] = await Promise.all([ctx.get<TrainingPlan>("trainingPlan", "current"), userCol(ctx.uid, "workouts").where("date", "==", frame.today).limit(1).get(), ctx.get<BodyMetric>("bodyMetrics", frame.today), ctx.get<Day>("days", frame.today)]);
  ctx.meter.reads += Math.max(1, workoutSnap.size);
  const planned = plannedRoutineOn(plan, frame.today);
  return {
    trainingToday: planned ? { routine: planned.routineName, done: !workoutSnap.empty } : null,
    weighedInToday: Boolean(reading),
    checkinDone: checkinIsDone(day?.checkin)
  };
}

export function registerBodyTools(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    "get_body",
    {
      title: "Training and body weight",
      description:
        "Training and body weight for a date range (at most 92 days): the weekday plan (which routine OpenGym plans for each weekday), each gym block with the workout that fell inside it (± 60 minutes) — done, missed or upcoming — workouts with no gym block around them (`unplanned`), daily weigh-ins with a 7-day mean, the goal line (77 kg) and target-rate band, and the trend in kg/week (null until there are 14 days of readings). These are mirrors of OpenGym, refreshed by sync_opengym; `lastSynced` says how fresh.",
      inputSchema: z.object({ from: dateKey, to: dateKey }),
      annotations: READ
    },
    async ({ from, to }) => {
      if (to < from) return fail("`to` must not be before `from`.");
      if (addDaysToKey(from, 92) < to) return fail("Ask for at most 92 days at a time.");
      const [frame, data, schedules] = await Promise.all([ctx.frame(), bodyData(ctx), ctx.list<DailySchedule>("dailySchedules")]);
      const workouts = data.workouts.filter((workout) => workout.date >= from && workout.date <= to);
      const matching = matchWorkouts({
        schedules: schedules.filter((schedule) => (schedule.dateKey ?? schedule.id) >= from && (schedule.dateKey ?? schedule.id) <= to).map((schedule) => ({ dateKey: schedule.dateKey ?? schedule.id, slots: schedule.slots ?? [] })),
        workouts,
        minuteOf: (iso) => zonedMinute(new Date(iso), frame.timeZone),
        dayOf: frame.at,
        scheduleDay: frame.scheduleDay,
        minute: frame.minute
      });
      const metrics = data.bodyMetrics.filter((metric) => metric.date <= to);
      const readings = metrics.filter((metric) => metric.date >= from);
      const lastSynced = [...data.workouts, ...data.bodyMetrics].map((item) => item.syncedAt).concat(data.plan ? [data.plan.syncedAt] : []).sort().pop();
      const trend = weightTrendPerWeek(metrics);
      return ok(
        compact({
          from,
          to,
          lastSynced,
          note: data.synced ? undefined : "Nothing has been synced from OpenGym yet: call sync_opengym with OpenGym's workouts, body weights and weekday plan.",
          plan: data.plan?.days,
          gymBlocks: matching.blocks.map((block) => compact({ ...block, prs: block.prs.length ? block.prs : undefined })),
          unplanned: matching.unplanned.map((workout) => compact({ id: workout.id, date: workout.date, routine: workout.routineName, startedAt: workout.startedAt, durationMin: workout.durationMin, prs: workout.prs?.length ? workout.prs : undefined })),
          workouts: workouts.map((workout) => compact({ id: workout.id, date: workout.date, routine: workout.routineName, durationMin: workout.durationMin, setsDone: workout.setsDone, setsPlanned: workout.setsPlanned, volume: workout.volume, prs: workout.prs?.length ? workout.prs : undefined })),
          weight: {
            goalKg: WEIGHT_GOAL_KG,
            targetRateKgPerWeek: WEIGHT_RATE_BAND,
            points: weightSeries(readings, from, to),
            mean7d: weight7dMean(metrics, to),
            trendKgPerWeek: trend,
            trendNote: trend === null ? `The trend shows once the readings span ${TREND_MIN_DAYS} days.` : undefined
          }
        })
      );
    }
  );

  server.registerTool(
    "sync_opengym",
    {
      title: "Sync OpenGym into FocusOS",
      description:
        "Writes OpenGym's data into FocusOS's read-only mirrors, from what the caller read from OpenGym (this server can't reach it): `workouts` (finished ones: id, date, optional routineId/routineName/startedAt ISO/setsDone/setsPlanned/volume/prs, durationMin), `bodyWeights` ({date, weightKg, readings?}) and `plan` ({days: {\"0\"…\"6\": {routineId, routineName} | null}}, Sunday = 0). Upserts by OpenGym's id (workouts) and date (weights), so re-sending the last 14 days is safe. A gym block with a workout inside it (± 60 minutes) is marked completed with that workout's id. Nothing else in FocusOS changes. Butler or the person may call it; OpenGym stays the source of truth.",
      inputSchema: z.object({
        workouts: z
          .array(
            z.object({
              id: plainId,
              date: dateKey,
              routineId: z.string().max(200).optional(),
              routineName: z.string().max(200).optional(),
              startedAt: z.string().max(40).optional(),
              durationMin: z.number().min(1).max(600),
              setsDone: z.number().int().min(0).max(500).optional(),
              setsPlanned: z.number().int().min(0).max(500).optional(),
              volume: z.number().min(0).max(1_000_000).optional(),
              prs: z.array(z.string().max(200)).max(20).optional(),
              muscleSets: z.record(z.string().max(60), z.number().min(0).max(500)).optional().describe("Hard sets per muscle group, for the 30-day balance chart.")
            })
          )
          .max(200)
          .optional(),
        bodyWeights: z.array(z.object({ date: dateKey, weightKg: z.number().min(20).max(400), readings: z.array(z.object({ at: z.string().max(40).optional(), weightKg: z.number().min(20).max(400) })).max(20).optional() })).max(400).optional(),
        plan: z.object({ days: z.record(z.string().regex(/^[0-6]$/), z.object({ routineId: z.string().max(200), routineName: z.string().max(200) }).nullable()) }).optional(),
        as: actorInput,
        idempotencyKey
      }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ workouts, bodyWeights, plan, as: actor, idempotencyKey: key }) =>
      runWrite(ctx, "sync_opengym", key, async () => {
        if (!workouts?.length && !bodyWeights?.length && !plan) return fail("Nothing to sync: pass workouts, bodyWeights or plan.");
        const frame = await ctx.frame();
        const future = [...(workouts ?? []).map((w) => w.date), ...(bodyWeights ?? []).map((w) => w.date)].filter((date) => date > frame.today);
        if (future.length) return fail(`${future[0]} is in the future; OpenGym records only what has happened.`);
        const at = new Date().toISOString();
        for (const workout of workouts ?? []) {
          await userCol(ctx.uid, "workouts").doc(workout.id).set(JSON.parse(JSON.stringify({ ...workout, syncedAt: at })));
        }
        for (const weight of bodyWeights ?? []) {
          await userCol(ctx.uid, "bodyMetrics").doc(weight.date).set(JSON.parse(JSON.stringify({ date: weight.date, weightKg: weight.weightKg, readings: weight.readings, source: "opengym", syncedAt: at })));
        }
        if (plan) await userCol(ctx.uid, "trainingPlan").doc("current").set({ days: plan.days, syncedAt: at });
        ctx.meter.writes += (workouts?.length ?? 0) + (bodyWeights?.length ?? 0) + (plan ? 1 : 0);

        // A gym block with a workout inside it is completed, with that workout's id.
        const completed: { date: string; title: string; workoutId: string }[] = [];
        const changes: ActivityChange[] = [];
        const dates = [...new Set((workouts ?? []).map((workout) => workout.date))];
        if (dates.length) {
          const [allWorkouts, schedules] = await Promise.all([ctx.list<Workout>("workouts"), Promise.all(dates.map((date) => ctx.get<DailySchedule>("dailySchedules", date)))]);
          const present = schedules.filter((schedule): schedule is DailySchedule & { id: string } => Boolean(schedule));
          const matching = matchWorkouts({
            schedules: present.map((schedule) => ({ dateKey: schedule.dateKey ?? schedule.id, slots: schedule.slots ?? [] })),
            workouts: allWorkouts.filter((workout) => dates.includes(workout.date)),
            minuteOf: (iso) => zonedMinute(new Date(iso), frame.timeZone),
            dayOf: frame.at,
            scheduleDay: frame.scheduleDay,
            minute: frame.minute
          });
          for (const schedule of present) {
            const date = schedule.dateKey ?? schedule.id;
            const hits = matching.blocks.filter((block) => block.date === date && block.workoutId);
            const touched = hits.filter((hit) => {
              const slot = schedule.slots.find((item) => item.id === hit.slotId);
              return slot && (slot.status !== "completed" || slot.workoutId !== hit.workoutId);
            });
            if (touched.length === 0) continue;
            const slots = schedule.slots.map((slot) => {
              const hit = touched.find((item) => item.slotId === slot.id);
              return hit ? { ...slot, status: "completed" as const, workoutId: hit.workoutId! } : slot;
            });
            await saveDailySchedule(ctx.uid, { dateKey: date, templateId: schedule.templateId, slots });
            ctx.meter.writes += 1;
            for (const hit of touched) {
              completed.push({ date, title: hit.title, workoutId: hit.workoutId! });
              changes.push({ targetType: "block", targetId: `${date}/${hit.slotId}`, title: hit.title, before: { status: schedule.slots.find((item) => item.id === hit.slotId)?.status ?? null }, after: { status: "completed", workoutId: hit.workoutId } });
            }
          }
        }
        return {
          result: { workouts: workouts?.length ?? 0, bodyWeights: bodyWeights?.length ?? 0, plan: plan ? "updated" : undefined, gymBlocksCompleted: completed, syncedAt: at },
          changes: [{ targetType: "openGymMirror", targetId: "sync", title: "OpenGym sync", before: null, after: { workouts: workouts?.length ?? 0, bodyWeights: bodyWeights?.length ?? 0, plan: Boolean(plan) } }, ...changes]
        };
      }, actor)
  );

  server.registerTool(
    "log_checkin",
    {
      title: "Log the morning check-in",
      description: "Writes a day's check-in: wakeTime and bedTime (HH:mm), sleepHours (worked out from bed and wake when left out), energyAM and mood (1–5), a note. Fields left out are kept as they are. This is the person's own record: Butler can read it (get_day, get_week) but can't write it.",
      inputSchema: z.object({
        date: dateKey,
        wakeTime: clock.optional(),
        bedTime: clock.optional(),
        sleepHours: z.number().min(0).max(24).optional(),
        energyAM: z.number().int().min(1).max(5).optional(),
        mood: z.number().int().min(1).max(5).optional(),
        note: z.string().max(1000).optional(),
        as: actorInput,
        idempotencyKey
      }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ date, wakeTime, bedTime, sleepHours, energyAM, mood, note, as: actor, idempotencyKey: key }) => {
      const never = butlerNever(actor, "write the check-in: it is the person's own record");
      if (never) return fail(never);
      return runWrite(ctx, "log_checkin", key, async () => {
        const frame = await ctx.frame();
        if (date > frame.today) return fail(`${date} hasn't happened yet.`);
        if (wakeTime === undefined && bedTime === undefined && sleepHours === undefined && energyAM === undefined && mood === undefined && note === undefined) return fail("Nothing to log.");
        const day = await ctx.get<Day>("days", date);
        const before = day?.checkin;
        const next: Checkin = { ...before, ...JSON.parse(JSON.stringify({ wakeTime, bedTime, sleepHours, energyAM, mood, note })), source: "user" };
        if (next.sleepHours === undefined) {
          const derived = sleepHoursOf(next);
          if (derived !== null) next.sleepHours = derived;
        }
        await saveDayFields(ctx.uid, date, { checkin: next });
        ctx.meter.writes += 1;
        return { result: { date, checkin: next }, changes: [{ targetType: "checkin", targetId: date, title: `Check-in ${date}`, ...diff(before ?? null, next, ["wakeTime", "bedTime", "sleepHours", "energyAM", "mood", "note"]) }] };
      }, actor);
    }
  );
}
