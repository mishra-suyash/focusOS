/**
 * A day's blocks as the app opens it: the saved plan plus the class, commitment, routine and
 * weekly-planning blocks every date adds for itself. A saved schedule doc doesn't always hold all of
 * them (a routine edited since, a commitment added later), so anything that decides what is free on
 * a day has to read this, not the bare doc. Shared by the MCP server (`lib/mcp/day.ts`) and the
 * app's early-start offer (`hooks/use-early-start.ts`), so both see the same day.
 */
import { courseSlotsForDate } from "@/lib/courses";
import { commitmentSlotsForDate, withCommitments } from "@/lib/recurring-tasks";
import { DEFAULT_ROUTINE_BLOCKS, routineSlotsForDate } from "@/lib/routine";
import { mergeMissingLockedSlots, minutesFromTime, sortedSlots } from "@/lib/schedule";
import { isBreakMode } from "@/lib/terms";
import { rangeOverlapsSlots } from "@/lib/timeline";
import { weeklyPlanningSlotForDate } from "@/lib/weekplan";
import type { Course, RecurringTaskTemplate, ScheduleSlot, Term, TrainingPlan, UserSettings } from "@/types";

export interface DayLayerSources {
  terms: Term[];
  courses: Course[];
  templates: RecurringTaskTemplate[];
  settings: Pick<UserSettings, "routineBlocks" | "weeklyPlanning">;
  /** The courses module is on (classes only appear on the day when it is). */
  coursesEnabled: boolean;
  /** OpenGym's weekday plan (plan/23 §6): gym blocks take the planned routine. Optional: absent = plain gym blocks. */
  trainingPlan?: Pick<TrainingPlan, "days"> | null;
}

/** `/plan/week`'s `daySlotsWithFixed`, with `/plan/day`'s course-module gate and routine yield. */
export function openedDaySlots(date: string, saved: ScheduleSlot[], { terms, courses, templates, settings, coursesEnabled, trainingPlan }: DayLayerSources): ScheduleSlot[] {
  const classSlots = isBreakMode(terms, date) || !coursesEnabled ? [] : courseSlotsForDate(courses, date);
  const commitments = commitmentSlotsForDate(templates, date, saved);
  // Routine yields to every commitment on this date, including one already saved onto it.
  const yieldTo = [...classSlots, ...commitmentSlotsForDate(templates, date)];
  const routine = routineSlotsForDate(settings.routineBlocks ?? DEFAULT_ROUTINE_BLOCKS, date, trainingPlan).filter(
    (slot) => !rangeOverlapsSlots(minutesFromTime(slot.startTime), minutesFromTime(slot.endTime), yieldTo)
  );
  const base = saved.length > 0 ? mergeMissingLockedSlots(withCommitments(saved, commitments), [...classSlots, ...routine]) : [...classSlots, ...commitments, ...routine];
  const anchor = weeklyPlanningSlotForDate(settings.weeklyPlanning, date);
  return sortedSlots(anchor && !base.some((slot) => slot.id === anchor.id) ? [...base, anchor] : base);
}
