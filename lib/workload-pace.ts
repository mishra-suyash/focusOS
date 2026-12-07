import { loadIndexBand } from "@/lib/loadindex";
import { isPlannedSitting } from "@/lib/planned-work";
import { minutesFromTime } from "@/lib/schedule";
import { sittingPlannedMinutes } from "@/lib/tracking";
import { DEFAULT_WORKING_WINDOW } from "@/lib/weekplan";
import type { LoadIndexBand, LoadIndexSnapshot, ScheduleSlot, UserSettings } from "@/types";

/**
 * Workload while the day is still running. Shown on the Dashboard card, the floating widget and
 * MCP `get_overview`, all built from this one function.
 *
 * The stored Workload (`LoadIndexSnapshot.value`) compares what you've done with what the *whole*
 * day asks for. At 11:50, with every sitting so far done, it reads 0.29 "Behind". That's the hard
 * cutoff: the day is judged against minutes that haven't happened yet. Pace asks a question the
 * day can answer at any point: **of the planned sittings that have already ended, how much did you
 * do?** That's actual ÷ planned-so-far, so a morning that follows the plan reads on pace.
 *
 * Three decisions:
 * - **Only sittings that have ended count**, like the day score's pace (lib/gamify.ts). Focus time
 *   is logged when the timer ends, so counting part of the sitting under way would show someone
 *   halfway through a sitting as behind. Before any sitting has ended, pace is `null` ("not started
 *   yet"), never 0.
 * - **Standing targets nobody planned for stay out of pace.** These are revision due, assessment
 *   prep, and the course and goal daily shares that no sitting covers. They have no time of day,
 *   so spreading them over the clock would turn an on-plan morning "Light" (the hard cutoff again).
 *   They're shown on their own line (`unplannedMinutes`) and in the forecast. Only when nothing is
 *   planned at all is the whole ask spread over the working window, so a day of pure targets still
 *   gets a pace.
 * - **The stored snapshot is unchanged.** End day, catch-up hours, the on-track streak, the day
 *   score's consistency credit and the analytics trend all keep the full-day value. Pace is what
 *   you watch during the day; the full-day value is what the day is recorded as.
 */
export interface WorkloadPace {
  /** "pace" while today has planned work still to come; "final" once it doesn't (or for another day). */
  mode: "pace" | "final";
  /** Planned-sitting minutes whose end time has passed (the working-window share when nothing is planned). */
  plannedSoFarMinutes: number;
  /** Every planned sitting's minutes today. */
  plannedMinutes: number;
  /** Required minutes no sitting is booked toward (targets not yet in the plan). */
  unplannedMinutes: number;
  /** actual ÷ plannedSoFar; null until something was due to have happened. Only meaningful in "pace" mode. */
  value: number | null;
  band: LoadIndexBand | null;
  /** End-of-day Workload if every sitting still to come is done as planned and nothing else is. */
  forecastValue: number;
  forecastBand: LoadIndexBand;
}

type PaceSlot = Pick<ScheduleSlot, "id" | "type" | "status" | "tentative" | "rescheduledTo" | "locked" | "startTime" | "endTime" | "plannedMinutes" | "track">;

export function computeWorkloadPace(input: {
  snapshot: Pick<LoadIndexSnapshot, "requiredMinutes" | "actualMinutes" | "value" | "band">;
  slots: PaceSlot[];
  /** Minutes since midnight when the day being read is the one the clock is on. Omitted = the day is over. */
  nowMinute?: number;
  isDayOff?: boolean;
  workingWindow?: UserSettings["workingWindow"];
}): WorkloadPace {
  const { snapshot, nowMinute } = input;
  const sittings = input.slots.filter(isPlannedSitting);
  const plannedMinutes = sittings.reduce((sum, slot) => sum + sittingPlannedMinutes(slot), 0);
  const required = snapshot.requiredMinutes;
  const unplannedMinutes = Math.max(0, required - plannedMinutes);
  const forecastRaw = (snapshot.actualMinutes + remainingPlanned(sittings, nowMinute)) / Math.max(required, 30);
  const forecast = input.isDayOff ? snapshot.value : Number(forecastRaw.toFixed(2));
  const base = {
    plannedMinutes,
    unplannedMinutes,
    forecastValue: forecast,
    forecastBand: input.isDayOff ? snapshot.band : loadIndexBand(forecast)
  };
  const final: WorkloadPace = { ...base, mode: "final", plannedSoFarMinutes: plannedMinutes, value: null, band: null };
  if (nowMinute == null || input.isDayOff || required <= 0) return final;

  let soFar: number;
  let stillToCome: boolean;
  if (plannedMinutes > 0) {
    soFar = sittings.filter((slot) => minutesFromTime(slot.endTime) <= nowMinute).reduce((sum, slot) => sum + sittingPlannedMinutes(slot), 0);
    stillToCome = soFar < plannedMinutes;
  } else {
    const window = input.workingWindow ?? DEFAULT_WORKING_WINDOW;
    const start = minutesFromTime(window.startTime);
    const end = minutesFromTime(window.endTime);
    const fraction = end > start ? Math.min(1, Math.max(0, (nowMinute - start) / (end - start))) : 1;
    soFar = Math.round(required * fraction);
    stillToCome = fraction < 1;
  }
  // Past the last sitting the pace and the full-day value ask the same question; show the real one.
  if (!stillToCome) return final;
  const value = soFar > 0 ? Number((snapshot.actualMinutes / soFar).toFixed(2)) : null;
  return { ...base, mode: "pace", plannedSoFarMinutes: soFar, value, band: value == null ? null : loadIndexBand(value) };
}

function remainingPlanned(sittings: PaceSlot[], nowMinute?: number): number {
  if (nowMinute == null) return 0;
  return sittings.filter((slot) => minutesFromTime(slot.endTime) > nowMinute).reduce((sum, slot) => sum + sittingPlannedMinutes(slot), 0);
}

export const paceBandLabels: Record<LoadIndexBand, string> = {
  behind: "Behind pace",
  light: "A little behind",
  on_track: "On pace",
  ahead: "Ahead of pace",
  overrun: "Well ahead"
};
