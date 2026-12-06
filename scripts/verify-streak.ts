#!/usr/bin/env tsx
/** Checks lib/streak.ts (the on-track streak: threshold, days off, forgiven slips) and lib/snooze.ts. */
import { computeOnTrackStreak, describeStreakSlips, streakThresholdOf, type StreakDay } from "../lib/streak";
import { isSnoozed, snoozedUntil } from "../lib/snooze";
import { computeDayScore, isScoredSitting } from "../lib/gamify";
import { plannedWorkOf } from "../lib/planned-work";
import { routineSlotsForDate } from "../lib/routine";
import { createSlot, isRestLikeSlot, withFocus } from "../lib/schedule";
import type { RoutineBlock } from "../types";

const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (!ok) failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

// Day n of December 2026 (the 1st is a Tuesday), value v.
const d = (n: number) => `2026-12-${String(n).padStart(2, "0")}`;
const run = (values: (number | "off")[], from = 1): StreakDay[] =>
  values.map((v, i) => (v === "off" ? { date: d(from + i), value: 1, requiredMinutes: 0, dayOff: true } : { date: d(from + i), value: v, requiredMinutes: 120 }));
const streak = (values: (number | "off")[], threshold = 0.9) => computeOnTrackStreak(run(values), { threshold });

check("empty", streak([]).days === 0);
check("plain run", streak([1, 1, 1]).days === 3);
check("0.9 threshold counts 0.9 exactly", streak([0.9, 0.9]).days === 2);
check("0.8 counts a day 1.0 would not", streak([0.85, 0.85], 0.8).days === 2 && streak([0.85, 0.85], 1.0).days === 0);
check("1.0 needs a full day", streak([1, 0.99], 1.0).days === 0, streak([1, 0.99], 1.0));
check("a short streak ends on a miss", streak([1, 1, 1, 0.2, 1, 1]).days === 2);
check("six days then a miss still ends it (no slip earned yet)", streak([1, 1, 1, 1, 1, 1, 0.3, 1]).days === 1);

// The formula: one slip per 7 counted days.
const seven = [1, 1, 1, 1, 1, 1, 1];
const a = streak([...seven, 0.3, 1, 1]);
check("7 days earn a slip: carries on, the slip adds nothing", a.days === 9 && a.forgiven === 1 && a.forgivenDates[0] === d(8), a);
const b = streak([...seven, 0.3, 0.3, 1]);
check("two misses in a row are a lapse", b.days === 1 && b.forgiven === 0, b);
const c = streak([...seven, 0.3, 1, 0.3, 1]);
check("the slip is spent: a second miss one day later ends it", c.days === 1 && c.forgiven === 0, c);
const e = streak([...seven, 0.3, 1, 1, 1, 1, 1, 1, 1, 0.3, 1]);
check("14 counted days bank a second slip", e.days === 15 && e.forgiven === 2, e);
check("slips banked and countdown", streak(seven).slipsBanked === 1 && streak([1, 1, 1]).daysToNextSlip === 4, [streak(seven), streak([1, 1, 1])]);
check("a spent slip isn't banked again", streak([...seven, 0.3]).slipsBanked === 0);

// Days off neither count nor break.
check("a day off in the middle is transparent", streak([1, 1, "off", 1]).days === 3);
check("a day off doesn't stand in for a slip", streak([1, "off", 0.3]).days === 0);
check("off days don't separate two misses", streak([...seven, 0.3, "off", 0.3]).days === 0);

// Non-working days: skipped only when nothing was asked of them.
const withWeekend = [
  { date: "2026-12-04", value: 1, requiredMinutes: 90 }, // Friday
  { date: "2026-12-05", value: 1, requiredMinutes: 0 }, // Saturday, nothing planned, value floored to 1 anyway
  { date: "2026-12-06", value: 0.2, requiredMinutes: 0 }, // Sunday
  { date: "2026-12-07", value: 1, requiredMinutes: 90 } // Monday
];
check("a non-working day with nothing planned is skipped", computeOnTrackStreak(withWeekend, { threshold: 0.9, workingDaysOfWeek: [1, 2, 3, 4, 5] }).days === 2);
const sundayWork = [...withWeekend.slice(0, 2), { date: "2026-12-06", value: 0.2, requiredMinutes: 60 }, withWeekend[3]];
check("a non-working day with planned work still counts", computeOnTrackStreak(sundayWork, { threshold: 0.9, workingDaysOfWeek: [1, 2, 3, 4, 5] }).days === 1);

// Today in progress never breaks it.
check("today short of the threshold is skipped", computeOnTrackStreak([{ date: d(1), value: 1 }, { date: d(2), value: 0.1 }], { todayKey: d(2) }).days === 1);
check("today at the threshold counts", computeOnTrackStreak([{ date: d(1), value: 1 }, { date: d(2), value: 0.95 }], { todayKey: d(2) }).days === 2);

check("threshold reads only the three choices", streakThresholdOf({ streakThreshold: 1 }) === 1 && streakThresholdOf({ streakThreshold: 0.8 }) === 0.8 && streakThresholdOf({ streakThreshold: 0.5 }) === 0.9 && streakThresholdOf({}) === 0.9);
check("slip line", describeStreakSlips(a) === "1 slip forgiven (latest 2026-12-08)" && describeStreakSlips(streak([1])) === null, describeStreakSlips(a));

// Snooze: six hours, per card, never touching the other.
const t0 = Date.parse("2026-12-06T10:00:00Z");
const hidden = snoozedUntil(undefined, "upNext", t0);
check("hidden just after", isSnoozed(hidden, "upNext", t0 + 1000));
check("still hidden at 5h59", isSnoozed(hidden, "upNext", t0 + 6 * 3_600_000 - 60_000));
check("back at 6h", !isSnoozed(hidden, "upNext", t0 + 6 * 3_600_000));
check("the other card is untouched", !isSnoozed(hidden, "deadlines", t0 + 1000));
check("snoozing one keeps the other's expiry", isSnoozed(snoozedUntil(hidden, "deadlines", t0 + 1000), "upNext", t0 + 2000));
check("garbage value is not hidden", !isSnoozed({ upNext: "nope" }, "upNext", t0));

// noFocus: a haircut booked as admin leaves every measure of focus work.
const haircut = createSlot({ id: "hair", title: "Haircut", type: "admin", startTime: "15:00", endTime: "16:30", noFocus: true });
const writing = createSlot({ id: "w", title: "Write", type: "deep_work", startTime: "10:00", endTime: "10:50" });
check("createSlot keeps noFocus", haircut.noFocus === true && !("noFocus" in writing && writing.noFocus));
check("a noFocus admin block is not a scored sitting", !isScoredSitting(haircut) && isScoredSitting(writing));
check("it is rest-like for the timer", isRestLikeSlot(haircut) && !isRestLikeSlot(writing) && isRestLikeSlot({ type: "meal" }));
check("it adds nothing to planned work", plannedWorkOf([haircut, writing]).minutes === 50, plannedWorkOf([haircut, writing]).minutes);
const score = computeDayScore({ slots: [haircut, writing], sessions: [{ slotId: "w", mode: "work", minutes: 50 }] });
check("or to the day score", score.sittingsPlanned === 1 && score.sittingsClosed === 1 && score.score === 80 + 20, score);
check("withFocus drops the key, never stores false", !("noFocus" in withFocus(haircut, true)) && withFocus(writing, false).noFocus === true);
const errand: RoutineBlock = { id: "walk", label: "Walk", type: "custom", startTime: "08:00", endTime: "08:30", enabled: true, noFocus: true };
check("a routine block carries noFocus onto its slot", routineSlotsForDate([errand], "2026-12-07")[0]?.noFocus === true);

if (failures.length > 0) {
  console.error(`FAIL (${failures.length})\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("verify-streak: all checks passed");
