/**
 * plan/23 §1.2 — the two-way link between a block and what it is for, derived at read time.
 *
 * The spec asks for a stored `slotRefs` index on every linked entity, "maintained by the slot write
 * path". Blocks are written by the app's autosave, MCP tools, accepted proposals and the crons, so a
 * stored index would drift the first time any one of them forgot to update it. A block already names
 * its objective, so the entity's "past and upcoming blocks" is a scan of the day documents — the same
 * reasoning that makes a block's track derived live. Only the person's decisions are stored.
 */
import type { DailySchedule, PomodoroSession, ScheduleSlot, ScheduleSlotStatus } from "@/types";
import { minutesFromTime } from "@/lib/schedule";

export interface SlotRef {
  date: string;
  slotId: string;
  title: string;
  startTime: string;
  endTime: string;
  status: ScheduleSlotStatus;
  /** Focus minutes logged against this block on this date, capped at its length. */
  coveredMinutes: number;
  timing: "past" | "today" | "upcoming";
  objective?: ScheduleSlot["objectiveRef"];
}

export interface SlotRefInputs {
  schedules: Pick<DailySchedule, "dateKey" | "slots">[];
  sessions: Pick<PomodoroSession, "slotId" | "slotDateKey" | "completedAt" | "mode" | "minutes" | "dayKey">[];
  /** The date of the schedule document a session was logged against (`sessionSlotDayKey`). */
  slotDateOf: (session: Pick<PomodoroSession, "slotDateKey" | "completedAt">) => string;
  /** The schedule date for "now" (`scheduleDay`), for the timing split. */
  today: string;
}

/** Every block (any date) the predicate matches, soonest first, with the work logged against it. */
export function slotRefsWhere(inputs: SlotRefInputs, match: (slot: ScheduleSlot, date: string) => boolean): SlotRef[] {
  const minutesBySlot = new Map<string, number>();
  for (const session of inputs.sessions) {
    if (session.mode !== "work" || !session.slotId) continue;
    const key = `${inputs.slotDateOf(session)}/${session.slotId}`;
    minutesBySlot.set(key, (minutesBySlot.get(key) ?? 0) + session.minutes);
  }
  const refs: SlotRef[] = [];
  for (const schedule of inputs.schedules) {
    const date = schedule.dateKey;
    for (const slot of schedule.slots ?? []) {
      if (!match(slot, date)) continue;
      const length = Math.max(0, minutesFromTime(slot.endTime) - minutesFromTime(slot.startTime));
      refs.push({
        date,
        slotId: slot.id,
        title: slot.title,
        startTime: slot.startTime,
        endTime: slot.endTime,
        status: slot.status,
        coveredMinutes: Math.min(length, minutesBySlot.get(`${date}/${slot.id}`) ?? 0),
        timing: date < inputs.today ? "past" : date === inputs.today ? "today" : "upcoming",
        objective: slot.objectiveRef
      });
    }
  }
  return refs.sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
}

export const refersToMeeting = (meetingId: string) => (slot: ScheduleSlot) => slot.objectiveRef?.kind === "meeting" && slot.objectiveRef.id === meetingId;
export const refersToFeedback = (feedbackId: string) => (slot: ScheduleSlot) => slot.objectiveRef?.kind === "feedback" && slot.objectiveRef.id === feedbackId;
export const refersToCodebase = (codebaseId: string, moduleId?: string) => (slot: ScheduleSlot) =>
  slot.objectiveRef?.kind === "codebase" && slot.objectiveRef.id === codebaseId && (moduleId === undefined || slot.objectiveRef.moduleId === moduleId);
export const refersToTask = (taskId: string) => (slot: ScheduleSlot) => slot.assignedTaskIds?.includes(taskId) || (slot.objectiveRef?.kind === "lifeTask" && slot.objectiveRef.id === taskId);

/** ✓ happened, ✗ didn't, or still ahead — the glyph the meeting card shows beside a linked block. */
export function refOutcome(ref: SlotRef): "done" | "missed" | "upcoming" {
  if (ref.timing === "upcoming") return "upcoming";
  if (ref.status === "completed" || ref.coveredMinutes > 0) return "done";
  if (ref.timing === "today" && ref.status !== "skipped") return "upcoming";
  return "missed";
}
