/**
 * plan/23 P2 — what the Guide meetings tools and the schedule tools both need, kept apart from the tool
 * registrations so `update_block` can sync a meeting without importing the tool file (which imports it).
 */
import { saveDailySchedule, userCol } from "@/lib/admin-writes";
import { blockMirror, DEFAULT_GUIDE_NAME, feedbackAgeDays, guideSummary, isOpenFeedback, isStaleFeedback, actionItemsFromTexts } from "@/lib/guide";
import { diff, type ActivityChange } from "@/lib/mcp/activity";
import { compact, moduleDisabled, type ToolContext } from "@/lib/mcp/context";
import { minutesFromTime } from "@/lib/schedule";
import type { SlotRef } from "@/lib/slotrefs";
import type { DailySchedule, FeedbackItem, Meeting, PomodoroSession } from "@/types";

export const now = () => new Date().toISOString();
export const MEETINGS = (uid: string) => userCol(uid, "meetings");
export const FEEDBACK = (uid: string) => userCol(uid, "feedbackItems");

/** Guard shared by every tool here. */
export async function off(ctx: ToolContext) {
  return (await ctx.modules()).has("guideMeetings") ? null : moduleDisabled("guideMeetings");
}

/** Fields written to Firestore: no undefined. */
export function clean<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

/** Has the meeting started? A scheduled one by its block's start time; a dated one without a block by its date; an undated placeholder never has. */
export async function meetingStarted(ctx: ToolContext, meeting: Meeting): Promise<boolean> {
  if (meeting.status === "held" || meeting.status === "cancelled") return true;
  if (!meeting.date) return false;
  const frame = await ctx.frame();
  if (meeting.date < frame.scheduleDay) return true;
  if (meeting.date > frame.scheduleDay) return false;
  if (!meeting.slotId) return false;
  const schedule = await ctx.get<DailySchedule>("dailySchedules", meeting.date);
  const slot = schedule?.slots?.find((item) => item.id === meeting.slotId);
  return slot ? minutesFromTime(slot.startTime) <= frame.minute : false;
}

/** The meeting's block mirrors its agenda and action items (the document is the source). Skipped for a date already gone. */
export async function mirrorMeetingToBlock(ctx: ToolContext, meeting: Pick<Meeting, "date" | "slotId" | "agenda" | "actionItems">): Promise<boolean> {
  if (!meeting.date || !meeting.slotId) return false;
  const frame = await ctx.frame();
  if (meeting.date < frame.scheduleDay) return false;
  const schedule = await ctx.get<DailySchedule>("dailySchedules", meeting.date);
  const slot = schedule?.slots?.find((item) => item.id === meeting.slotId);
  if (!schedule || !slot) return false;
  await saveDailySchedule(ctx.uid, { dateKey: meeting.date, templateId: schedule.templateId, slots: schedule.slots.map((item) => (item.id === slot.id ? { ...item, meeting: blockMirror(meeting, item.meeting) } : item)) });
  ctx.meter.writes += 1;
  return true;
}

/** `update_block` set a meeting block's agenda or action items: the meeting document follows (the block keeps strings; the document keeps the task link). */
export async function syncMeetingFromBlock(ctx: ToolContext, date: string, slotId: string, patch: { agenda?: string[]; actionItems?: string[] }): Promise<ActivityChange | null> {
  if (!(await ctx.modules()).has("guideMeetings")) return null;
  const meetings = await ctx.list<Meeting>("meetings");
  const meeting = meetings.find((item) => item.slotId === slotId && item.date === date);
  if (!meeting) return null;
  const next = { ...(patch.agenda ? { agenda: patch.agenda } : {}), ...(patch.actionItems ? { actionItems: actionItemsFromTexts(patch.actionItems, meeting.actionItems) } : {}), updatedAt: now() };
  await MEETINGS(ctx.uid).doc(meeting.id).update(next);
  ctx.meter.writes += 1;
  return { targetType: "meeting", targetId: meeting.id, title: meeting.title, ...diff(meeting, { ...meeting, ...next }, ["agenda", "actionItems"]) };
}

export async function scheduleData(ctx: ToolContext) {
  const [frame, schedules, sessions] = await Promise.all([ctx.frame(), ctx.list<DailySchedule>("dailySchedules"), ctx.list<PomodoroSession>("pomodoroSessions")]);
  return { frame, inputs: { schedules: schedules.map((schedule) => ({ dateKey: schedule.dateKey ?? schedule.id, slots: schedule.slots ?? [] })), sessions, slotDateOf: frame.slotDay, today: frame.scheduleDay } };
}

export const refView = (ref: SlotRef) => ({ date: ref.date, slotId: ref.slotId, title: ref.title, time: `${ref.startTime}–${ref.endTime}`, status: ref.status, coveredMinutes: ref.coveredMinutes, timing: ref.timing });

export function meetingView(meeting: Meeting) {
  return compact({
    id: meeting.id,
    with: meeting.with,
    title: meeting.title,
    date: meeting.date,
    slotId: meeting.slotId,
    status: meeting.status,
    agenda: meeting.agenda,
    agendaSentAt: meeting.agendaSentAt,
    notes: meeting.notes,
    actionItems: meeting.actionItems,
    nextMeetingAsked: meeting.nextMeetingAsked || undefined,
    taskId: meeting.taskId,
    createdBy: meeting.createdBy,
    heldAt: meeting.heldAt
  });
}

export function feedbackView(item: FeedbackItem, meetings: Meeting[], today: string, dayOf: (iso: string) => string, blocks = 0) {
  const age = feedbackAgeDays(item, meetings, today, dayOf);
  return compact({
    id: item.id,
    meetingId: item.meetingId,
    text: item.text,
    kind: item.kind,
    status: item.status,
    dueDate: item.dueDate,
    ageDays: age,
    stale: isOpenFeedback(item) && isStaleFeedback(age, item.linkedTaskIds.length, blocks) ? true : undefined,
    linkedTaskIds: item.linkedTaskIds,
    linkedGoalId: item.linkedGoalId,
    linkedPaperId: item.linkedPaperId,
    linkedCodebaseId: item.linkedCodebaseId,
    evidence: item.evidence,
    source: item.source,
    confirmed: item.confirmed,
    proposedStatus: item.proposedStatus,
    capturedFrom: item.capturedFrom,
    addressedAt: item.addressedAt
  });
}

/** `get_overview.guide` and the guide part of `get_coach_week`: null while the module is off. */
export async function guideOverview(ctx: ToolContext) {
  if (!(await ctx.modules()).has("guideMeetings")) return null;
  const [frame, meetings, feedback] = await Promise.all([ctx.frame(), ctx.list<Meeting>("meetings"), ctx.list<FeedbackItem>("feedbackItems")]);
  const summary = guideSummary(meetings, feedback, frame.today, frame.at);
  return compact({ ...summary, name: ((await ctx.settings()).coach?.guideName ?? DEFAULT_GUIDE_NAME) as string });
}

/** What the person should raise at the next meeting: the open feedback and the week's targets still short (spec §4.3 `get_meeting_prep`). */
export async function openFeedbackForPrep(ctx: ToolContext) {
  const [frame, meetings, feedback] = await Promise.all([ctx.frame(), ctx.list<Meeting>("meetings"), ctx.list<FeedbackItem>("feedbackItems")]);
  return feedback
    .filter(isOpenFeedback)
    .sort((a, b) => feedbackAgeDays(b, meetings, frame.today, frame.at) - feedbackAgeDays(a, meetings, frame.today, frame.at))
    .map((item) => feedbackView(item, meetings, frame.today, frame.at));
}

