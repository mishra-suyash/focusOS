/**
 * Starting the next block early, when the work before it finished early or there is a gap before it.
 *
 * One rule, shared by every surface that offers it: the popup after a sitting ends early, the Now
 * card's button (in a gap, and on a block already worked), and the "Start" on an upcoming block in
 * Up next and the floating widget. The next block is moved so it starts now, rather than a sitting
 * being logged against a block whose time hasn't come: that kept the timeline, the Now card and the
 * block-start notification disagreeing about what was running.
 *
 * Invariants this keeps (see `lib/tracking.ts`):
 * - The next block must be one the app may move: not the locked or fixed layer (classes, routine,
 *   calendar events, commitments, the weekly-planning anchor), still upcoming, no focus time on it,
 *   not tentative, and a scored sitting. Meals, meetings and rest are never pulled forward. The very
 *   next block decides: a locked block next (Gym, a lecture) means no offer, never a jump over it.
 * - Sitting bounds: the "extend" shape (start now, end where it was) is offered only while it stays
 *   within `maxChunkMinutes`, because the timer clamps to that cap and a block longer than it could
 *   never reach the 60% that closes it. Otherwise only "same length" (start now, keep its length).
 * - The block running now, if any, ends now. A worked sitting (focus time on it) is marked done
 *   explicitly: the person is saying its work is finished, the same thing the day wrap-up's Done
 *   button records. Its own 60% rule is not relied on to close the shortened block, since a sitting
 *   started late can still fall short of it after the cut. An untouched sitting is never cut (moving
 *   on from it is a skip, which this is not), and nor is any block the app may not move.
 * - `plannedMinutes`: "extend" plans the next sitting at its new length, as `move_block` does, so the
 *   timer arms the longer sitting. That adds the minutes it gained to the day's Workload target and to
 *   its objective's planned minutes for the week: more time on it is what extending asks for. When a
 *   running block is cut, `fitPlannedMinutes` plans it at its shorter length on save, so the two
 *   roughly cancel; in a gap nothing is cut and the target simply grows. "Same length" changes no
 *   planned minutes.
 */
import { isScoredSitting } from "@/lib/gamify";
import { isFixedSlot, isLockedSlot, minutesFromTime, minutesToTime, REST_SLOT_TYPES, slotDuration, sortedSlots } from "@/lib/schedule";
import { slotCoverageMinutes } from "@/lib/tracking";
import type { PomodoroSession, ScheduleSlot } from "@/types";

/** Why a block can't be moved or removed. Callers word it for their audience (`lib/mcp/tools/schedule.ts`). */
export type BlockMoveRefusal = "locked" | "fixed" | "finished" | "started" | "worked";

type Sessions = Pick<PomodoroSession, "slotId" | "mode" | "minutes">[];

/** A block the app may move or remove: placed by the person or the planner, not started, not finished. */
export function blockMoveRefusal(slot: ScheduleSlot, day: { isClockDay: boolean; minute: number; sessionsOnDate: Sessions }): BlockMoveRefusal | null {
  if (isLayerBlock(slot) === "locked") return "locked";
  if (isLayerBlock(slot) === "fixed") return "fixed";
  if (slot.status !== "upcoming") return "finished";
  if (day.isClockDay && minutesFromTime(slot.startTime) <= day.minute) return "started";
  if (slotCoverageMinutes(slot, day.sessionsOnDate) > 0) return "worked";
  return null;
}

function isLayerBlock(slot: ScheduleSlot): "locked" | "fixed" | null {
  if (isLockedSlot(slot) || slot.id.startsWith("routine-")) return "locked";
  if (isFixedSlot(slot) || slot.id === "weekly-planning") return "fixed";
  return null;
}

export interface EarlyStartShape {
  endTime: string;
  minutes: number;
}

export interface EarlyStartOffer {
  /** The block that would start now, as it is on the plan. */
  next: ScheduleSlot;
  /** Now, as HH:MM: the moved block's new start. */
  startTime: string;
  /** How many minutes earlier than planned it would start. */
  minutesEarly: number;
  /** Start now and keep its planned end: the block grows. Absent when that would pass the sitting cap. */
  extend?: EarlyStartShape;
  /** Start now and keep its length: everything after it stays where it is. */
  sameLength: EarlyStartShape;
  /** The block running now, which would end now. `markDone` for a worked sitting. */
  current?: { slot: ScheduleSlot; markDone: boolean; minutesCut: number };
}

export type EarlyStartVariant = "extend" | "sameLength";

/**
 * Whether the next block can start now, and the shapes it can take. `slots` is the day as opened
 * (`openedDaySlots`), `minute` the clock, `sessionsOnDate` that date's sessions. Null when there is
 * nothing to offer. Only for the clock day: a past or future date has no "now".
 */
export function earlyStartOffer(
  slots: ScheduleSlot[],
  minute: number,
  sessionsOnDate: Sessions,
  bounds: { maxChunkMinutes: number }
): EarlyStartOffer | null {
  const solid = sortedSlots(slots).filter((slot) => !slot.tentative);
  const next = solid.find((slot) => minutesFromTime(slot.startTime) > minute);
  if (!next || !isScoredSitting(next)) return null;
  if (blockMoveRefusal(next, { isClockDay: true, minute, sessionsOnDate }) !== null) return null;

  // Whatever is running now must be allowed to end now, or the moved block would overlap it.
  const running = solid.filter((slot) => minutesFromTime(slot.startTime) <= minute && minute < minutesFromTime(slot.endTime));
  if (running.length > 1) return null;
  let current: EarlyStartOffer["current"];
  if (running.length === 1) {
    const slot = running[0];
    // A block that began this very minute would be cut to nothing.
    if (isLayerBlock(slot) || minutesFromTime(slot.startTime) >= minute) return null;
    const minutesCut = minutesFromTime(slot.endTime) - minute;
    if (isScoredSitting(slot)) {
      const worked = slot.status === "completed" || slotCoverageMinutes(slot, sessionsOnDate) > 0;
      if (!worked && slot.status !== "skipped") return null;
      current = { slot, markDone: slot.status !== "skipped", minutesCut };
    } else if (REST_SLOT_TYPES.has(slot.type)) {
      current = { slot, markDone: false, minutesCut };
    } else {
      return null;
    }
  }

  const start = minutesFromTime(next.startTime);
  const end = minutesFromTime(next.endTime);
  const length = slotDuration(next);
  const extendedLength = end - minute;
  return {
    next,
    startTime: minutesToTime(minute),
    minutesEarly: start - minute,
    extend: extendedLength <= bounds.maxChunkMinutes ? { endTime: next.endTime, minutes: extendedLength } : undefined,
    sameLength: { endTime: minutesToTime(minute + length), minutes: length },
    ...(current ? { current } : {})
  };
}

/** The shape a one-click start uses: extend when it fits under the cap, else same length. */
export function defaultVariant(offer: EarlyStartOffer): EarlyStartVariant {
  return offer.extend ? "extend" : "sameLength";
}

/**
 * The day's slots with the offer applied. Every other block is returned as it was. The result is
 * what gets saved; callers still run `validateSlots` over it (the write path does).
 */
export function applyEarlyStart(slots: ScheduleSlot[], offer: EarlyStartOffer, variant: EarlyStartVariant): ScheduleSlot[] {
  const shape = variant === "extend" && offer.extend ? offer.extend : offer.sameLength;
  return slots.map((slot) => {
    if (slot.id === offer.next.id) {
      return {
        ...slot,
        startTime: offer.startTime,
        endTime: shape.endTime,
        // Extend plans the sitting at its new length, so the timer arms all of it. Same length leaves it.
        ...(variant === "extend" && offer.extend ? { plannedMinutes: shape.minutes } : {})
      };
    }
    if (offer.current && slot.id === offer.current.slot.id) {
      return { ...slot, endTime: offer.startTime, ...(offer.current.markDone ? { status: "completed" as const } : {}) };
    }
    return slot;
  });
}
