import { addDaysToKey } from "../../lib/dates";
import { check } from "./mcp-harness";
import type { openHarness } from "./mcp-harness";

type Harness = Awaited<ReturnType<typeof openHarness>>;

/** An ISO instant that is `hh:mm` on `date` in `timeZone` (tries each UTC hour; minutes carry over). */
function isoAt(date: string, minutes: number, timeZone: string): string {
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false, year: "numeric", month: "2-digit", day: "2-digit" });
  for (let offset = -14 * 60; offset <= 14 * 60; offset += 15) {
    const instant = new Date(Date.parse(`${date}T00:00:00Z`) + (minutes - offset) * 60_000);
    const parts = Object.fromEntries(fmt.formatToParts(instant).map((p) => [p.type, p.value]));
    if (`${parts.year}-${parts.month}-${parts.day}` === date && Number(parts.hour) * 60 + Number(parts.minute) === minutes) return instant.toISOString();
  }
  throw new Error("no instant found");
}

export async function p3({ call, col }: Harness, today: string) {
  console.log("P3 — check-in, OpenGym sync, Body and Energy");
  const overview = await call("get_overview");
  const tz: string = overview.body.now.timezone;
  const metric = async (from: string, to: string, keys: string[]) => (await call("get_metrics", { from, to, keys, granularity: "week" })).body.buckets?.[0] as { values: Record<string, number | null>; reasons?: Record<string, string> };

  // Before any sync: unknown, not zero.
  const empty = await call("get_body", { from: addDaysToKey(today, -13), to: today });
  check("get_body says nothing has been synced yet", !empty.isError && String(empty.body.note ?? "").includes("sync_opengym"), empty.text);
  const before = await metric("2026-11-30", "2026-12-06", ["trainingSessions", "weighIns"]);
  check("training and weigh-ins are null (no_data) before the first sync, never 0", before.values.trainingSessions === null && before.values.weighIns === null && before.reasons?.trainingSessions === "no_data", before);

  // A2 check-in: the person only.
  check("Butler can't write the check-in", (await call("log_checkin", { date: today, wakeTime: "07:00", as: "butler" })).isError);
  check("a future day can't be checked in", (await call("log_checkin", { date: addDaysToKey(today, 3), wakeTime: "07:00" })).isError);
  const logged = await call("log_checkin", { date: "2026-12-04", wakeTime: "07:10", bedTime: "23:15", energyAM: 4, mood: 4 });
  check("log_checkin derives sleepHours from bed and wake times", !logged.isError && logged.body.checkin.sleepHours === 7.92, logged.text);
  await call("log_checkin", { date: "2026-12-05", wakeTime: "08:15", sleepHours: 6.5, energyAM: 3 });
  const day = await call("get_day", { date: "2026-12-04" });
  check("get_day returns checkin (§11 acceptance)", JSON.stringify(day.body).includes('"wakeTime":"07:10"'), day.text.slice(0, 200));
  const week = await call("get_week", { weekStart: "2026-11-30" });
  check("get_week returns checkin per day", JSON.stringify(week.body).includes('"energyAM":4'));
  const checkinMetrics = await metric("2026-11-30", "2026-12-06", ["wakeLogged", "wakeWithinAnchor", "sleepHoursMean", "energyMean"]);
  check("wakeLogged counts 2, wakeWithinAnchor counts 1 (07:10 ok, 08:15 not)", checkinMetrics.values.wakeLogged === 2 && checkinMetrics.values.wakeWithinAnchor === 1, checkinMetrics);
  check("sleepHoursMean is the mean of 7.92 and 6.5", checkinMetrics.values.sleepHoursMean === 7.21, checkinMetrics);
  check("energyMean includes the morning ratings", (checkinMetrics.values.energyMean ?? 0) >= 3 && (checkinMetrics.values.energyMean ?? 0) <= 4, checkinMetrics);

  // OpenGym sync, with a gym block on 4 Dec (the §11 acceptance case).
  const stamp = new Date().toISOString();
  await col("dailySchedules").doc("2026-12-04").set({ dateKey: "2026-12-04", slots: [{ id: "routine-gym", title: "Gym", type: "gym", startTime: "17:30", endTime: "18:30", status: "upcoming", locked: true }, { id: "g2", title: "Gym", type: "gym", startTime: "07:00", endTime: "07:30", status: "upcoming" }], createdAt: stamp, updatedAt: stamp });
  check("a future workout is refused", (await call("sync_opengym", { workouts: [{ id: "w-future", date: addDaysToKey(today, 2), durationMin: 50 }] })).isError);
  check("an empty sync is refused", (await call("sync_opengym", {})).isError);
  const synced = await call("sync_opengym", {
    workouts: [{ id: "ogw-1204", date: "2026-12-04", routineId: "leg", routineName: "Leg Day · Squat & Core", startedAt: isoAt("2026-12-04", 17 * 60 + 45, tz), durationMin: 62, setsDone: 18, setsPlanned: 20, volume: 9100, prs: ["Squat 100kg x5"] }, { id: "ogw-1206", date: "2026-12-06", routineName: "Run", startedAt: isoAt("2026-12-06", 9 * 60, tz), durationMin: 35 }],
    bodyWeights: [{ date: "2026-12-04", weightKg: 82.4 }, { date: "2026-12-06", weightKg: 82.0 }],
    plan: { days: { "1": { routineId: "push", routineName: "Push" }, "5": { routineId: "leg", routineName: "Leg Day · Squat & Core" }, "0": null } },
    as: "butler"
  });
  check("Butler may sync", !synced.isError && synced.body.workouts === 2, synced.text);
  check("the 4 Dec workout completes that day's evening Gym block, and not the 07:00 one", synced.body.gymBlocksCompleted?.length === 1 && synced.body.gymBlocksCompleted[0].title === "Gym", synced.body);
  const saved = (await col("dailySchedules").doc("2026-12-04").get()).data() as { slots: { id: string; status: string; workoutId?: string }[] };
  check("the block is stored completed with the workout id", saved.slots.find((s) => s.id === "routine-gym")?.status === "completed" && saved.slots.find((s) => s.id === "routine-gym")?.workoutId === "ogw-1204" && saved.slots.find((s) => s.id === "g2")?.status === "upcoming", saved.slots);
  const again = await call("sync_opengym", { workouts: [{ id: "ogw-1204", date: "2026-12-04", routineName: "Leg Day · Squat & Core", startedAt: isoAt("2026-12-04", 17 * 60 + 45, tz), durationMin: 62 }] });
  check("re-syncing is safe and completes nothing twice", !again.isError && again.body.gymBlocksCompleted.length === 0, again.text);
  const body = await call("get_body", { from: "2026-11-30", to: "2026-12-06" });
  const blocks = body.body.gymBlocks as { slotId: string; state: string; workoutId: string | null }[];
  check("get_body: the evening block is done, the 07:00 block is missed", blocks.find((b) => b.slotId === "routine-gym")?.state === "done" && blocks.find((b) => b.slotId === "g2")?.state === "missed", blocks);
  check("get_body: the 6 Dec run with no gym block is unplanned (a ghost block)", (body.body.unplanned as { id: string }[]).some((w) => w.id === "ogw-1206"), body.body.unplanned);
  check("get_body: weekday plan comes back", body.body.plan?.["5"]?.routineName?.startsWith("Leg Day"), body.body.plan);
  check("weight trend is withheld under 14 days", body.body.weight.trendKgPerWeek == null && String(body.body.weight.trendNote).includes("14"), body.body.weight);
  const metrics = await metric("2026-11-30", "2026-12-06", ["trainingSessions", "weighIns", "weight7dMean"]);
  check("metrics: 2 workouts, 2 weigh-ins, 7-day mean 82.2", metrics.values.trainingSessions === 2 && metrics.values.weighIns === 2 && metrics.values.weight7dMean === 82.2, metrics);

  // A trend appears once readings span 14 days.
  await call("sync_opengym", { bodyWeights: Array.from({ length: 16 }, (_, i) => ({ date: addDaysToKey("2026-11-18", i), weightKg: Number((84 - i * 0.05).toFixed(2)) })) });
  const trended = await call("get_body", { from: "2026-11-18", to: "2026-12-03" });
  check("trend appears with 14+ days, about -0.35 kg/week", typeof trended.body.weight.trendKgPerWeek === "number" && trended.body.weight.trendKgPerWeek < -0.25 && trended.body.weight.trendKgPerWeek > -0.5, trended.body.weight.trendKgPerWeek);

  const coachWeek = await call("get_coach_week", { weekStart: "2026-11-30" });
  check("get_coach_week carries today, body and energy", coachWeek.body.energy?.days?.length === 20 && coachWeek.body.body?.workouts?.length === 2 && coachWeek.body.today !== undefined, Object.keys(coachWeek.body));
  const ov = await call("get_overview");
  check("get_overview.coach has weekTargetsStatus and today's body flags", ov.body.coach?.weekTargetsStatus !== undefined && "weighedInToday" in ov.body.coach || ov.body.coach?.checkinDone !== undefined, ov.body.coach);
  check("read_collection exposes workouts (read-only mirror)", !(await call("read_collection", { name: "workouts" })).isError);
}
