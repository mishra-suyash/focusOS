/**
 * plan/19 §3 — what Claude sees of each record: the stored fields that mean something to a person,
 * plus the derived values computed the way the app computes them (never a second stored copy).
 */
import { effectiveCourseStatus } from "@/lib/courses";
import { cleanPaperTitle, derivePaperStatus, isBackFromShelf, isThinPass, nextReadingPass, passOutputShortfall, PASS_LABELS, readingCandidates } from "@/lib/papers";
import { computeSlotStatus, isFixedSlot, isLockedSlot, slotDuration, sortedSlots } from "@/lib/schedule";
import { isScoredSitting } from "@/lib/gamify";
import { pastBlockOutcome, sittingPlannedMinutes, slotAutoStatus, slotCoverageMinutes } from "@/lib/tracking";
import { compact } from "@/lib/mcp/context";
import { proposalLapsed, proposalState } from "@/lib/proposals";
import { taskState } from "@/lib/tasks";
import { todayKey } from "@/lib/dates";
import { resolveSlotTrack, type TrackContext } from "@/lib/track";
import type { BlockProposal, Course, Paper, PomodoroSession, ScheduleSlot, Task } from "@/types";

export type Timing = "past" | "now" | "upcoming";

/**
 * A block as the app shows it at this moment. `timing` is the clock's view (a past date is all past, a
 * future one all upcoming, today is read against the person's own wall-clock minute). `closed` is
 * `slotAutoStatus`'s 60% rule, the one definition of a finished sitting. `editable` is false for the
 * locked layer and for anything that has started. `status` is derived for blocks the clock has passed:
 * a work block is completed / partial / missed by its focus time (`pastBlockOutcome`), anything else
 * reads "past"; a hand-set Done or Skipped wins.
 */
export function blockView(slot: ScheduleSlot, ctx: { dateKey: string; scheduleDay: string; minute: number; sessionsOnDate: PomodoroSession[]; nextReading?: string; trackContext?: TrackContext }) {
  const timing: Timing =
    ctx.dateKey < ctx.scheduleDay ? "past" : ctx.dateKey > ctx.scheduleDay ? "upcoming" : (({ active: "now", completed: "past", upcoming: "upcoming", skipped: "past" }) as const)[computeSlotStatus({ ...slot, status: "upcoming" }, ctx.minute)];
  const covered = slotCoverageMinutes(slot, ctx.sessionsOnDate);
  const locked = isLockedSlot(slot);
  const fixed = isFixedSlot(slot);
  // The stored status is only what someone last set; the clock doesn't rewrite it. Read it the way the
  // wrap-up does: a work block whose time passed is completed, partial or missed by its focus time.
  // A rescheduled original (plan/20 §3) is read as such, whatever the clock says: its work is the copy's.
  const status = slot.rescheduledTo
    ? "rescheduled"
    : timing === "past"
      ? isScoredSitting(slot)
        ? pastBlockOutcome(slot, ctx.sessionsOnDate)
        : slot.status === "upcoming" || slot.status === "active"
          ? "past"
          : slot.status
      : timing === "now" && slot.status === "upcoming"
        ? "active"
        : slot.status;
  const planned = sittingPlannedMinutes(slot);
  return compact({
    slotId: slot.id,
    title: slot.title,
    type: slot.type,
    startTime: slot.startTime,
    endTime: slot.endTime,
    minutes: slotDuration(slot),
    status,
    timing,
    coveredMinutes: covered || undefined,
    closed: slot.type !== "class" && slotAutoStatus(slot, ctx.sessionsOnDate) === "completed" ? true : undefined,
    layer: locked ? "locked" : fixed ? "fixed" : undefined,
    editable: !locked && !fixed && timing === "upcoming" && covered === 0 && slot.status === "upcoming",
    taskIds: slot.assignedTaskIds,
    courseId: slot.courseId,
    bucket: slot.bucket,
    objective: slot.objectiveRef,
    sitting: slot.chunk ? `${slot.chunk.index} of ${slot.chunk.total}` : undefined,
    // Always shown on a sitting (plan/20, 1.1): it is what the day score and Workload measure the block against.
    plannedMinutes: isScoredSitting(slot) || planned !== slotDuration(slot) ? planned : undefined,
    rescheduledTo: slot.rescheduledTo,
    // An open reading sitting picks its paper at start; this is the pick it would make now (3.3).
    nextUp: slot.objectiveRef?.kind === "readingHabit" && timing !== "past" ? ctx.nextReading : undefined,
    note: slot.note || undefined,
    tentative: slot.tentative || undefined,
    noFocus: slot.noFocus || undefined,
    // plan/23 §1.1 — the stored track, else what the block is for implies (trackSource says which).
    ...resolvedTrackView(slot, ctx.trackContext),
    meeting: slot.meeting,
    // plan/21 F3/F8 — who placed it (absent = the person) and the person's own wrap-up answer.
    source: slot.source === "butler" ? "butler" : undefined,
    selfReport: slot.selfReport?.outcome,
    // plan/23 §10 (A1) — why a planned block didn't happen, in the person's own answer.
    missReason: slot.missReason ? compact({ reason: slot.missReason.reason, note: slot.missReason.note }) : undefined,
    workoutId: slot.workoutId
  });
}

/** `track` / `trackSource` for a block view: absent when the block is unclassified. */
function resolvedTrackView(slot: ScheduleSlot, context?: TrackContext) {
  const { track, trackSource } = resolveSlotTrack(slot, context);
  return track ? { track, trackSource: trackSource ?? undefined } : {};
}

/** plan/21 F1 — a proposed block as Claude sees it: the block it would become, why, and where it stands. */
export function proposalView(proposal: BlockProposal, clock: { scheduleDay: string; minute: number }) {
  const state = proposalState(proposal, clock);
  return compact({
    proposalId: proposal.id,
    date: proposal.dateKey,
    status: state,
    lapsed: proposalLapsed(proposal, clock) ? "Its start time passed without it being accepted." : undefined,
    title: proposal.slot.title,
    type: proposal.slot.type,
    startTime: proposal.slot.startTime,
    endTime: proposal.slot.endTime,
    objective: proposal.slot.objectiveRef,
    taskIds: proposal.slot.assignedTaskIds,
    reason: proposal.reason,
    source: proposal.source,
    declineReason: proposal.declineReason,
    decidedAt: proposal.decidedAt,
    createdAt: proposal.createdAt
  });
}

export function blocksView(slots: ScheduleSlot[], ctx: Parameters<typeof blockView>[1]) {
  return sortedSlots(slots).map((slot) => blockView(slot, ctx));
}

/** The paper pass an open reading sitting would start with now: the reading queue's first pick. */
export function nextReadingLabel(papers: Paper[], todayKey: string): string | undefined {
  const pick = readingCandidates(papers, todayKey, 1).plannable[0];
  return pick ? `${PASS_LABELS[pick.passNo]}: ${cleanPaperTitle(pick.paper)}` : undefined;
}

export function taskView(task: Task, opts: { full?: boolean; todayKey?: string } = {}) {
  const left = task.estimatedPomodoros !== undefined ? Math.max(0, task.estimatedPomodoros - (task.completedPomodoros ?? 0)) : undefined;
  // plan/21 F2 — dismissed and expired read as their own status; the stored one is kept underneath.
  const state = taskState(task, opts.todayKey ?? todayKey());
  return compact({
    id: task.id,
    title: task.title,
    status: state === "dismissed" || state === "expired" ? state : task.status,
    source: task.source === "butler" ? "butler" : undefined,
    expiresOn: task.expiresOn,
    doneWhen: task.doneWhen,
    outcome: task.outcome,
    dismissedAt: task.dismissedAt,
    dismissReason: task.dismissReason,
    priority: task.priority,
    category: task.category,
    area: task.area,
    artifact: task.artifact,
    dueDate: task.dueDate,
    courseId: task.courseId,
    bucket: task.bucket,
    kind: task.kind === "external" ? "external (hard deadline, outside Workload)" : undefined,
    estimatedSessions: task.estimatedPomodoros,
    sessionsDone: task.completedPomodoros,
    sessionsLeft: left,
    weeklyTargetDay: task.weeklyTargetDay,
    maxChunkMinutes: task.maxChunkMinutes,
    splittable: task.splittable,
    fixedTime: task.fixedTime,
    recurring: task.seriesId ? true : undefined,
    completedAt: task.completedAt,
    createdAt: task.createdAt,
    description: opts.full ? task.description : task.description?.slice(0, 200),
    ...(opts.full ? { reminderLeadDays: task.reminderLeadDays, seriesId: task.seriesId, updatedAt: task.updatedAt } : {})
  });
}

const PRIORITY_RANK: Record<Task["priority"], number> = { high: 0, medium: 1, low: 2 };

/** Due date first (undated last), then priority — the order "what's open" is listed in. */
export function taskOrder(a: Task, b: Task): number {
  const due = (a.dueDate ?? "9999") .localeCompare(b.dueDate ?? "9999");
  return due !== 0 ? due : PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
}

export function paperView(paper: Paper, todayKey: string) {
  const status = derivePaperStatus(paper);
  // A pass closed without its minimum output reads "done (thin)": its notes aren't there to build on.
  const pass = (n: 1 | 2 | 3) => {
    const state = paper[`pass${n}` as const];
    return isThinPass(n, state) ? `done (thin: ${passOutputShortfall(n, state?.output)})` : state?.status;
  };
  const next = nextReadingPass(paper);
  return compact({
    id: paper.id,
    // The paper's own title; a citation pasted as the title is kept apart (`splitCitation`).
    title: cleanPaperTitle(paper),
    citation: paper.citation ?? (cleanPaperTitle(paper) !== paper.title ? paper.title : undefined),
    authors: paper.authors?.slice(0, 4),
    year: paper.year,
    venue: paper.venue,
    status,
    backFromShelf: status === "shelved" && isBackFromShelf(paper, todayKey) ? true : undefined,
    shelvedUntil: typeof paper.shelvedUntil === "string" ? paper.shelvedUntil : undefined,
    progress: paper.progress,
    priority: paper.priority,
    tags: paper.tags,
    queued: paper.queuedAt ? true : undefined,
    inbox: paper.inbox,
    nextPass: next ? `${next} (${PASS_LABELS[next]})` : undefined,
    passes: compact({ skim: pass(1), read: pass(2), deepDive: pass(3) }),
    goal: paper.goal,
    goalId: paper.goalId,
    relatedCourseId: paper.relatedCourseId,
    groupIds: paper.groupIds,
    hasPdf: paper.fileId ? true : undefined,
    hasLayeredSummary: paper.layeredNotes ? true : undefined
  });
}

export function courseView(course: Course, todayKey: string) {
  return compact({
    id: course.id,
    name: course.name,
    code: course.code,
    status: effectiveCourseStatus(course, todayKey),
    termId: course.termId,
    instructor: course.instructor,
    startDate: course.startDate,
    endDate: course.endDate,
    weeklyTargets: compact({
      revisionMinutes: course.targetMinutesPerWeek,
      assignmentMinutes: course.weeklyTargets?.assignment,
      backlogMinutes: course.weeklyTargets?.backlog
    }),
    autoRevisionTasks: course.autoRevisionTasks,
    sessions: course.sessions?.map((session) => compact({ dayOfWeek: session.dayOfWeek, startTime: session.startTime, endTime: session.endTime, location: session.location }))
  });
}
