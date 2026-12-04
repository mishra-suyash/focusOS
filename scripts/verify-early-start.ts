#!/usr/bin/env tsx
/**
 * Unit-test stand-in for lib/early-start.ts (starting the next block early), same pattern as
 * scripts/verify-tracking.ts, since this repo has no test runner.
 */
import { applyEarlyStart, blockMoveRefusal, defaultVariant, earlyStartOffer } from "../lib/early-start";
import { minutesFromTime, validateSlots } from "../lib/schedule";
import { slotAutoStatus } from "../lib/tracking";
import type { PomodoroSession, ScheduleSlot } from "../types";

const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (!ok) failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

function slot(partial: Partial<ScheduleSlot> & Pick<ScheduleSlot, "id" | "type" | "startTime" | "endTime">): ScheduleSlot {
  return { title: partial.id, status: "upcoming", ...partial };
}
function worked(slotId: string, minutes: number): PomodoroSession {
  return { id: `s-${slotId}-${minutes}`, label: "x", category: "research", mode: "work", cycle: 1, minutes, completedAt: "2026-12-04T10:00:00.000Z", slotId };
}
const at = (hhmm: string) => minutesFromTime(hhmm);
const bounds = { maxChunkMinutes: 60 };

// Today's real shape: the vLLM block done at 16:37, HABIT at 16:45, IndiaAI at 17:00, Gym 18:00.
const impl = slot({ id: "impl", type: "deep_work", startTime: "16:00", endTime: "16:30", status: "completed" });
const habit = slot({ id: "habit", type: "reading", startTime: "16:45", endTime: "17:00", plannedMinutes: 15 });
const india = slot({ id: "india", type: "admin", startTime: "17:00", endTime: "17:30", plannedMinutes: 30 });
const gym = slot({ id: "routine-gym", type: "gym", startTime: "18:00", endTime: "19:30", locked: true });
const day = [impl, habit, india, gym];

// 1. The gap: nothing running, next is an untouched sitting.
{
  const offer = earlyStartOffer(day, at("16:37"), [worked("impl", 29)], bounds);
  check("gap: offered", offer?.next.id === "habit", offer);
  check("gap: nothing to cut", offer?.current === undefined);
  check("gap: 8 min early", offer?.minutesEarly === 8);
  check("gap: extend keeps end", offer?.extend?.endTime === "17:00" && offer?.extend?.minutes === 23, offer?.extend);
  check("gap: same length", offer?.sameLength.endTime === "16:52" && offer?.sameLength.minutes === 15, offer?.sameLength);
  const extended = applyEarlyStart(day, offer!, "extend");
  const moved = extended.find((s) => s.id === "habit")!;
  check("extend: moved to now", moved.startTime === "16:37" && moved.endTime === "17:00");
  check("extend: planned at new length", moved.plannedMinutes === 23, moved.plannedMinutes);
  check("extend: valid day", validateSlots(extended).length === 0, validateSlots(extended));
  check("extend: others untouched", extended.filter((s) => s.id !== "habit").every((s, i) => s === day.filter((d) => d.id !== "habit")[i]));
  const same = applyEarlyStart(day, offer!, "sameLength").find((s) => s.id === "habit")!;
  check("same length: plannedMinutes unchanged", same.plannedMinutes === 15 && same.endTime === "16:52");
  check("default variant is extend when it fits", defaultVariant(offer!) === "extend");
}

// 2. Finished early inside a worked block: it ends now, marked done, even below the 60% rule.
{
  const a = slot({ id: "a", type: "reading", startTime: "10:00", endTime: "10:55", plannedMinutes: 55 });
  const b = slot({ id: "b", type: "reading", startTime: "11:00", endTime: "11:55", plannedMinutes: 55 });
  // Started late: 15 minutes logged, finished at 10:30. 15/30 would not close by the 60% rule alone.
  const sessions = [worked("a", 15)];
  const offer = earlyStartOffer([a, b], at("10:30"), sessions, bounds);
  check("early finish: offered", offer?.next.id === "b" && offer?.current?.slot.id === "a", offer);
  check("early finish: marks done", offer?.current?.markDone === true);
  check("early finish: 25 min cut", offer?.current?.minutesCut === 25);
  check("early finish: extend over cap is withheld (85 > 60)", offer?.extend === undefined, offer?.extend);
  check("default variant falls back to same length", defaultVariant(offer!) === "sameLength");
  const next = applyEarlyStart([a, b], offer!, "sameLength");
  const cut = next.find((s) => s.id === "a")!;
  check("current ends now and is completed", cut.endTime === "10:30" && cut.status === "completed", cut);
  check("shortened block alone would not have closed", slotAutoStatus(cut, sessions) === null);
  check("next same length", next.find((s) => s.id === "b")!.startTime === "10:30" && next.find((s) => s.id === "b")!.endTime === "11:25");
  check("valid day", validateSlots(next).length === 0, validateSlots(next));
}

// 3. An untouched sitting running now is never cut (that would be a skip).
{
  const a = slot({ id: "a", type: "deep_work", startTime: "10:00", endTime: "10:55" });
  const b = slot({ id: "b", type: "deep_work", startTime: "11:00", endTime: "11:30" });
  check("untouched current: no offer", earlyStartOffer([a, b], at("10:30"), [], bounds) === null);
  // ...unless it was skipped: then it ends now but stays skipped.
  const skipped = earlyStartOffer([{ ...a, status: "skipped" }, b], at("10:30"), [], bounds);
  check("skipped current: offered, not marked done", skipped?.current?.markDone === false);
}

// 4. Locked or fixed things: next locked, running locked, and never a jump over a locked block.
{
  check("next is routine: no offer", earlyStartOffer(day, at("17:35"), [], bounds) === null);
  const lunch = slot({ id: "routine-lunch", type: "meal", startTime: "13:00", endTime: "13:45", locked: true });
  const after = slot({ id: "after", type: "reading", startTime: "14:00", endTime: "14:55" });
  check("during routine lunch: no offer", earlyStartOffer([lunch, after], at("13:20"), [], bounds) === null);
  const before = slot({ id: "before", type: "reading", startTime: "12:00", endTime: "12:30", status: "completed" });
  check("locked block next, sitting after it: no jump", earlyStartOffer([before, lunch, after], at("12:40"), [], bounds) === null);
  const cls = slot({ id: "course-x-mon", type: "class", startTime: "15:00", endTime: "16:00" });
  check("class next: no offer", earlyStartOffer([cls], at("14:30"), [], bounds) === null);
  const commitment = slot({ id: "commitment-ta", type: "deep_work", startTime: "15:00", endTime: "15:30" });
  check("commitment next: no offer", earlyStartOffer([commitment], at("14:30"), [], bounds) === null);
  const anchor = slot({ id: "weekly-planning", type: "admin", startTime: "15:00", endTime: "15:30" });
  check("weekly-planning next: no offer", earlyStartOffer([anchor], at("14:30"), [], bounds) === null);
}

// 5. Rest and non-sitting blocks.
{
  const meal = slot({ id: "meal", type: "meal", startTime: "13:00", endTime: "13:30" });
  check("next is a meal: no offer", earlyStartOffer([meal], at("12:40"), [], bounds) === null);
  const meeting = slot({ id: "m", type: "meeting", startTime: "13:00", endTime: "13:30" });
  check("next is a meeting: no offer", earlyStartOffer([meeting], at("12:40"), [], bounds) === null);
  const brk = slot({ id: "brk", type: "break", startTime: "12:30", endTime: "12:50" });
  const s = slot({ id: "s", type: "deep_work", startTime: "12:50", endTime: "13:40" });
  const offer = earlyStartOffer([brk, s], at("12:40"), [], bounds);
  check("own break running: cut short, not marked done", offer?.current?.slot.id === "brk" && offer.current.markDone === false, offer);
  const custom = slot({ id: "c", type: "commute", startTime: "12:30", endTime: "12:50" });
  check("commute running: no offer", earlyStartOffer([custom, s], at("12:40"), [], bounds) === null);
}

// 6. Next block already worked, finished or tentative; tentative blocks are ignored as obstacles.
{
  const n = slot({ id: "n", type: "deep_work", startTime: "15:00", endTime: "15:30" });
  check("next has focus time: no offer", earlyStartOffer([n], at("14:30"), [worked("n", 5)], bounds) === null);
  check("next marked completed: no offer", earlyStartOffer([{ ...n, status: "completed" }], at("14:30"), [], bounds) === null);
  const tent = slot({ id: "t", type: "meeting", startTime: "14:00", endTime: "17:00", tentative: true });
  const offer = earlyStartOffer([tent, n], at("14:30"), [], bounds);
  check("tentative hold is not an obstacle", offer?.next.id === "n" && offer.current === undefined, offer);
  check("next tentative sitting is skipped as next", earlyStartOffer([{ ...n, tentative: true }], at("14:30"), [], bounds) === null);
}

// 7. Edge: a block that started this very minute can't be cut to nothing.
{
  const a = slot({ id: "a", type: "deep_work", startTime: "10:00", endTime: "10:30", status: "completed" });
  const b = slot({ id: "b", type: "deep_work", startTime: "10:40", endTime: "11:00" });
  check("current started this minute: no offer", earlyStartOffer([a, b], at("10:00"), [], bounds) === null);
}

// 8. blockMoveRefusal keeps the MCP rule's order.
{
  const d = { isClockDay: true, minute: at("12:00"), sessionsOnDate: [worked("w", 5)] };
  check("refusal: routine", blockMoveRefusal(slot({ id: "routine-x", type: "meal", startTime: "13:00", endTime: "13:30" }), d) === "locked");
  check("refusal: external", blockMoveRefusal(slot({ id: "e", type: "external", startTime: "13:00", endTime: "13:30" }), d) === "locked");
  check("refusal: commitment", blockMoveRefusal(slot({ id: "commitment-a", type: "admin", startTime: "13:00", endTime: "13:30" }), d) === "fixed");
  check("refusal: finished", blockMoveRefusal(slot({ id: "f", type: "admin", startTime: "13:00", endTime: "13:30", status: "completed" }), d) === "finished");
  check("refusal: started", blockMoveRefusal(slot({ id: "s", type: "admin", startTime: "11:00", endTime: "13:30" }), d) === "started");
  check("refusal: started only on the clock day", blockMoveRefusal(slot({ id: "s", type: "admin", startTime: "11:00", endTime: "13:30" }), { ...d, isClockDay: false }) === null);
  check("refusal: worked", blockMoveRefusal(slot({ id: "w", type: "admin", startTime: "13:00", endTime: "13:30" }), d) === "worked");
  check("refusal: none", blockMoveRefusal(slot({ id: "ok", type: "admin", startTime: "13:00", endTime: "13:30" }), d) === null);
}

if (failures.length > 0) {
  console.error(`verify-early-start: ${failures.length} failure(s)`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log("verify-early-start: all checks passed");
