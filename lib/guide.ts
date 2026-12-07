/**
 * plan/23 §4 — the Guide meetings module, as pure functions: what the header says, what counts as
 * "open", how a meeting and its block mirror each other, and the one-off backfill. The app, the MCP
 * tools and the verify script share this so a number reads the same in all three.
 */
import type { FeedbackItem, FeedbackKind, FeedbackStatus, Meeting, MeetingStatus, PomodoroSession, ScheduleSlot, Task } from "@/types";

export const FEEDBACK_KINDS: FeedbackKind[] = ["direction", "critique", "request", "resource"];
export const FEEDBACK_STATUSES: FeedbackStatus[] = ["open", "in_progress", "addressed", "dropped"];
export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = { open: "Open", in_progress: "In progress", addressed: "Addressed", dropped: "Dropped" };
export const FEEDBACK_KIND_LABELS: Record<FeedbackKind, string> = { direction: "Direction", critique: "Critique", request: "Request", resource: "Resource" };
export const DEFAULT_GUIDE_NAME = "NGS";

/** Whole days from `from` to `to` (both yyyy-MM-dd), never negative. */
export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T12:00:00Z`);
  const b = Date.parse(`${to}T12:00:00Z`);
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** Open = confirmed and not yet addressed or dropped. "In progress" is still open: the guide's point hasn't been dealt with. */
export function isOpenFeedback(item: Pick<FeedbackItem, "status" | "confirmed">): boolean {
  return item.confirmed && (item.status === "open" || item.status === "in_progress");
}

/** The day an item was given: its meeting's date when known, else the day it was created. */
export function feedbackGivenOn(item: Pick<FeedbackItem, "meetingId" | "createdAt">, meetings: Pick<Meeting, "id" | "date">[], dayOf: (iso: string) => string = (iso) => iso.slice(0, 10)): string {
  return meetings.find((meeting) => meeting.id === item.meetingId)?.date ?? dayOf(item.createdAt);
}

export function feedbackAgeDays(item: Pick<FeedbackItem, "meetingId" | "createdAt">, meetings: Pick<Meeting, "id" | "date">[], today: string, dayOf?: (iso: string) => string): number {
  return daysBetween(feedbackGivenOn(item, meetings, dayOf), today);
}

/** A red badge: older than a week with no task and no block linked to it (spec §4.2). */
export function isStaleFeedback(age: number, linkedTasks: number, linkedBlocks: number): boolean {
  return age > 7 && linkedTasks === 0 && linkedBlocks === 0;
}

export interface GuideSummary {
  daysSince: number | null;
  lastHeld: string | null;
  next: { id: string; date: string | null; status: MeetingStatus; title: string } | null;
  nextAsked: boolean;
  agendaSent: boolean | null;
  feedbackOpen: number;
  oldestOpenDays: number | null;
  unconfirmed: number;
  proposed: number;
}

/** The header of the tab and `get_overview.guide`: one definition. Guide meetings only (`with: "guide"`). */
export function guideSummary(meetings: Meeting[], feedback: FeedbackItem[], today: string, dayOf?: (iso: string) => string): GuideSummary {
  const guide = meetings.filter((meeting) => meeting.with === "guide");
  const held = guide.filter((meeting) => meeting.status === "held" && meeting.date && meeting.date <= today).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  const upcoming = guide
    .filter((meeting) => (meeting.status === "scheduled" || meeting.status === "requested") && (meeting.date ? meeting.date >= today : true))
    .sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
  const next = upcoming[0] ?? null;
  const open = feedback.filter(isOpenFeedback);
  const ages = open.map((item) => feedbackAgeDays(item, meetings, today, dayOf));
  return {
    daysSince: held[0]?.date ? daysBetween(held[0].date, today) : null,
    lastHeld: held[0]?.date ?? null,
    next: next ? { id: next.id, date: next.date ?? null, status: next.status, title: next.title } : null,
    nextAsked: guide.some((meeting) => meeting.nextMeetingAsked && (meeting.status === "held" || meeting.status === "cancelled")) && !upcoming.some((meeting) => meeting.status === "scheduled"),
    agendaSent: next && next.status === "scheduled" ? Boolean(next.agendaSentAt) : null,
    feedbackOpen: open.length,
    oldestOpenDays: ages.length ? Math.max(...ages) : null,
    unconfirmed: feedback.filter((item) => !item.confirmed && item.source === "butler_capture").length,
    proposed: feedback.filter((item) => item.confirmed && item.proposedStatus && isOpenFeedback(item)).length
  };
}

/** The four guide metrics over [from, to] (spec §1.3); null with no_data when there is nothing to measure. */
export function guideMetricValues(meetings: Meeting[], feedback: FeedbackItem[], from: string, to: string, today: string, dayOf?: (iso: string) => string): Record<string, number | null> {
  const guide = meetings.filter((meeting) => meeting.with === "guide");
  const held = guide.filter((meeting) => meeting.status === "held" && meeting.date && meeting.date >= from && meeting.date <= to).length;
  // "Days since" is as of the end of the range, so a past week reads as it was then.
  const asOf = to < today ? to : today;
  const lastHeld = guide.filter((meeting) => meeting.status === "held" && meeting.date && meeting.date <= asOf).map((meeting) => meeting.date!).sort().pop();
  const open = feedback.filter((item) => isOpenFeedback(item) && feedbackGivenOn(item, meetings, dayOf) <= asOf);
  const ages = open.map((item) => daysBetween(feedbackGivenOn(item, meetings, dayOf), asOf));
  return {
    guideMeetings: held,
    daysSinceGuide: lastHeld ? daysBetween(lastHeld, asOf) : null,
    feedbackOpen: open.length,
    feedbackOldestOpenDays: ages.length ? Math.max(...ages) : 0
  };
}

/** Blocks keep `meeting.actionItems` as plain strings; the meeting document keeps the task link too. */
export function actionItemTexts(items: Meeting["actionItems"]): string[] {
  return items.map((item) => item.text);
}

export function actionItemsFromTexts(texts: string[], previous: Meeting["actionItems"] = []): Meeting["actionItems"] {
  return texts.map((text) => ({ text, ...(previous.find((item) => item.text === text)?.taskId ? { taskId: previous.find((item) => item.text === text)!.taskId } : {}) }));
}

/** What the block's `meeting` field should hold for this meeting doc (the doc is the source; the block is its mirror). */
export function blockMirror(meeting: Pick<Meeting, "agenda" | "actionItems">, current: ScheduleSlot["meeting"] = {}): NonNullable<ScheduleSlot["meeting"]> {
  return { ...current, agenda: meeting.agenda, actionItems: actionItemTexts(meeting.actionItems) };
}

export interface BackfillInputs {
  guideName: string;
  sessions: Pick<PomodoroSession, "label" | "minutes" | "completedAt" | "dayKey" | "mode">[];
  sessionDay: (session: { dayKey?: string; completedAt: string }) => string;
  tasks: Pick<Task, "id" | "title" | "status" | "dismissedAt">[];
  /** Dates (yyyy-MM-dd) of meetings the guide cancelled, given by the person: they leave no session to read. */
  cancelledDates?: string[];
  now: string;
}

export interface PlannedMeeting extends Omit<Meeting, "createdAt" | "updatedAt"> {
  reason: string;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * §4.4 — meetings from sessions labelled "Meet with <guide>" (one per day, held), cancelled dates the
 * person names, and the open "Meeting with <guide> (time TBC)" task as a `requested` meeting linked to
 * it. Ids are deterministic, so running it twice writes the same documents and creates nothing new.
 * No feedback items: none were logged.
 */
export function planGuideBackfill(inputs: BackfillInputs): PlannedMeeting[] {
  const name = escapeRegExp(inputs.guideName.trim() || DEFAULT_GUIDE_NAME);
  const sessionLabel = new RegExp(`^meet(ing)?\\s+with\\s+${name}\\b`, "i");
  const taskLabel = new RegExp(`^meet(ing)?\\s+with\\s+${name}\\b`, "i");
  const planned: PlannedMeeting[] = [];
  const base = { with: "guide" as const, agenda: [], actionItems: [], createdBy: "user" as const };

  const heldByDay = new Map<string, number>();
  for (const session of inputs.sessions) {
    if (session.mode !== "work" || !sessionLabel.test((session.label ?? "").trim())) continue;
    const day = inputs.sessionDay(session);
    heldByDay.set(day, (heldByDay.get(day) ?? 0) + session.minutes);
  }
  for (const [day, minutes] of [...heldByDay].sort(([a], [b]) => a.localeCompare(b))) {
    planned.push({ ...base, id: `backfill-held-${day}`, backfillKey: `held:${day}`, title: `Meeting with ${inputs.guideName}`, date: day, slotId: null, status: "held", heldAt: `${day}T12:00:00.000Z`, reason: `a ${minutes}-minute session labelled "Meet with ${inputs.guideName}"` });
  }
  for (const day of [...new Set(inputs.cancelledDates ?? [])].sort()) {
    if (heldByDay.has(day)) continue;
    planned.push({ ...base, id: `backfill-cancelled-${day}`, backfillKey: `cancelled:${day}`, title: `Meeting with ${inputs.guideName}`, date: day, slotId: null, status: "cancelled", reason: "named as cancelled" });
  }
  const openTask = inputs.tasks.find((task) => task.status !== "done" && !task.dismissedAt && taskLabel.test(task.title.trim()));
  if (openTask) {
    planned.push({ ...base, id: `backfill-requested-${openTask.id}`, backfillKey: `requested:${openTask.id}`, title: openTask.title.trim(), date: null, slotId: null, status: "requested", taskId: openTask.id, reason: `the open task "${openTask.title.trim()}"` });
  }
  return planned;
}

/** A `meetings` document from a planned backfill entry or a plain create. Undefined fields never reach Firestore. */
export function meetingDoc(input: Omit<PlannedMeeting, "reason" | "id"> | Omit<Meeting, "id" | "createdAt" | "updatedAt">, now: string): Omit<Meeting, "id"> {
  const { reason: _reason, ...rest } = input as PlannedMeeting;
  return { ...rest, agenda: rest.agenda ?? [], actionItems: rest.actionItems ?? [], createdAt: now, updatedAt: now };
}
