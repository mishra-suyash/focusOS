/**
 * plan/19 §5.2 Phase 4 — editing a day's blocks, the writes with the most invariants:
 * - a block is addressed by date + slotId (recurring class/routine slots reuse ids on every date);
 * - the locked and fixed layers (classes, routine, imported events, commitments, the planning anchor)
 *   are never moved or removed;
 * - a sitting stays inside the person's sitting bounds, or it could never reach the 60% that closes it;
 * - nothing that has started or finished is touched, and nothing is placed in the past;
 * - a day never saved before is built the way `/plan/week` builds one (`daySlotsWithFixed`): its classes,
 *   commitments, routine and planning anchor, so the first write can't produce a day missing its classes.
 *   No template is applied: in the app a template lands only through Start day or an explicit Apply;
 * - every save carries a fresh `updatedAt`, so an open `/plan/day` tab raises its conflict instead of
 *   autosaving over the change, and then the Google Calendar push the autosave would have triggered.
 */
import { requireScopes, type CallToolResult, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { FieldValue } from "firebase-admin/firestore";
import { saveDailySchedule, userCol } from "@/lib/admin-writes";
import { isFromDroppedCourse, effectiveCourseStatus } from "@/lib/courses";
import { isScoredSitting } from "@/lib/gamify";
import { resolveSlotTrack, TRACKS, type TrackContext } from "@/lib/track";
import { actorInput, butlerNever, butlerRefusal, diff, pushCalendar, runWrite, type ActivityChange, type CalendarMode } from "@/lib/mcp/activity";
import { compact, fail, moduleDisabledText, ok, type ToolContext } from "@/lib/mcp/context";
import { syncMeetingFromBlock } from "@/lib/mcp/guide-data";
import { dayAsOpened, trackContextFor } from "@/lib/mcp/day";
import { blockMoveRefusal } from "@/lib/early-start";
import { blockView, blocksView, proposalView } from "@/lib/mcp/views";
import { plannedWorkOf } from "@/lib/planned-work";
import { freeGaps, pendingProposals, proposalLapsed } from "@/lib/proposals";
import { taskState } from "@/lib/tasks";
import { createSlot, isFixedSlot, isLockedSlot, minutesFromTime, minutesToTime, slotDuration, sortedSlots, validateSlots } from "@/lib/schedule";
import { cleanPaperTitle, derivePaperStatus, nextReadingPass, PASS_LABELS, readingCandidates } from "@/lib/papers";
import { renumberSittings, sittingBounds, sittingTitle, splitIntoChunks } from "@/lib/timeline";
import { dayShapeConflict, dayShapeWindows, DEFAULT_MAX_SITTINGS_PER_DAY, DEFAULT_WORKING_WINDOW, energyOf, layOutBackwards, TIME_OF_DAY_WINDOWS, type LeadUpDay } from "@/lib/weekplan";
import { addDaysToKey } from "@/lib/dates";
import { getDay, parseISO } from "date-fns";
import { sittingPlannedMinutes, sittingRemainingMinutes, slotAutoStatus, slotCoverageMinutes } from "@/lib/tracking";
import type { BlockProposal, Checkpoint, Codebase, CodeModule, Course, DailySchedule, Day, FeedbackItem, Goal, Meeting, ItemSource, Paper, PomodoroSession, ScheduleSlot, SlotObjectiveRef, Task, Track } from "@/types";

const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "yyyy-MM-dd");
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:mm");
const idempotencyKey = z.string().max(200).optional().describe("Optional. Repeating a call with the same key returns the first result instead of writing twice.");
/** Block types Claude may place. Classes come from courses and external blocks from Google Calendar. */
export const placeable = z.enum(["deep_work", "reading", "admin", "meal", "free", "break", "commute", "sleep", "gym", "custom", "meeting"]);
const needsWrite = requireScopes("read", "write");

export interface DayContext {
  schedule: DailySchedule | null;
  slots: ScheduleSlot[];
  sessionsOnDate: PomodoroSession[];
  isClockDay: boolean;
  minute: number;
  scheduleDay: string;
  /** What a block's default track needs (plan/23 §1.1): resolved once when the day is opened. */
  trackContext?: TrackContext;
}

/** Past dates, closed days, and (today) the part of the day already gone are read-only. */
export async function openDay(ctx: ToolContext, date: string): Promise<DayContext | string> {
  const frame = await ctx.frame();
  if (date < frame.scheduleDay) return "That date has passed; past days are read-only through this connection.";
  const [schedule, day, sessions] = await Promise.all([ctx.get<DailySchedule>("dailySchedules", date), ctx.get<Day>("days", date), ctx.list<PomodoroSession>("pomodoroSessions")]);
  if (day?.closedAt || day?.session?.endedAt) return `${date} is already closed (ended or wrapped up), so its plan is read-only.`;
  const slots = await dayAsOpened(ctx, date, schedule?.slots ?? []);
  return { schedule, slots, sessionsOnDate: sessions.filter((s) => frame.slotDay(s) === date), isClockDay: date === frame.scheduleDay, minute: frame.minute, scheduleDay: frame.scheduleDay, trackContext: await trackContextFor(ctx) };
}

/** A block Claude may move or remove: placed by the person or the planner, not started, not finished. */
export function editableRefusal(slot: ScheduleSlot, day: DayContext): string | null {
  // The rule is shared with the app (`blockMoveRefusal`, lib/early-start.ts); the wording is Claude's.
  switch (blockMoveRefusal(slot, day)) {
    case "locked":
      return `"${slot.title}" is part of the locked layer (a class, routine block or calendar event) and can't be moved or removed.`;
    case "fixed":
      return `"${slot.title}" is a fixed commitment and can't be moved or removed here.`;
    case "finished":
      return `"${slot.title}" is marked ${slot.status}; finished blocks are part of the day's record.`;
    case "started":
      return `"${slot.title}" has already started; its coverage history depends on where it is. To do its work later use reschedule_block; to let it go use skip_block.`;
    case "worked":
      return `"${slot.title}" already has focus time logged against it. To do the rest later use reschedule_block.`;
    default:
      return null;
  }
}

/** A sitting outside the bounds could never close: the timer is clamped to the cap, and closing needs 60% coverage. */
async function boundsRefusal(ctx: ToolContext, slot: Pick<ScheduleSlot, "type" | "noFocus" | "startTime" | "endTime" | "title">): Promise<string | null> {
  if (!isScoredSitting(slot)) return null;
  const { maxChunkMinutes, minChunkMinutes } = sittingBounds(await ctx.settings());
  const minutes = minutesFromTime(slot.endTime) - minutesFromTime(slot.startTime);
  if (minutes > maxChunkMinutes) return `A sitting can be at most ${maxChunkMinutes} minutes (this one is ${minutes}). Split the work into several blocks of ${minChunkMinutes}–${maxChunkMinutes} minutes.`;
  if (minutes < minChunkMinutes) return `A sitting must be at least ${minChunkMinutes} minutes (this one is ${minutes}).`;
  return null;
}

export const calendarMode = z
  .enum(["push", "skip", "dryRun"])
  .optional()
  .describe(
    'Default "push": save, then push to Google Calendar (the push reconciles the whole 14-day window; the result names anything created or removed on other dates). "skip": save without pushing. "dryRun": save nothing and return what would change on the day and in the calendar.'
  );

/** One day's edit, worked out but not yet saved: what the day would hold, what to tell Claude, and what to record. */
export interface DayEdit {
  date: string;
  day: DayContext;
  slots: ScheduleSlot[];
  result: Record<string, unknown>;
  changes: ActivityChange[];
  /** Runs once the day is saved (not on a dry run): a write that also lives outside the day (accepting a proposal). */
  afterSave?: () => Promise<void>;
}

/**
 * Every schedule write goes through here, so the rules are applied once: the day is validated as a
 * whole (`validateSlots`: no overlaps, no fixed clashes), saved once with a fresh `updatedAt` (an open
 * `/plan/day` tab raises its conflict), then pushed once. A dry run stops before the save and the
 * activity record, and previews the push against the edited day instead.
 */
/**
 * Sittings are numbered by position ("1 of 3" is the first), as the app does (`renumberSittings`).
 * After a move, swap or removal, a split that sat wholly on this day before the edit is renumbered;
 * one that spans other days is left alone, since its other sittings aren't read here.
 */
function renumberDay(date: string, before: ScheduleSlot[], after: ScheduleSlot[]): ScheduleSlot[] {
  return renumberDays([{ date, before, after }])[0];
}

/**
 * The same, over several days edited together (a sitting moved to another day): a split counts as
 * wholly here when all its sittings were on the edited days, and is numbered across them by date and
 * time, so moving "1 of 2" to tomorrow makes it "2 of 2" rather than two unnumbered halves.
 */
function renumberDays(parts: { date: string; before: ScheduleSlot[]; after: ScheduleSlot[] }[]): ScheduleSlot[][] {
  const counts = new Map<string, number>();
  for (const part of parts) for (const slot of part.before) if (slot.chunk) counts.set(slot.chunk.groupId, (counts.get(slot.chunk.groupId) ?? 0) + 1);
  const seenBefore = (groupId: string | undefined) => parts.some((part) => part.before.some((b) => b.chunk?.groupId === groupId));
  const wholeHere = (slot: ScheduleSlot) => Boolean(slot.chunk && (counts.get(slot.chunk.groupId) ?? 0) >= slot.chunk.total);
  const entries = parts.flatMap((part, index) =>
    part.after.map((slot) => ({ ...slot, dateKey: part.date, _part: index, chunk: wholeHere(slot) || !seenBefore(slot.chunk?.groupId) ? slot.chunk : undefined, _keep: slot.chunk }))
  );
  const numbered = renumberSittings(entries).map(({ dateKey: _d, _keep, ...slot }) => (slot.chunk || !_keep ? slot : { ...slot, chunk: _keep }));
  return parts.map((_, index) => numbered.filter((slot) => slot._part === index).map(({ _part, ...slot }) => slot as ScheduleSlot));
}

/**
 * The day shape is a preference, not a rule the save enforces (the person may put deep work in the
 * evening on purpose), so a block that breaks it is saved and named: deep work in a light window or
 * outside the windows. Only blocks this edit placed or moved are checked.
 */
async function shapeWarnings(ctx: ToolContext, edit: DayEdit) {
  const settings = await ctx.settings();
  // A day past the sustainable number of sittings is saved, and said so (3.5).
  const cap = settings.maxSittingsPerDay ?? DEFAULT_MAX_SITTINGS_PER_DAY;
  const sittings = edit.slots.filter(isScoredSitting).length;
  const capWarning = sittings > cap && sittings > edit.day.slots.filter(isScoredSitting).length ? { sittingCapWarning: `${edit.date} now has ${sittings} sittings, over the sustainable ${cap} a day.` } : {};
  const windows = dayShapeWindows(settings.dayShape);
  if (!windows) return capWarning;
  const before = new Map(edit.day.slots.map((slot) => [slot.id, `${slot.startTime}-${slot.endTime}`]));
  const warnings = edit.slots
    .filter((slot) => before.get(slot.id) !== `${slot.startTime}-${slot.endTime}`)
    .map((slot) => {
      const conflict = dayShapeConflict(windows, slot);
      return conflict ? `${slotSummary(slot)}: ${conflict}` : null;
    })
    .filter((line): line is string => line !== null);
  return { ...capWarning, ...(warnings.length > 0 ? { dayShapeWarnings: warnings } : {}) };
}

export async function scheduleWrite(ctx: ToolContext, tool: string, key: string | undefined, mode: CalendarMode | undefined, build: () => Promise<DayEdit | CallToolResult>, actor?: ItemSource): Promise<CallToolResult> {
  if (mode === "dryRun") {
    const edit = await build();
    if ("content" in edit) return edit;
    const numbered = renumberDay(edit.date, edit.day.slots, edit.slots);
    const renamed = numbered.filter((slot, i) => slot.title !== edit.slots[i].title).map((slot) => `${edit.slots.find((s) => s.id === slot.id)!.title} → ${slot.title}`);
    if (renamed.length > 0) edit.result = { ...edit.result, sittingsRenumbered: renamed };
    edit.slots = numbered;
    const errors = validateSlots(edit.slots);
    if (errors.length > 0) return fail(`Would be refused: ${errors.join(" ")}`);
    edit.result = { ...edit.result, ...(await shapeWarnings(ctx, edit)) };
    const calendar = await pushCalendar(ctx.uid, { mode, date: edit.date, override: { dateKey: edit.date, slots: sortedSlots(edit.slots) } });
    return ok(compact({ dryRun: "Nothing was saved. Call again without dryRun to make this change.", ...edit.result, calendar }));
  }
  return runWrite(ctx, tool, key, async () => {
    const edit = await build();
    if ("content" in edit) return edit;
    const numbered = renumberDay(edit.date, edit.day.slots, edit.slots);
    const renamed = numbered.filter((slot, i) => slot.title !== edit.slots[i].title).map((slot) => `${edit.slots.find((s) => s.id === slot.id)!.title} → ${slot.title}`);
    if (renamed.length > 0) edit.result = { ...edit.result, sittingsRenumbered: renamed };
    edit.slots = numbered;
    const errors = validateSlots(edit.slots);
    if (errors.length > 0) return fail(`Not saved: ${errors.join(" ")}`);
    edit.result = { ...edit.result, ...(await shapeWarnings(ctx, edit)) };
    const { updatedAt } = await saveDailySchedule(ctx.uid, { dateKey: edit.date, templateId: edit.day.schedule?.templateId, slots: sortedSlots(edit.slots) });
    ctx.meter.writes += 1;
    if (edit.afterSave) await edit.afterSave();
    const calendar = await pushCalendar(ctx.uid, { mode, date: edit.date });
    return { result: compact({ ...edit.result, savedAt: updatedAt, calendar }), changes: edit.changes };
  }, actor);
}

/** A never-planned date is built before the first edit: say so, and name what the build put there. */
export function builtDayNote(day: DayContext) {
  if (day.schedule) return undefined;
  return {
    note: "This date had no saved plan, so saving this edit also saved the day as the app shows it: its classes, commitments and routine blocks. Those are part of the day either way; FocusOS-made blocks among them are pushed to the calendar unless calendar is \"skip\".",
    blocks: day.slots.map((slot) => `${slot.startTime}–${slot.endTime} ${slot.title}`)
  };
}

export function viewFor(date: string, day: DayContext) {
  return { dateKey: date, scheduleDay: day.scheduleDay, minute: day.minute, sessionsOnDate: day.sessionsOnDate, trackContext: day.trackContext };
}

export const objectiveInput = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("paper"), paperId: z.string(), passNo: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe("1 Skim, 2 Read, 3 Deep dive. Default: the paper's next pass.") }),
    z.object({ kind: z.literal("readingHabit") }).describe("An open reading sitting: the paper is picked when it starts."),
    z.object({ kind: z.literal("nextReading") }).describe("The next paper pass in the reading queue's order (in progress, then queued, then priority), resolved now so the block is titled e.g. \"Read: LithOS\". Change the pick later with update_block."),
    z.object({ kind: z.literal("revisionQueue") }).describe("Work the spaced-revision queue."),
    z.object({ kind: z.literal("checkpoint"), courseId: z.string(), checkpointId: z.string() }).describe("Prep for an assessment."),
    z.object({ kind: z.literal("goal"), goalId: z.string(), milestoneId: z.string().optional() }),
    z.object({ kind: z.literal("meeting"), meetingId: z.string() }).describe("Prep for a guide meeting (type admin, the default) or the meeting itself (type meeting). Needs the guideMeetings module on, else module_disabled."),
    z.object({ kind: z.literal("feedback"), feedbackId: z.string() }).describe("Work that addresses a guide feedback item. Needs the guideMeetings module on, else module_disabled."),
    z.object({ kind: z.literal("codebase"), codebaseId: z.string(), moduleId: z.string().optional() }).describe("A code-reading sitting on a codebase (and optionally one of its modules). Its focus minutes land on that module."),
    z.object({ kind: z.literal("workout"), routineRef: z.string().regex(/^opengym:.+/, "opengym:<routineId>"), routineName: z.string().max(200).optional() }).describe("A gym block for an OpenGym routine; the workout OpenGym records that day completes it."),
    z.object({ kind: z.literal("lifeTask"), taskId: z.string() }).describe("A degree or admin task sitting.")
  ])
  .describe("What the block is for. A paper objective makes focus time in the block count toward that paper's Reading time and pass, exactly like a sitting the weekly planner placed.");
type ObjectiveInput = z.infer<typeof objectiveInput>;

export const trackInput = z.enum(TRACKS as [Track, ...Track[]]).describe(
  "What kind of work this is: impl, code, lit, course, ta, admin, meeting, degree, fitness, personal or tooling. Sessions started in the block inherit it. impl + code + lit + course + ta + admin is \"PhD focus\"; degree, fitness, personal and tooling work is reported apart and stays out of Workload. Omit it to let FocusLab derive one from what the block is for (a paper pass is lit, a gym block fitness, a meeting meeting)."
);

const blockFields = {
  title: z.string().min(1).max(200),
  type: placeable,
  startTime: clock,
  endTime: clock,
  taskIds: z.array(z.string()).max(10).optional().describe("Tasks this block is for."),
  courseId: z.string().optional(),
  bucket: z.enum(["goal", "assignment", "backlog", "revision"]).optional(),
  objective: objectiveInput.optional(),
  note: z.string().max(500).optional(),
  track: trackInput.optional(),
  noFocus: z
    .boolean()
    .optional()
    .describe(
      "true for a block that needs no focus: an errand or appointment (a haircut, a dentist, a pickup) rather than cognitive work that produces output. FocusLab then starts no focus timer from it, and it stays out of Workload, catch-up hours, the day score, the wrap-up and the on-track streak; the sitting length bounds don't apply. Default (absent/false): the block is work that needs focus. Set it when proposing or adding anything that isn't deep work, reading, writing or admin you'd sit down to do."
    )
};

interface ResolvedObjective {
  objectiveRef: SlotObjectiveRef;
  /** The type the app gives a block for this objective. */
  type?: ScheduleSlot["type"];
  defaultTitle: string;
  courseId?: string;
  /** Tasks the objective implies (a lifeTask sitting is for that task). */
  taskIds?: string[];
  meetingTitle?: string;
}

/**
 * An objective is checked against the record it points at, the way the planner only proposes live
 * work: a paper that is still to read and a pass not already done, an assessment not yet handed in, an
 * active goal and an open milestone.
 */
async function resolveObjective(ctx: ToolContext, objective: ObjectiveInput): Promise<ResolvedObjective | string> {
  if (objective.kind === "readingHabit") return { objectiveRef: { kind: "readingHabit" }, type: "reading", defaultTitle: "Reading" };
  if (objective.kind === "nextReading") {
    const papers = await ctx.list<Paper>("papers");
    const { plannable, needsGoal } = readingCandidates(papers, (await ctx.frame()).today, 1);
    const pick = plannable[0];
    if (!pick) {
      const inbox = papers.filter((paper) => derivePaperStatus(paper) === "inbox").length;
      return `No paper is ready to plan: ${needsGoal.length ? `${needsGoal.length} need a reading goal before their Skim (update_paper goal)` : ""}${needsGoal.length && inbox ? "; " : ""}${inbox ? `${inbox} are still in the inbox (update_paper_status queue)` : ""}${!needsGoal.length && !inbox ? "nothing is queued or in progress" : ""}. Use objective readingHabit for an open sitting instead.`;
    }
    return { objectiveRef: { kind: "paper", id: pick.paper.id, passNo: pick.passNo }, type: "reading", defaultTitle: `${PASS_LABELS[pick.passNo]}: ${cleanPaperTitle(pick.paper)}` };
  }
  if (objective.kind === "revisionQueue") return { objectiveRef: { kind: "revisionQueue" }, type: "deep_work", defaultTitle: "Review revisions" };
  if (objective.kind === "paper") {
    const paper = await ctx.get<Paper>("papers", objective.paperId);
    if (!paper) return `No paper with id ${objective.paperId}.`;
    const status = derivePaperStatus(paper);
    if (status === "dropped" || status === "read") return `"${paper.title}" is ${status}; there's no pass left to plan.`;
    const passNo = objective.passNo ?? nextReadingPass(paper) ?? undefined;
    if (!passNo) return `"${paper.title}" has no next pass to read (it is ${status}).`;
    const pass = paper[`pass${passNo}` as const];
    if (pass?.status === "done" || pass?.status === "skipped") return `"${paper.title}"'s ${PASS_LABELS[passNo]} is already ${pass.status}.`;
    if (passNo > 1 && paper[`pass${(passNo - 1) as 1 | 2}` as const]?.status !== "done") return `"${paper.title}"'s ${PASS_LABELS[(passNo - 1) as 1 | 2]} isn't done yet, so its ${PASS_LABELS[passNo]} can't be planned.`;
    return { objectiveRef: { kind: "paper", id: paper.id, passNo }, type: "reading", defaultTitle: `${PASS_LABELS[passNo]}: ${cleanPaperTitle(paper)}` };
  }
  if (objective.kind === "checkpoint") {
    const checkpoint = (await ctx.sub<Checkpoint>("courses", objective.courseId, "checkpoints")).find((item) => item.id === objective.checkpointId);
    if (!checkpoint) return `No assessment ${objective.checkpointId} in course ${objective.courseId}.`;
    if (["done", "submitted", "missed"].includes(checkpoint.status)) return `"${checkpoint.title}" is ${checkpoint.status}; there's nothing left to prep.`;
    return { objectiveRef: { kind: "checkpoint", id: checkpoint.id }, type: "deep_work", defaultTitle: `Prep: ${checkpoint.title}`, courseId: objective.courseId };
  }
  if (objective.kind === "meeting" || objective.kind === "feedback") {
    if (!(await ctx.modules()).has("guideMeetings")) return moduleDisabledText("guideMeetings");
    if (objective.kind === "meeting") {
      const meeting = await ctx.get<Meeting>("meetings", objective.meetingId);
      if (!meeting) return `No meeting with id ${objective.meetingId}.`;
      if (meeting.status === "held" || meeting.status === "cancelled") return `"${meeting.title}" is ${meeting.status}; there's nothing left to prepare for.`;
      return { objectiveRef: { kind: "meeting", id: meeting.id }, type: "admin", defaultTitle: `Prep: ${meeting.title}`, meetingTitle: meeting.title };
    }
    const item = await ctx.get<FeedbackItem>("feedbackItems", objective.feedbackId);
    if (!item) return `No feedback item with id ${objective.feedbackId}.`;
    if (!item.confirmed) return "That feedback item is an unconfirmed Butler capture; the person confirms it before work is planned against it.";
    if (item.status === "addressed" || item.status === "dropped") return `That feedback item is ${item.status}.`;
    const text = item.text.length > 70 ? `${item.text.slice(0, 67)}…` : item.text;
    return { objectiveRef: { kind: "feedback", id: item.id }, type: "deep_work", defaultTitle: `Feedback: ${text}` };
  }
  if (objective.kind === "codebase") {
    const codebase = await ctx.get<Codebase>("codebases", objective.codebaseId);
    if (!codebase) return `No codebase with id ${objective.codebaseId}.`;
    if (codebase.status === "done") return `"${codebase.name}" is marked done.`;
    if (codebase.status === "proposed") return `"${codebase.name}" is only proposed; the person accepts it before work is planned against it.`;
    const mod = objective.moduleId ? (await ctx.sub<CodeModule>("codebases", codebase.id, "modules")).find((item) => item.id === objective.moduleId) : undefined;
    if (objective.moduleId && !mod) return `"${codebase.name}" has no module ${objective.moduleId}.`;
    if (mod?.status === "proposed") return `Module "${mod.path}" is only proposed; the person accepts it first.`;
    return { objectiveRef: { kind: "codebase", id: codebase.id, ...(mod ? { moduleId: mod.id } : {}) }, type: "deep_work", defaultTitle: `Code: ${codebase.name}${mod ? ` · ${mod.path}` : ""}` };
  }
  if (objective.kind === "workout") {
    const name = objective.routineName?.trim();
    return { objectiveRef: { kind: "workout", routineRef: objective.routineRef, ...(name ? { routineName: name } : {}) }, type: "gym", defaultTitle: name ? `Gym: ${name}` : "Gym" };
  }
  if (objective.kind === "lifeTask") {
    const task = await ctx.get<Task>("tasks", objective.taskId);
    if (!task) return `No task with id ${objective.taskId}.`;
    if (task.status === "done" || task.dismissedAt) return `"${task.title}" is already ${task.status === "done" ? "done" : "dismissed"}.`;
    return { objectiveRef: { kind: "lifeTask", id: task.id }, type: "admin", defaultTitle: task.title, taskIds: [task.id] };
  }
  const goal = await ctx.get<Goal>("goals", objective.goalId);
  if (!goal) return `No goal with id ${objective.goalId}.`;
  if (goal.status !== "active") return `"${goal.title}" is ${goal.status}; blocks can only be planned for an active goal.`;
  const milestone = objective.milestoneId ? goal.milestones.find((item) => item.id === objective.milestoneId) : undefined;
  if (objective.milestoneId && !milestone) return `"${goal.title}" has no milestone ${objective.milestoneId}.`;
  if (milestone?.done) return `"${milestone.title}" is already done.`;
  return { objectiveRef: { kind: "goal", id: goal.id, ...(milestone ? { milestoneId: milestone.id } : {}) }, type: "deep_work", defaultTitle: milestone ? `${goal.title}: ${milestone.title}` : goal.title };
}

/** Course, bucket and task references on a block, checked the way add_block always has. */
async function workRefusal(ctx: ToolContext, refs: { courseId?: string; bucket?: string; taskIds?: string[] }): Promise<string | null> {
  if (refs.bucket && !refs.courseId) return "A bucket only means something on course work: pass courseId too.";
  const courses = await ctx.list<Course>("courses");
  if (refs.courseId) {
    const course = courses.find((c) => c.id === refs.courseId);
    if (!course) return `No course with id ${refs.courseId}.`;
    const status = effectiveCourseStatus(course, (await ctx.frame()).today);
    if (status !== "active") return `"${course.name}" is ${status}; blocks can only be planned for an active course.`;
  }
  if (refs.taskIds?.length) {
    const tasks = await ctx.list<Task>("tasks");
    for (const id of refs.taskIds) {
      const task = tasks.find((t) => t.id === id);
      if (!task) return `No task with id ${id}.`;
      const state = taskState(task, (await ctx.frame()).today);
      if (state !== "open") return `"${task.title}" is ${state === "done" ? "already done" : state}.`;
      if (isFromDroppedCourse(task, courses)) return `"${task.title}" belongs to a dropped course.`;
    }
  }
  return null;
}

type BlockInput = { title?: string; type?: ScheduleSlot["type"]; startTime: string; endTime: string; taskIds?: string[]; courseId?: string; bucket?: ScheduleSlot["bucket"]; objective?: ObjectiveInput; note?: string; noFocus?: boolean; track?: Track | null };

/**
 * One new block from Claude's input, checked: it ends after it starts, isn't in the past, fits the
 * sitting bounds, and its references are live. `plannedMinutes` is its length: that is what the day
 * score and the resume timer measure it against.
 */
export async function buildBlock(ctx: ToolContext, day: DayContext, input: BlockInput, base?: ScheduleSlot): Promise<ScheduleSlot | string> {
  if (minutesFromTime(input.endTime) <= minutesFromTime(input.startTime)) return `"${input.title ?? base?.title ?? "block"}" must end after it starts (blocks can't cross midnight).`;
  if (day.isClockDay && minutesFromTime(input.startTime) < day.minute) return `It's already past ${input.startTime} today; place "${input.title ?? base?.title ?? "the block"}" later.`;
  const resolved = input.objective ? await resolveObjective(ctx, input.objective) : null;
  if (typeof resolved === "string") return resolved;
  const type = input.type ?? base?.type ?? resolved?.type;
  if (!type) return "Give the block a type.";
  if (resolved?.type === "reading" && type !== "reading") return `A ${input.objective!.kind === "paper" ? "paper" : "reading"} sitting is a reading block (type "reading").`;
  const title = (input.title ?? base?.title ?? (resolved?.meetingTitle && type === "meeting" ? resolved.meetingTitle : resolved?.defaultTitle))?.trim();
  if (!title) return "Give the block a title (or an objective to name it from).";
  const courseId = input.courseId ?? resolved?.courseId ?? base?.courseId;
  const refused = await workRefusal(ctx, { courseId: input.courseId ?? resolved?.courseId, bucket: input.bucket, taskIds: input.taskIds });
  if (refused) return refused;
  const noFocus = input.noFocus ?? Boolean(base?.noFocus);
  const tooLong = await boundsRefusal(ctx, { type, ...(noFocus ? { noFocus: true as const } : {}), startTime: input.startTime, endTime: input.endTime, title });
  if (tooLong) return tooLong;
  const slot = createSlot({
    ...(base ?? {}),
    id: base?.id,
    title,
    type,
    startTime: input.startTime,
    endTime: input.endTime,
    assignedTaskIds: input.taskIds ?? resolved?.taskIds ?? base?.assignedTaskIds ?? [],
    courseId,
    bucket: input.bucket ?? base?.bucket,
    note: input.note ?? base?.note ?? "",
    objectiveRef: resolved?.objectiveRef ?? base?.objectiveRef,
    chunk: base?.chunk
  });
  // Stored as true or absent (Firestore rejects undefined; `false` would be a second way to say "default").
  if (noFocus) slot.noFocus = true;
  else delete slot.noFocus;
  // plan/23 §1.1 — null clears it (back to the derived default); a value is the caller's choice.
  if (input.track === null) {
    delete slot.track;
    delete slot.trackSource;
  } else if (input.track) {
    slot.track = input.track;
    slot.trackSource = "user";
  }
  // plannedMinutes feeds the day score and the resume timer: a block is planned at its own length.
  slot.plannedMinutes = slotDuration(slot);
  // A placed objective sitting is kept at its time when a replan in the app releases it ("Keep my moves").
  if (slot.objectiveRef) slot.placedByUser = true;
  return slot;
}

export function slotSummary(slot: ScheduleSlot) {
  return `${slot.startTime}–${slot.endTime} ${slot.title}`;
}

/**
 * A write that touches more than one day (reschedule_block across dates): each day is renumbered,
 * validated and warned about exactly as `scheduleWrite` does for one, nothing is saved unless every day
 * passes, and the calendar is pushed once at the end.
 */
async function multiDayWrite(ctx: ToolContext, tool: string, key: string | undefined, mode: CalendarMode | undefined, build: () => Promise<{ edits: DayEdit[]; result: Record<string, unknown> } | CallToolResult>, actor?: ItemSource): Promise<CallToolResult> {
  const prepare = async () => {
    const plan = await build();
    if ("content" in plan) return plan;
    const numberedDays = renumberDays(plan.edits.map((edit) => ({ date: edit.date, before: edit.day.slots, after: edit.slots })));
    for (const [index, edit] of plan.edits.entries()) {
      const numbered = numberedDays[index];
      const renamed = numbered.filter((slot, i) => slot.title !== edit.slots[i].title).map((slot) => `${edit.slots.find((s) => s.id === slot.id)!.title} → ${slot.title}`);
      if (renamed.length > 0) plan.result.sittingsRenumbered = [...((plan.result.sittingsRenumbered as string[] | undefined) ?? []), ...renamed];
      edit.slots = numbered;
      const errors = validateSlots(edit.slots);
      if (errors.length > 0) return fail(`${mode === "dryRun" ? "Would be refused" : "Not saved"} (${edit.date}): ${errors.join(" ")}`);
      Object.assign(plan.result, await shapeWarnings(ctx, edit));
    }
    return plan;
  };
  if (mode === "dryRun") {
    const plan = await prepare();
    if ("content" in plan) return plan;
    const last = plan.edits[plan.edits.length - 1];
    const calendar = await pushCalendar(ctx.uid, { mode, date: last.date, override: { dateKey: last.date, slots: sortedSlots(last.slots) } });
    return ok(compact({ dryRun: "Nothing was saved. Call again without dryRun to make this change.", ...plan.result, calendar }));
  }
  return runWrite(ctx, tool, key, async () => {
    const plan = await prepare();
    if ("content" in plan) return plan;
    for (const edit of plan.edits) {
      await saveDailySchedule(ctx.uid, { dateKey: edit.date, templateId: edit.day.schedule?.templateId, slots: sortedSlots(edit.slots) });
      ctx.meter.writes += 1;
    }
    const calendar = await pushCalendar(ctx.uid, { mode, date: plan.edits.length === 1 ? plan.edits[0].date : undefined });
    return { result: compact({ ...plan.result, calendar }), changes: plan.edits.flatMap((edit) => edit.changes) };
  }, actor);
}

/** A refusal for what Butler may never do (plan/21 F3), or null for anyone else. */
function refuseButler(actor: ItemSource | undefined, action: string): CallToolResult | null {
  const never = butlerNever(actor, action);
  return never ? fail(never) : null;
}

/** Why a block that has started or passed can't be skipped or rescheduled, or null when it can. */
function pastBlockRefusal(slot: ScheduleSlot, day: DayContext): string | null {
  if (isLockedSlot(slot) || slot.id.startsWith("routine-")) return `"${slot.title}" is part of the locked layer (a class, routine block or calendar event).`;
  if (isFixedSlot(slot) || slot.id === "weekly-planning") return `"${slot.title}" is a fixed commitment.`;
  if (slot.rescheduledTo) return `"${slot.title}" was already rescheduled to ${slot.rescheduledTo.dateKey}.`;
  if (slot.status === "completed" || slotAutoStatus(slot, day.sessionsOnDate) === "completed") return `"${slot.title}" is closed (done); there's nothing left to move.`;
  return null;
}

/** One date's proposals (plan/21 F1), every status. */
async function proposalsOn(ctx: ToolContext, date: string): Promise<BlockProposal[]> {
  const snapshot = await userCol(ctx.uid, "blockProposals").where("dateKey", "==", date).get();
  ctx.meter.reads += Math.max(1, snapshot.size);
  return snapshot.docs.map((doc) => ({ ...(doc.data() as BlockProposal), id: doc.id }));
}

/** Firestore rejects undefined; a block built through `createSlot` carries plenty of them. */
function stripUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export interface MeetingBlockInput {
  date: string;
  title: string;
  attendees?: string[];
  startTime?: string;
  endTime?: string;
  window?: "morning" | "afternoon" | "evening";
  durationMinutes?: number;
  tentative?: boolean;
  agenda?: string[];
  note?: string;
  /** plan/23 §4 — the `meetings` document this block is the meeting itself for; the block gets `{kind: "meeting"}` so the two link both ways. */
  meetingId?: string;
}

/** One meeting block on a date, as `add_meeting` places it. Shared with `create_meeting`, which also writes the meeting document. */
export async function meetingBlockEdit(ctx: ToolContext, { date, title, attendees, startTime, endTime, window, durationMinutes, tentative, agenda, note, meetingId }: MeetingBlockInput): Promise<DayEdit | CallToolResult> {
  const day = await openDay(ctx, date);
  if (typeof day === "string") return fail(day);
  if (Boolean(startTime) !== Boolean(endTime)) return fail("Give both startTime and endTime, or a window instead.");
  if (!startTime && !window) return fail("Give a time (startTime and endTime) or a window (morning, afternoon, evening).");
  // A window is held inside the person's working hours, so "morning" doesn't start at midnight.
  const working = (await ctx.settings()).workingWindow ?? DEFAULT_WORKING_WINDOW;
  const part = window ? TIME_OF_DAY_WINDOWS[window] : null;
  const clipped = part ? { start: Math.max(part.start, minutesFromTime(working.startTime)), end: Math.min(part.end, minutesFromTime(working.endTime)) } : null;
  const range = startTime ? { start: minutesFromTime(startTime), end: minutesFromTime(endTime!) } : clipped && clipped.end > clipped.start ? clipped : part!;
  if (range.end <= range.start) return fail("A meeting must end after it starts.");
  if (day.isClockDay && range.end <= day.minute) return fail("That time has already passed today.");
  const soft = tentative ?? !startTime;
  const expected = durationMinutes ? `about ${durationMinutes} min` : "";
  const slot = createSlot({
    title: title.trim(),
    type: "meeting",
    startTime: minutesToTime(Math.max(range.start, day.isClockDay ? Math.ceil(day.minute / 15) * 15 : range.start)),
    endTime: minutesToTime(range.end),
    note: [note, soft && !startTime ? `Time TBC (${window}${expected ? `, ${expected}` : ""})` : expected].filter(Boolean).join(" · "),
    tentative: soft || undefined,
    meeting: compact({ attendees, window, agenda }) as ScheduleSlot["meeting"],
    ...(meetingId ? { objectiveRef: { kind: "meeting" as const, id: meetingId } } : {})
  });
  return {
    date,
    day,
    slots: [...day.slots, slot],
    result: compact({ added: blockView(slot, viewFor(date, day)), tentative: soft ? "Held softly: other blocks can go here, and planning still uses the time." : undefined, builtDay: builtDayNote(day) }),
    changes: [{ targetType: "block", targetId: `${date}/${slot.id}`, title: slot.title, before: null, after: { date, startTime: slot.startTime, endTime: slot.endTime, type: slot.type, tentative: slot.tentative ?? false } }]
  };
}

export function registerScheduleTools(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    "skip_block",
    {
      title: "Mark a missed block skipped",
      description:
        "For a block that has started or passed (today) without being finished: marks it Skipped, as the app's wrap-up \"Skipped\" button does, so the wrap-up stops asking about it. A skipped block leaves Workload's planned minutes (the day's standing targets still apply) but still counts against the day score: the plan was missed. To do its work at another time instead, use reschedule_block. A block that hasn't started is removed with remove_block.",
      inputSchema: z.object({ date: dateKey, slotId: z.string(), calendar: calendarMode, as: actorInput, idempotencyKey }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, slotId, calendar, as: actor, idempotencyKey: key }) =>
      scheduleWrite(ctx, "skip_block", key, calendar, async () => {
        const day = await openDay(ctx, date);
        if (typeof day === "string") return fail(day);
        const slot = day.schedule?.slots.find((s) => s.id === slotId);
        if (!slot) return fail(day.slots.some((s) => s.id === slotId) ? "That block is part of the fixed layer of the day and can't be skipped." : `No block ${slotId} on ${date}.`);
        const notButlers = butlerRefusal(actor, slot, `"${slot.title}"`);
        if (notButlers) return fail(notButlers);
        const refused = pastBlockRefusal(slot, day);
        if (refused) return fail(refused);
        if (slot.status === "skipped") return fail(`"${slot.title}" is already skipped.`);
        if (editableRefusal(slot, day) === null) return fail(`"${slot.title}" hasn't started yet: remove it with remove_block, or move it with move_block / reschedule_block.`);
        const skipped: ScheduleSlot = { ...slot, status: "skipped" };
        return {
          date,
          day,
          slots: day.slots.map((s) => (s.id === slotId ? skipped : s)),
          result: { skipped: slotSummary(slot), date, note: "Out of Workload's planned minutes; still counted in the day score." },
          changes: [{ targetType: "block", targetId: `${date}/${slotId}`, title: slot.title, ...diff(slot, skipped, ["status"]) }]
        };
      }, actor)
  );

  server.registerTool(
    "reschedule_block",
    {
      title: "Do a block's work at another time",
      description:
        "Moves a block's work to a new time, today or a later date (toDate). For a block that has started or passed without being finished (e.g. a missed morning sitting): a copy with the same title, type, objective, tasks, course/bucket and sitting number is placed at the new time, and the original is marked Skipped and \"rescheduled\", so it leaves Workload and the day score and the wrap-up stops asking about it (the copy carries the work). For a block that hasn't started, it is simply moved (across dates too). endTime defaults to the minutes still left on the block. The copy follows add_block's rules (sitting bounds, no overlaps, not in the past).",
      inputSchema: z.object({ date: dateKey, slotId: z.string(), toDate: dateKey.optional().describe("Default: the same date."), startTime: clock, endTime: clock.optional(), calendar: calendarMode, as: actorInput, idempotencyKey }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, slotId, toDate, startTime, endTime, calendar, as: actor, idempotencyKey: key }) =>
      multiDayWrite(ctx, "reschedule_block", key, calendar, async () => {
        const target = toDate ?? date;
        if (target < date) return fail("A block's work can only move to the same date or a later one.");
        const day = await openDay(ctx, date);
        if (typeof day === "string") return fail(day);
        const slot = day.schedule?.slots.find((s) => s.id === slotId);
        if (!slot) return fail(day.slots.some((s) => s.id === slotId) ? "That block is part of the fixed layer of the day and can't be rescheduled." : `No block ${slotId} on ${date}.`);
        const notButlers = butlerRefusal(actor, slot, `"${slot.title}"`);
        if (notButlers) return fail(notButlers);
        const refused = pastBlockRefusal(slot, day);
        if (refused) return fail(refused);
        const untouched = editableRefusal(slot, day) === null;
        const targetDay = target === date ? day : await openDay(ctx, target);
        if (typeof targetDay === "string") return fail(targetDay);
        // The copy carries what's still to do: a sitting 20 minutes into 55 moves its other 35.
        const { minChunkMinutes } = sittingBounds(await ctx.settings());
        const left = isScoredSitting(slot) ? Math.max(minChunkMinutes, sittingRemainingMinutes(slot, day.sessionsOnDate)) : slotDuration(slot);
        const end = endTime ?? minutesToTime(Math.min(minutesFromTime(startTime) + left, 24 * 60 - 1));
        const copyId = untouched ? slot.id : crypto.randomUUID();
        const copy = await buildBlock(ctx, targetDay, { startTime, endTime: end }, { ...slot, id: copyId, status: "upcoming" });
        if (typeof copy === "string") return fail(copy);
        copy.plannedMinutes = untouched ? Math.min(sittingPlannedMinutes(slot), slotDuration(copy)) : slotDuration(copy);
        copy.placedByUser = slot.placedByUser || undefined;
        if (slot.tentative) copy.tentative = true;
        if (slot.meeting) copy.meeting = slot.meeting;
        const where = `${target === date ? "" : `${target} `}${copy.startTime}–${copy.endTime}`;
        // A passed original stays on its day as the record of what was planned, marked as moved.
        const original: ScheduleSlot | null = untouched
          ? null
          : { ...slot, status: "skipped", rescheduledTo: { dateKey: target, slotId: copy.id }, chunk: undefined, note: [slot.note, `Moved to ${where}`].filter(Boolean).join(" · ") };
        const withoutOriginal = day.slots.filter((s) => s.id !== slotId);
        const originalSlots = original ? [...withoutOriginal, original] : withoutOriginal;
        const view = { dateKey: target, scheduleDay: targetDay.scheduleDay, minute: targetDay.minute, sessionsOnDate: targetDay.sessionsOnDate };
        const changes: ActivityChange[] = [
          { targetType: "block", targetId: `${date}/${slotId}`, title: slot.title, before: { date, startTime: slot.startTime, endTime: slot.endTime, status: slot.status }, after: original ? { date, status: "skipped", rescheduledTo: original.rescheduledTo } : null },
          { targetType: "block", targetId: `${target}/${copy.id}`, title: copy.title, before: null, after: { date: target, startTime: copy.startTime, endTime: copy.endTime, type: copy.type, objective: copy.objectiveRef ?? null } }
        ];
        const result = compact({
          rescheduled: `${slot.title}: ${date} ${slot.startTime}–${slot.endTime} → ${where}`,
          original: original ? "Kept on its day as Skipped (rescheduled): out of Workload and the day score." : "Hadn't started, so it was moved rather than copied.",
          placed: blockView(copy, view),
          builtDay: builtDayNote(targetDay)
        });
        if (target === date) return { edits: [{ date, day, slots: [...originalSlots, copy], result: {}, changes }], result };
        return {
          edits: [
            { date, day, slots: originalSlots, result: {}, changes: [changes[0]] },
            { date: target, day: targetDay, slots: [...targetDay.slots, copy], result: {}, changes: [changes[1]] }
          ],
          result
        };
      }, actor)
  );

  server.registerTool(
    "add_block",
    {
      title: "Add a block to a day",
      description:
        "Places one block on a date (today or later, never in the past). A sitting (deep_work, reading, admin) must fit the person's sitting bounds; for longer work use add_session. Give an objective to tie the block to a paper pass, the reading habit, the revision queue, an assessment or a goal: focus time in it then counts there (title and type can then be left out). The block may not overlap anything already there. A date never planned is saved with its classes, commitments and routine first; the result lists them. Classes, commitments and calendar events can't be added here.",
      inputSchema: z.object({ date: dateKey, ...blockFields, title: blockFields.title.optional(), type: placeable.optional(), calendar: calendarMode, as: actorInput, idempotencyKey }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, calendar, as: actor, idempotencyKey: key, ...input }) =>
      scheduleWrite(ctx, "add_block", key, calendar, async () => {
        const day = await openDay(ctx, date);
        if (typeof day === "string") return fail(day);
        const slot = await buildBlock(ctx, day, input);
        if (typeof slot === "string") return fail(slot);
        if (actor === "butler") {
          slot.source = "butler";
          if (slot.track) slot.trackSource = "rule";
        }
        return {
          date,
          day,
          slots: [...day.slots, slot],
          result: { added: blockView(slot, viewFor(date, day)), date, builtDay: builtDayNote(day) },
          changes: [{ targetType: "block", targetId: `${date}/${slot.id}`, title: slot.title, before: null, after: { date, startTime: slot.startTime, endTime: slot.endTime, type: slot.type, objective: slot.objectiveRef ?? null } }]
        };
      }, actor)
  );

  // ---- plan/21 F1: proposed blocks ----
  server.registerTool(
    "propose_block",
    {
      title: "Suggest a block without adding it",
      description:
        "Suggests one block for a date (today or later) without putting it on the plan: the person sees it in the app with Accept / Dismiss. Until accepted it counts toward nothing: not Workload, not catch-up hours, not the day score, not the calendar. Untaken, it lapses when its start time passes and is kept only as history (status declined). Same arguments and checks as add_block (sitting bounds, live objective, not in the past, no overlap with the day's blocks or another pending proposal), plus `reason`. Proposing never saves the day's plan, so it doesn't stop Start day from applying the day's template. Use get_free_slots to find a gap.",
      inputSchema: z.object({
        date: dateKey,
        ...blockFields,
        title: blockFields.title.optional(),
        type: placeable.optional(),
        reason: z.string().min(1).max(300).describe("Why this, why now: shown to the person beside Accept / Dismiss."),
        as: actorInput,
        idempotencyKey
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, reason, as: actor, idempotencyKey: key, ...input }) =>
      runWrite(
        ctx,
        "propose_block",
        key,
        async () => {
          const day = await openDay(ctx, date);
          if (typeof day === "string") return fail(day);
          const slot = await buildBlock(ctx, day, input);
          if (typeof slot === "string") return fail(slot);
          if (actor === "butler") {
            slot.source = "butler";
            if (slot.track) slot.trackSource = "rule";
          }
          const clash = validateSlots([...day.slots, slot]);
          if (clash.length > 0) return fail(`Not proposed: ${clash.join(" ")} Pick a free gap (get_free_slots).`);
          const clock = { scheduleDay: day.scheduleDay, minute: day.minute };
          const pending = pendingProposals(await proposalsOn(ctx, date), date, clock);
          const overlapping = pending.find((other) => minutesFromTime(slot.startTime) < minutesFromTime(other.slot.endTime) && minutesFromTime(other.slot.startTime) < minutesFromTime(slot.endTime));
          if (overlapping) return fail(`Not proposed: it overlaps the pending proposal "${overlapping.slot.title}" (${overlapping.slot.startTime}–${overlapping.slot.endTime}).`);
          const at = new Date().toISOString();
          const proposal: BlockProposal = { id: slot.id, dateKey: date, slot, reason: reason.trim(), source: actor ?? "user", status: "pending", createdAt: at, updatedAt: at };
          await userCol(ctx.uid, "blockProposals").doc(proposal.id).set(stripUndefined(proposal));
          ctx.meter.writes += 1;
          return {
            result: { proposed: proposalView(proposal, clock), note: "Not on the plan until the person accepts it." },
            changes: [{ targetType: "proposal", targetId: `${date}/${proposal.id}`, title: slot.title, before: null, after: { date, startTime: slot.startTime, endTime: slot.endTime, status: "pending", reason: proposal.reason } }]
          };
        },
        actor
      )
  );

  server.registerTool(
    "accept_block",
    {
      title: "Accept a proposed block",
      description:
        "Puts a pending proposal on the day as an ordinary block (same id as the proposal), so it counts like any block the person placed. Only the person accepts: refused with as: \"butler\". Refused once its start time has passed, or if the day now has something else at that time (move it first, or ask for a new proposal). A date with no saved plan is saved with its classes, commitments and routine first, as add_block does.",
      inputSchema: z.object({ date: dateKey, proposalId: z.string(), calendar: calendarMode, as: actorInput, idempotencyKey }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, proposalId, calendar, as: actor, idempotencyKey: key }) =>
      refuseButler(actor, "accept a proposal: that is the person's decision") ??
      scheduleWrite(ctx, "accept_block", key, calendar, async () => {
        const day = await openDay(ctx, date);
        if (typeof day === "string") return fail(day);
        const proposal = await ctx.get<BlockProposal>("blockProposals", proposalId);
        if (!proposal || proposal.dateKey !== date) return fail(`No proposal ${proposalId} on ${date}.`);
        if (proposal.status !== "pending") return fail(`"${proposal.slot.title}" was already ${proposal.status}.`);
        if (proposalLapsed(proposal, { scheduleDay: day.scheduleDay, minute: day.minute })) return fail(`"${proposal.slot.title}" was for ${proposal.slot.startTime}, which has passed; it can't be accepted now.`);
        if (day.slots.some((slot) => slot.id === proposal.id)) return fail(`"${proposal.slot.title}" is already on ${date}.`);
        // Rebuilt, not copied: the objective, tasks and sitting bounds are checked as they stand now.
        const slot = await buildBlock(ctx, day, { startTime: proposal.slot.startTime, endTime: proposal.slot.endTime }, { ...proposal.slot, status: "upcoming" });
        if (typeof slot === "string") return fail(`Can't accept "${proposal.slot.title}": ${slot}`);
        slot.source = proposal.source === "butler" ? "butler" : undefined;
        return {
          date,
          day,
          slots: [...day.slots, slot],
          result: { accepted: blockView(slot, viewFor(date, day)), date, builtDay: builtDayNote(day) },
          changes: [
            { targetType: "proposal", targetId: `${date}/${proposal.id}`, title: proposal.slot.title, before: { status: "pending" }, after: { status: "accepted" } },
            { targetType: "block", targetId: `${date}/${slot.id}`, title: slot.title, before: null, after: { date, startTime: slot.startTime, endTime: slot.endTime, type: slot.type, source: slot.source ?? "user" } }
          ],
          afterSave: async () => {
            const at = new Date().toISOString();
            await userCol(ctx.uid, "blockProposals").doc(proposal.id).update({ status: "accepted", decidedAt: at, updatedAt: at });
            ctx.meter.writes += 1;
          }
        };
      })
  );

  server.registerTool(
    "dismiss_block",
    {
      title: "Dismiss a proposed block",
      description:
        "Declines a pending proposal: it leaves the app's suggestions and is kept as history (status declined). Butler (as: \"butler\") may withdraw only its own proposals. An accepted proposal is a block now: use remove_block.",
      inputSchema: z.object({ date: dateKey, proposalId: z.string(), reason: z.string().max(300).optional(), as: actorInput, idempotencyKey }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, proposalId, reason, as: actor, idempotencyKey: key }) =>
      runWrite(
        ctx,
        "dismiss_block",
        key,
        async () => {
          const proposal = await ctx.get<BlockProposal>("blockProposals", proposalId);
          if (!proposal || proposal.dateKey !== date) return fail(`No proposal ${proposalId} on ${date}.`);
          const notButlers = butlerRefusal(actor, proposal, `The proposal "${proposal.slot.title}"`);
          if (notButlers) return fail(notButlers);
          if (proposal.status === "accepted") return fail(`"${proposal.slot.title}" was accepted and is a block now; use remove_block.`);
          if (proposal.status === "declined") return { result: { unchanged: `"${proposal.slot.title}" was already declined.` }, changes: [] };
          const at = new Date().toISOString();
          await userCol(ctx.uid, "blockProposals").doc(proposal.id).update(stripUndefined({ status: "declined", declineReason: reason?.trim() || undefined, decidedAt: at, updatedAt: at }));
          ctx.meter.writes += 1;
          return {
            result: { dismissed: `${proposal.slot.startTime}–${proposal.slot.endTime} ${proposal.slot.title}`, date },
            changes: [{ targetType: "proposal", targetId: `${date}/${proposal.id}`, title: proposal.slot.title, before: { status: "pending" }, after: { status: "declined", declineReason: reason ?? null } }]
          };
        },
        actor
      )
  );

  // ---- plan/21 F4: free time ----
  server.registerTool(
    "get_free_slots",
    {
      title: "Free time on a day",
      description:
        "The gaps on a date that a sitting fits in, net of everything on the day as the app opens it (routine such as sleep, meals and gym, classes, commitments, calendar events, every block including tentative ones) and of pending proposals. Gaps are inside the day shape's windows (labelled deep or light) when one is set, else inside the working window; on today they start from now. Each gap is at least the shortest sitting (or minMinutes) and says the longest single sitting that fits. Also: the minutes already planned as sittings that day and the last 7 days' average focus minutes, for sizing a suggestion.",
      inputSchema: z.object({ date: dateKey.optional().describe("Default: scheduleDayKey."), minMinutes: z.number().int().min(5).max(480).optional(), excludeTracks: z.array(trackInput).max(11).optional().describe("PhD-only capacity: leave blocks with these tracks (degree, fitness, personal, tooling…) out of plannedSittingMinutes and focusLast7Days. The gaps themselves are unchanged: a gap is free whatever is around it.") }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ date, minMinutes, excludeTracks }) => {
      const frame = await ctx.frame();
      const key = date ?? frame.scheduleDay;
      if (key < frame.scheduleDay) return fail("That date has passed.");
      const settings = await ctx.settings();
      const [schedule, dayDoc, sessions, papers] = await Promise.all([ctx.get<DailySchedule>("dailySchedules", key), ctx.get<Day>("days", key), ctx.list<PomodoroSession>("pomodoroSessions"), ctx.list<Paper>("papers")]);
      const slots = await dayAsOpened(ctx, key, schedule?.slots ?? []);
      const clock = { scheduleDay: frame.scheduleDay, minute: frame.minute };
      const pending = pendingProposals(await proposalsOn(ctx, key), key, clock);
      const working = settings.workingWindow ?? DEFAULT_WORKING_WINDOW;
      const shape = dayShapeWindows(settings.dayShape);
      const windows = shape ?? [{ start: minutesFromTime(working.startTime), end: minutesFromTime(working.endTime) }];
      const bounds = sittingBounds(settings);
      const gaps = freeGaps({ slots, alsoBusy: pending.map((p) => p.slot), windows, floor: key === frame.scheduleDay ? Math.ceil(frame.minute / 5) * 5 : 0, minMinutes, bounds });
      // The 7 days before today, by the day each session counts for.
      const lastWeek = Array.from({ length: 7 }, (_, i) => addDaysToKey(frame.today, -(i + 1)));
      const skip = new Set<Track>(excludeTracks ?? []);
      const trackContext = await trackContextFor(ctx);
      const focus = sessions.filter((s) => s.mode === "work" && lastWeek.includes(frame.sessionDay(s)) && !(s.track && skip.has(s.track))).reduce((sum, s) => sum + s.minutes, 0);
      const countedSlots = skip.size ? slots.filter((slot) => { const t = resolveSlotTrack(slot, trackContext).track; return !(t && skip.has(t)); }) : slots;
      return ok(
        compact({
          date: key,
          dayOff: dayDoc?.dayOff ? `Marked as a day off${dayDoc.dayOff.reason ? `: ${dayDoc.dayOff.reason}` : ""}.` : undefined,
          workingDay: working.daysOfWeek.includes(getDay(parseISO(key))) ? undefined : false,
          windows: shape ? "day shape" : `working window ${working.startTime}–${working.endTime}`,
          sittingBounds: bounds,
          gaps,
          freeMinutes: gaps.reduce((sum, gap) => sum + gap.minutes, 0),
          plannedSittingMinutes: plannedWorkOf(countedSlots, papers).minutes,
          excludedTracks: skip.size ? [...skip] : undefined,
          pendingProposals: pending.length > 0 ? pending.map((p) => `${p.slot.startTime}–${p.slot.endTime} ${p.slot.title}`) : undefined,
          focusLast7Days: { totalMinutes: focus, averagePerDay: Math.round(focus / 7) }
        })
      );
    }
  );

  server.registerTool(
    "update_block",
    {
      title: "Change what a block is for",
      description:
        "Changes a block's title, type, note, tasks, course/bucket, objective, track or noFocus (false puts it back in Workload and the timer) without moving it (pass objective: null to unlink it). Use it to link an existing reading block to a paper pass so its focus time counts toward that paper. Same refusals as move_block: never the locked or fixed layer, never a block that has started, finished or has focus time.",
      inputSchema: z.object({
        date: dateKey,
        slotId: z.string(),
        title: blockFields.title.optional(),
        type: placeable.optional(),
        taskIds: blockFields.taskIds,
        courseId: z.string().nullable().optional(),
        bucket: blockFields.bucket.nullable(),
        objective: objectiveInput.nullable().optional(),
        note: blockFields.note,
        track: trackInput.nullable().optional().describe("Set the block's track; null clears it back to the derived default."),
        tentative: z.boolean().optional().describe("false once a tentative time is confirmed."),
        attendees: z.array(z.string().max(100)).max(20).optional().describe("For a meeting."),
        agenda: z.array(z.string().max(300)).max(30).optional().describe("For a meeting: its agenda (see get_meeting_prep)."),
        actionItems: z.array(z.string().max(300)).max(30).optional().describe("For a meeting, afterwards: what was agreed. Also create tasks for them."),
        calendar: calendarMode,
        as: actorInput,
        idempotencyKey
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, slotId, calendar, as: actor, idempotencyKey: key, objective, courseId, bucket, tentative, attendees, agenda, actionItems, ...input }) =>
      scheduleWrite(ctx, "update_block", key, calendar, async () => {
        const day = await openDay(ctx, date);
        if (typeof day === "string") return fail(day);
        const slot = day.slots.find((s) => s.id === slotId);
        if (!slot) return fail(`No block ${slotId} on ${date}.`);
        const notButlers = butlerRefusal(actor, slot, `"${slot.title}"`);
        if (notButlers) return fail(notButlers);
        const refused = editableRefusal(slot, day);
        if (refused) return fail(refused);
        const base: ScheduleSlot = {
          ...slot,
          ...(objective === null ? { objectiveRef: undefined, placedByUser: undefined } : {}),
          ...(courseId === null ? { courseId: undefined, bucket: undefined } : {}),
          ...(bucket === null ? { bucket: undefined } : {})
        };
        const updated = await buildBlock(ctx, day, { ...input, startTime: slot.startTime, endTime: slot.endTime, objective: objective ?? undefined, courseId: courseId ?? undefined, bucket: bucket ?? undefined }, base);
        if (typeof updated === "string") return fail(updated);
        // Only what was asked changes: the block keeps its time and its planned minutes.
        updated.plannedMinutes = slot.plannedMinutes;
        updated.tentative = tentative === undefined ? slot.tentative : tentative || undefined;
        if (attendees || agenda || actionItems) updated.meeting = { ...slot.meeting, ...(attendees ? { attendees } : {}), ...(agenda ? { agenda } : {}), ...(actionItems ? { actionItems } : {}) };
        if (!objective && objective !== null) updated.placedByUser = slot.placedByUser;
        const keys = ["title", "type", "note", "assignedTaskIds", "courseId", "bucket", "objectiveRef", "tentative", "noFocus", "track", "meeting"];
        const changes: ActivityChange[] = [{ targetType: "block", targetId: `${date}/${slotId}`, title: updated.title, ...diff(slot, updated, keys) }];
        return {
          date,
          day,
          slots: day.slots.map((s) => (s.id === slotId ? updated : s)),
          result: { updated: blockView(updated, viewFor(date, day)) },
          changes,
          // plan/23 §4 — the meeting document is the source of a meeting block's agenda and action items; it follows this edit.
          afterSave: agenda || actionItems ? async () => { const change = await syncMeetingFromBlock(ctx, date, slotId, { agenda, actionItems }); if (change) changes.push(change); } : undefined
        };
      }, actor)
  );

  server.registerTool(
    "move_block",
    {
      title: "Move or resize a block",
      description:
        "Changes a block's start and end time on the same date. Address it by date and slotId (from get_day). A resized sitting is planned at its new length. Refused for classes, routine, calendar events and commitments, for blocks that have started, finished or have focus time on them, for times already past, and for sittings outside the sitting bounds. To move several blocks at once use shift_blocks or apply_plan.",
      inputSchema: z.object({ date: dateKey, slotId: z.string(), startTime: clock, endTime: clock, tentative: z.boolean().optional().describe("false confirms a tentative block at the new time."), calendar: calendarMode, as: actorInput, idempotencyKey }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, slotId, startTime, endTime, tentative, calendar, as: actor, idempotencyKey: key }) =>
      scheduleWrite(ctx, "move_block", key, calendar, async () => {
        const day = await openDay(ctx, date);
        if (typeof day === "string") return fail(day);
        const slot = day.slots.find((s) => s.id === slotId);
        if (!slot) return fail(`No block ${slotId} on ${date}.`);
        const notButlers = butlerRefusal(actor, slot, `"${slot.title}"`);
        if (notButlers) return fail(notButlers);
        const refused = editableRefusal(slot, day);
        if (refused) return fail(refused);
        if (minutesFromTime(endTime) <= minutesFromTime(startTime)) return fail("A block must end after it starts (blocks can't cross midnight).");
        if (day.isClockDay && minutesFromTime(startTime) < day.minute) return fail(`It's already past ${startTime} today.`);
        const moved: ScheduleSlot = { ...slot, startTime, endTime, ...(tentative !== undefined ? { tentative: tentative || undefined } : {}) };
        if (tentative === false && slot.tentative) {
          // Confirmed: the "time TBC" note and the part-of-day guess no longer apply.
          moved.note = (slot.note ?? "").replace(/Time TBC \([^)]*\)( · )?/, "").trim();
          if (slot.meeting?.window) moved.meeting = { ...slot.meeting, window: undefined };
        }
        // A resized sitting is planned at its new length, so the day score measures it against what fits.
        if (slotDuration(moved) !== slotDuration(slot)) moved.plannedMinutes = slotDuration(moved);
        const tooLong = await boundsRefusal(ctx, moved);
        if (tooLong) return fail(tooLong);
        return {
          date,
          day,
          slots: day.slots.map((s) => (s.id === slotId ? moved : s)),
          result: { moved: blockView(moved, viewFor(date, day)), from: `${slot.startTime}–${slot.endTime}` },
          changes: [{ targetType: "block", targetId: `${date}/${slotId}`, title: slot.title, ...diff(slot, moved, ["startTime", "endTime", "plannedMinutes", "tentative"]) }]
        };
      }, actor)
  );

  server.registerTool(
    "remove_block",
    {
      title: "Remove a block",
      description: "Takes one block off a date, addressed by date and slotId. Same refusals as move_block: never the locked or fixed layer, never a block that has started, finished or has focus time.",
      inputSchema: z.object({ date: dateKey, slotId: z.string(), calendar: calendarMode, as: actorInput, idempotencyKey }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, slotId, calendar, as: actor, idempotencyKey: key }) =>
      scheduleWrite(ctx, "remove_block", key, calendar, async () => {
        const day = await openDay(ctx, date);
        if (typeof day === "string") return fail(day);
        const slot = day.schedule?.slots.find((s) => s.id === slotId);
        if (!slot) return fail(day.slots.some((s) => s.id === slotId) ? "That block is part of the fixed layer of the day and can't be removed." : `No block ${slotId} on ${date}.`);
        const notButlers = butlerRefusal(actor, slot, `"${slot.title}"`);
        if (notButlers) return fail(notButlers);
        const refused = editableRefusal(slot, day);
        if (refused) return fail(refused);
        const remaining = day.slots.filter((s) => s.id !== slotId);
        return {
          date,
          day,
          slots: remaining,
          result: { removed: { title: slot.title, startTime: slot.startTime, endTime: slot.endTime }, date, dayNow: blocksView(remaining, viewFor(date, day)).map((b) => ({ slotId: b.slotId, title: b.title, startTime: b.startTime, endTime: b.endTime })) },
          changes: [{ targetType: "block", targetId: `${date}/${slotId}`, title: slot.title, before: { date, startTime: slot.startTime, endTime: slot.endTime, type: slot.type }, after: null }]
        };
      }, actor)
  );

  server.registerTool(
    "apply_plan",
    {
      title: "Set a day's plan in one call",
      description:
        "Replaces the editable layer of one day with the blocks given, atomically: either the whole plan is saved or nothing is. Blocks with a slotId update that existing block (keeping its sitting numbering); blocks without one are added; editable blocks not listed are removed. The locked and fixed layers (classes, routine, calendar events, commitments) and every block that has started, finished or has focus time are always kept and can't be listed. Each block follows add_block's rules, and the day is validated as a whole, so moves never collide with a block's old position. Use calendar: \"dryRun\" to preview.",
      inputSchema: z.object({
        date: dateKey,
        blocks: z.array(z.object({ slotId: z.string().optional().describe("An existing editable block to keep or change."), ...blockFields, title: blockFields.title.optional(), type: placeable.optional() })).max(40),
        calendar: calendarMode,
        as: actorInput,
        idempotencyKey
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, blocks, calendar, as: actor, idempotencyKey: key }) =>
      refuseButler(actor, "replace a day's plan (apply_plan); suggest blocks with propose_block instead") ??
      scheduleWrite(ctx, "apply_plan", key, calendar, async () => {
        const day = await openDay(ctx, date);
        if (typeof day === "string") return fail(day);
        const kept = day.slots.filter((slot) => editableRefusal(slot, day) !== null);
        const editable = day.slots.filter((slot) => editableRefusal(slot, day) === null);
        const byId = new Map(editable.map((slot) => [slot.id, slot]));
        const seen = new Set<string>();
        const next: ScheduleSlot[] = [];
        const changes: ActivityChange[] = [];
        const added: string[] = [];
        const changed: string[] = [];
        for (const [index, input] of blocks.entries()) {
          if (input.slotId) {
            const existing = byId.get(input.slotId);
            if (!existing) {
              const fixed = kept.find((slot) => slot.id === input.slotId);
              return fail(`Block ${index + 1}: ${fixed ? editableRefusal(fixed, day) : `no editable block ${input.slotId} on ${date}.`} Leave it out; it is kept as it is.`);
            }
            if (seen.has(input.slotId)) return fail(`Block ${index + 1}: ${input.slotId} is listed twice.`);
            seen.add(input.slotId);
            const built = await buildBlock(ctx, day, input, existing);
            if (typeof built === "string") return fail(`Block ${index + 1} ("${input.title ?? existing.title}"): ${built}`);
            if (slotDuration(built) === slotDuration(existing) && !input.objective) built.plannedMinutes = existing.plannedMinutes;
            if (!input.objective) built.placedByUser = existing.placedByUser;
            next.push(built);
            const keys = ["title", "type", "startTime", "endTime", "note", "assignedTaskIds", "courseId", "bucket", "objectiveRef"];
            const delta = diff(existing, built, keys);
            if (JSON.stringify(delta.before) !== JSON.stringify(delta.after)) {
              changed.push(`${slotSummary(built)} (was ${existing.startTime}–${existing.endTime})`);
              changes.push({ targetType: "block", targetId: `${date}/${built.id}`, title: built.title, ...delta });
            }
          } else {
            const built = await buildBlock(ctx, day, input);
            if (typeof built === "string") return fail(`Block ${index + 1} ("${input.title ?? "new"}"): ${built}`);
            next.push(built);
            added.push(slotSummary(built));
            changes.push({ targetType: "block", targetId: `${date}/${built.id}`, title: built.title, before: null, after: { date, startTime: built.startTime, endTime: built.endTime, type: built.type } });
          }
        }
        const removed = editable.filter((slot) => !seen.has(slot.id));
        for (const slot of removed) changes.push({ targetType: "block", targetId: `${date}/${slot.id}`, title: slot.title, before: { date, startTime: slot.startTime, endTime: slot.endTime, type: slot.type }, after: null });
        const slots = [...kept, ...next];
        return {
          date,
          day,
          slots,
          result: compact({
            date,
            added,
            changed,
            removed: removed.map(slotSummary),
            keptAsIs: kept.length,
            builtDay: builtDayNote(day),
            dayNow: blocksView(slots, viewFor(date, day)).map((b) => compact({ slotId: b.slotId, title: b.title, startTime: b.startTime, endTime: b.endTime, layer: b.layer }))
          }),
          changes
        };
      })
  );

  server.registerTool(
    "shift_blocks",
    {
      title: "Move a range of blocks together",
      description:
        "Moves every editable block that starts at or after `from` and before `to` on one date by `offsetMinutes` (negative = earlier), keeping their lengths and order. Classes, routine, calendar events, commitments and anything started or worked stay put. Refused as a whole if a moved block would land on one of them, run past midnight or start in the past: then shift a smaller range or use apply_plan.",
      inputSchema: z.object({ date: dateKey, from: clock, to: clock.optional().describe("Default: the end of the day."), offsetMinutes: z.number().int().min(-1439).max(1439), calendar: calendarMode, as: actorInput, idempotencyKey }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, from, to, offsetMinutes, calendar, as: actor, idempotencyKey: key }) =>
      refuseButler(actor, "move the person's blocks (shift_blocks)") ??
      scheduleWrite(ctx, "shift_blocks", key, calendar, async () => {
        const day = await openDay(ctx, date);
        if (typeof day === "string") return fail(day);
        if (offsetMinutes === 0) return fail("offsetMinutes is 0; nothing would move.");
        const start = minutesFromTime(from);
        const end = to ? minutesFromTime(to) : 24 * 60;
        const moving = day.slots.filter((slot) => minutesFromTime(slot.startTime) >= start && minutesFromTime(slot.startTime) < end && editableRefusal(slot, day) === null);
        if (moving.length === 0) return fail(`No editable blocks start between ${from} and ${to ?? "the end of the day"} on ${date}.`);
        const ids = new Set(moving.map((slot) => slot.id));
        const shifted = moving.map((slot) => {
          const s0 = minutesFromTime(slot.startTime) + offsetMinutes;
          const e0 = minutesFromTime(slot.endTime) + offsetMinutes;
          return { slot, s0, e0 };
        });
        const outside = shifted.find(({ s0, e0 }) => s0 < 0 || e0 > 24 * 60);
        if (outside) return fail(`"${outside.slot.title}" would run ${outside.s0 < 0 ? "before midnight" : "past midnight"}.`);
        const past = shifted.find(({ s0 }) => day.isClockDay && s0 < day.minute);
        if (past) return fail(`"${past.slot.title}" would start at ${minutesToTime(past.s0)}, which has already passed today.`);
        const moved = shifted.map(({ slot, s0, e0 }) => ({ ...slot, startTime: minutesToTime(s0), endTime: minutesToTime(e0) }));
        const slots = [...day.slots.filter((slot) => !ids.has(slot.id)), ...moved];
        return {
          date,
          day,
          slots,
          result: { date, moved: moved.map((slot) => `${slot.title}: ${shifted.find((x) => x.slot.id === slot.id)!.slot.startTime} → ${slot.startTime}`), stayedPut: day.slots.filter((slot) => !ids.has(slot.id) && minutesFromTime(slot.startTime) >= start && minutesFromTime(slot.startTime) < end).map(slotSummary) },
          changes: moved.map((slot) => {
            const before = day.slots.find((s) => s.id === slot.id)!;
            return { targetType: "block", targetId: `${date}/${slot.id}`, title: slot.title, ...diff(before, slot, ["startTime", "endTime"]) };
          })
        };
      })
  );

  server.registerTool(
    "add_session",
    {
      title: "Plan a long session as sittings",
      description:
        "Splits totalMinutes of work into sittings within the person's sitting bounds and lays them out from `start` with a break between each, stepping past anything already on the day. Each sitting is titled \"<title> (i of n)\" and numbered as one split, like the weekly planner's. Refused if it can't all fit before midnight. Give an objective (e.g. a paper pass) to make every sitting count toward it.",
      inputSchema: z.object({
        date: dateKey,
        start: clock,
        totalMinutes: z.number().int().min(1).max(720),
        title: blockFields.title.optional(),
        type: placeable.optional(),
        breakMinutes: z.number().int().min(0).max(60).optional().describe("Gap between sittings. Default: the person's short break, else 10."),
        objective: objectiveInput.optional(),
        taskIds: blockFields.taskIds,
        courseId: blockFields.courseId,
        bucket: blockFields.bucket,
        note: blockFields.note,
        track: blockFields.track,
        calendar: calendarMode,
        as: actorInput,
        idempotencyKey
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, start, totalMinutes, breakMinutes, calendar, as: actor, idempotencyKey: key, ...input }) =>
      scheduleWrite(ctx, "add_session", key, calendar, async () => {
        const day = await openDay(ctx, date);
        if (typeof day === "string") return fail(day);
        const settings = await ctx.settings();
        const bounds = sittingBounds(settings);
        const gap = breakMinutes ?? settings.shortBreakMinutes ?? 10;
        const lengths = splitIntoChunks(totalMinutes, bounds);
        const first = await buildBlock(ctx, day, { ...input, startTime: start, endTime: minutesToTime(Math.min(minutesFromTime(start) + lengths[0], 24 * 60 - 1)) });
        if (typeof first === "string") return fail(first);
        if (actor === "butler") {
          first.source = "butler";
          if (first.track) first.trackSource = "rule";
        }
        const base = first.title;
        const groupId = crypto.randomUUID();
        const placed: ScheduleSlot[] = [];
        let cursor = minutesFromTime(start);
        for (const [index, length] of lengths.entries()) {
          // Step past anything already there (or already placed) that the sitting would overlap.
          for (let guard = 0; guard < 100; guard += 1) {
            const hit = [...day.slots, ...placed].find((slot) => !slot.tentative && cursor < minutesFromTime(slot.endTime) && minutesFromTime(slot.startTime) < cursor + length);
            if (!hit) break;
            cursor = minutesFromTime(hit.endTime);
          }
          if (cursor + length > 24 * 60) return fail(`Only ${index} of ${lengths.length} sittings fit on ${date} after ${start}. Start earlier, shorten the session, or spread it over two days.`);
          const sitting: ScheduleSlot = {
            ...first,
            id: crypto.randomUUID(),
            title: sittingTitle(base, index + 1, lengths.length),
            startTime: minutesToTime(cursor),
            endTime: minutesToTime(cursor + length),
            plannedMinutes: length,
            ...(lengths.length > 1 ? { chunk: { groupId, index: index + 1, total: lengths.length } } : {})
          };
          placed.push(sitting);
          cursor += length + gap;
        }
        return {
          date,
          day,
          slots: [...day.slots, ...placed],
          result: compact({ date, sittings: placed.map(slotSummary), totalMinutes, sittingBounds: bounds, builtDay: builtDayNote(day) }),
          changes: placed.map((slot) => ({ targetType: "block", targetId: `${date}/${slot.id}`, title: slot.title, before: null, after: { date, startTime: slot.startTime, endTime: slot.endTime, type: slot.type } }))
        };
      }, actor)
  );

  server.registerTool(
    "add_meeting",
    {
      title: "Add a meeting",
      description:
        "Adds a one-off meeting block (type meeting: not a scored sitting). With startTime/endTime it sits at that time. With only window (morning, afternoon or evening), for a meeting whose time isn't confirmed (\"probably afternoon, TBC\"), it is held as a tentative block across that part of the day: tentative blocks are soft, so other blocks may still go there and planning still uses the time. Confirm later with move_block(startTime, endTime, tentative: false). Pass tentative: true with a time to hold a guessed slot softly.",
      inputSchema: z.object({
        date: dateKey,
        title: z.string().min(1).max(200),
        attendees: z.array(z.string().max(100)).max(20).optional(),
        startTime: clock.optional(),
        endTime: clock.optional(),
        window: z.enum(["morning", "afternoon", "evening"]).optional(),
        durationMinutes: z.number().int().min(5).max(480).optional().describe("Expected length, noted on a tentative block."),
        tentative: z.boolean().optional(),
        agenda: z.array(z.string().max(300)).max(20).optional(),
        note: z.string().max(500).optional(),
        calendar: calendarMode,
        idempotencyKey
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async (input) => scheduleWrite(ctx, "add_meeting", input.idempotencyKey, input.calendar, () => meetingBlockEdit(ctx, input))
  );

  server.registerTool(
    "plan_lead_up",
    {
      title: "Plan the lead-up to a deadline or meeting",
      description:
        "\"Finish these things by Monday 12:00 for my supervisor meeting\": lays the sittings out backwards from the deadline. Each item's minutes get extraPercent on top (default 20%), are split into sittings within the sitting bounds, and are placed as late as fits before the deadline, earlier items before later ones, with an optional buffer sitting last. Uses the day shape (deep work only in deep windows) or the working window, skips days off, never passes maxSittingsPerDay (default: the person's cap, else 7) on a day, and steps past everything already planned. Writes nothing unless every sitting fits; call with calendar: \"dryRun\" first to show the layout.",
      inputSchema: z.object({
        title: z.string().min(1).max(200).describe("What it's for, e.g. \"Supervisor meeting\"."),
        deadlineDate: dateKey,
        deadlineTime: clock.optional().describe("Everything ends by this time on deadlineDate. Default: the end of that day's work windows."),
        items: z
          .array(
            z.object({
              title: blockFields.title.optional(),
              minutes: z.number().int().min(10).max(1200),
              type: placeable.optional(),
              objective: objectiveInput.optional(),
              taskIds: blockFields.taskIds,
              courseId: blockFields.courseId,
              bucket: blockFields.bucket
            })
          )
          .min(1)
          .max(10),
        extraPercent: z.number().int().min(0).max(100).optional(),
        bufferSession: z.boolean().optional().describe("Default true: one extra sitting last, before the deadline."),
        bufferMinutes: z.number().int().min(10).max(120).optional(),
        startDate: dateKey.optional().describe("Earliest day to use. Default today."),
        includeNonWorkingDays: z.boolean().optional().describe("Default false: only the working window's days."),
        maxSittingsPerDay: z.number().int().min(1).max(15).optional(),
        calendar: calendarMode,
        idempotencyKey
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ title, deadlineDate, deadlineTime, items, extraPercent, bufferSession, bufferMinutes, startDate, includeNonWorkingDays, maxSittingsPerDay, calendar, idempotencyKey: key }) => {
      const build = async (): Promise<{ edits: DayEdit[]; summary: Record<string, unknown> } | CallToolResult> => {
        const frame = await ctx.frame();
        const settings = await ctx.settings();
        const bounds = sittingBounds(settings);
        const first = startDate && startDate > frame.scheduleDay ? startDate : frame.scheduleDay;
        if (deadlineDate < first) return fail(`${deadlineDate} is before ${first}; there's no time left to plan into.`);
        const working = settings.workingWindow ?? DEFAULT_WORKING_WINDOW;
        const shape = dayShapeWindows(settings.dayShape);
        const baseWindows = shape ?? [{ start: minutesFromTime(working.startTime), end: minutesFromTime(working.endTime), energy: undefined }];
        const days: (LeadUpDay & { day: DayContext })[] = [];
        const skipped: string[] = [];
        for (let date = first; date <= deadlineDate; date = addDaysToKey(date, 1)) {
          if (!includeNonWorkingDays && !working.daysOfWeek.includes(getDay(parseISO(date)))) continue;
          const dayDoc = await ctx.get<Day>("days", date);
          if (dayDoc?.dayOff) {
            skipped.push(`${date} (day off)`);
            continue;
          }
          const day = await openDay(ctx, date);
          if (typeof day === "string") {
            skipped.push(`${date} (${day})`);
            continue;
          }
          const floor = day.isClockDay ? Math.ceil(day.minute / 15) * 15 : 0;
          const ceilingMinute = date === deadlineDate && deadlineTime ? minutesFromTime(deadlineTime) : 24 * 60;
          const windows = baseWindows
            .map((w) => ({ start: Math.max(w.start, floor), end: Math.min(w.end, ceilingMinute), energy: w.energy }))
            .filter((w) => w.end > w.start);
          if (windows.length === 0) continue;
          days.push({
            dateKey: date,
            windows,
            busy: day.slots.filter((slot) => !slot.tentative).map((slot) => ({ start: minutesFromTime(slot.startTime), end: minutesFromTime(slot.endTime) })),
            sittings: day.slots.filter(isScoredSitting).length,
            day
          });
        }
        if (days.length === 0) return fail(`No usable work time between ${first} and ${deadlineDate}${skipped.length ? ` (skipped: ${skipped.join(", ")})` : ""}.`);

        // Each item becomes a template block (validated once, like add_session) and its sittings.
        const extra = (extraPercent ?? 20) / 100;
        const templates: { slot: ScheduleSlot; lengths: number[]; groupId: string }[] = [];
        const probeDay = days[days.length - 1].day;
        for (const [index, item] of items.entries()) {
          const total = Math.round((item.minutes * (1 + extra)) / 5) * 5;
          const split = splitIntoChunks(total, bounds);
          // A small item still gets a whole sitting: shorter than the shortest sitting, it couldn't be placed.
          const lengths = split.length === 1 && split[0] < bounds.minChunkMinutes ? [bounds.minChunkMinutes] : split;
          const template = await buildBlock(ctx, { ...probeDay, isClockDay: false }, { ...item, type: item.type ?? (item.objective ? undefined : "deep_work"), startTime: "00:00", endTime: minutesToTime(lengths[0]) });
          if (typeof template === "string") return fail(`Item ${index + 1}: ${template}`);
          templates.push({ slot: template, lengths, groupId: crypto.randomUUID() });
        }
        if (bufferSession ?? true) {
          const minutes = Math.min(bufferMinutes ?? Math.min(45, bounds.maxChunkMinutes), bounds.maxChunkMinutes);
          const buffer = createSlot({ title: `Buffer: ${title.trim()}`, type: "deep_work", startTime: "00:00", endTime: minutesToTime(minutes), note: `Slack before ${title.trim()}: finish whatever ran over.` });
          templates.push({ slot: buffer, lengths: [minutes], groupId: crypto.randomUUID() });
        }
        const sittings = templates.flatMap((t, ti) => t.lengths.map((minutes, si) => ({ key: `${ti}:${si}`, minutes, energy: energyOf(t.slot) })));
        const layout = layOutBackwards({ sittings, days, maxSittings: maxSittingsPerDay ?? settings.maxSittingsPerDay ?? DEFAULT_MAX_SITTINGS_PER_DAY, gapMinutes: settings.shortBreakMinutes ?? 10 });
        const name = (k: string) => {
          const [ti, si] = k.split(":").map(Number);
          return sittingTitle(templates[ti].slot.title, si + 1, templates[ti].lengths.length);
        };
        if (layout.unplaced.length > 0) {
          return fail(
            `Not everything fits before ${deadlineDate}${deadlineTime ? ` ${deadlineTime}` : ""}: ${layout.unplaced.map(name).join(", ")} had no room (sitting cap ${maxSittingsPerDay ?? settings.maxSittingsPerDay ?? DEFAULT_MAX_SITTINGS_PER_DAY}/day${shape ? ", deep work only in deep windows" : ""}). Start earlier (startDate), allow weekends (includeNonWorkingDays), lower extraPercent, drop the buffer, or raise maxSittingsPerDay.`
          );
        }
        const byDate = new Map<string, ScheduleSlot[]>();
        for (const placement of layout.placed) {
          const [ti, si] = placement.key.split(":").map(Number);
          const t = templates[ti];
          const slot: ScheduleSlot = {
            ...t.slot,
            id: crypto.randomUUID(),
            title: sittingTitle(t.slot.title, si + 1, t.lengths.length),
            startTime: minutesToTime(placement.start),
            endTime: minutesToTime(placement.end),
            plannedMinutes: placement.end - placement.start,
            ...(t.lengths.length > 1 ? { chunk: { groupId: t.groupId, index: si + 1, total: t.lengths.length } } : {})
          };
          byDate.set(placement.dateKey, [...(byDate.get(placement.dateKey) ?? []), slot]);
        }
        const edits: DayEdit[] = [...byDate.entries()].map(([date, added]) => {
          const day = days.find((d) => d.dateKey === date)!.day;
          return {
            date,
            day,
            slots: [...day.slots, ...added],
            result: { date, added: sortedSlots(added).map(slotSummary), sittingsThatDay: day.slots.filter(isScoredSitting).length + added.length },
            changes: added.map((slot) => ({ targetType: "block", targetId: `${date}/${slot.id}`, title: slot.title, before: null, after: { date, startTime: slot.startTime, endTime: slot.endTime, type: slot.type } }))
          };
        });
        for (const edit of edits) {
          const errors = validateSlots(edit.slots);
          if (errors.length > 0) return fail(`${edit.date}: ${errors.join(" ")}`);
        }
        const totalMinutes = layout.placed.reduce((sum, p) => sum + p.end - p.start, 0);
        return {
          edits: edits.sort((a, b) => a.date.localeCompare(b.date)),
          summary: compact({
            for: title,
            deadline: `${deadlineDate}${deadlineTime ? ` ${deadlineTime}` : ""}`,
            sittings: layout.placed.length,
            totalMinutes,
            extraPercent: extraPercent ?? 20,
            days: edits.map((edit) => edit.result),
            skippedDays: skipped
          })
        };
      };
      if (calendar === "dryRun") {
        const plan = await build();
        if ("content" in plan) return plan;
        return ok({ dryRun: "Nothing was saved. Call again without dryRun to place these sittings.", ...plan.summary });
      }
      return runWrite(ctx, "plan_lead_up", key, async () => {
        const plan = await build();
        if ("content" in plan) return plan;
        for (const edit of plan.edits) {
          await saveDailySchedule(ctx.uid, { dateKey: edit.date, templateId: edit.day.schedule?.templateId, slots: sortedSlots(edit.slots) });
          ctx.meter.writes += 1;
        }
        const pushed = await pushCalendar(ctx.uid, { mode: calendar });
        return { result: { ...plan.summary, calendar: pushed }, changes: plan.edits.flatMap((edit) => edit.changes) };
      });
    }
  );

  server.registerTool(
    "set_day_shape",
    {
      title: "Set the shape of a working day",
      description:
        "Sets when deep work happens and when only light work does, e.g. deep 05:30–13:00, light 13:45–18:00, nothing after. The weekly planner then puts deep work (deep_work, reading) only in deep windows and light work (admin, revision) in light windows first; Up next suggests no work outside the windows; block writes warn when deep work lands in a light window. Pass shape: null to clear it (work anywhere in the working window again).",
      inputSchema: z.object({
        shape: z
          .object({ deep: z.array(z.object({ startTime: clock, endTime: clock })).max(4), light: z.array(z.object({ startTime: clock, endTime: clock })).max(4) })
          .nullable(),
        idempotencyKey
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ shape, idempotencyKey: key }) =>
      runWrite(ctx, "set_day_shape", key, async () => {
        if (shape) {
          const windows = [...shape.deep, ...shape.light].map((w) => ({ ...w, s: minutesFromTime(w.startTime), e: minutesFromTime(w.endTime) }));
          const bad = windows.find((w) => w.e <= w.s);
          if (bad) return fail(`${bad.startTime}–${bad.endTime} must end after it starts.`);
          const sorted = [...windows].sort((a, b) => a.s - b.s);
          const overlap = sorted.find((w, i) => i > 0 && w.s < sorted[i - 1].e);
          if (overlap) return fail(`${overlap.startTime}–${overlap.endTime} overlaps another window.`);
          if (shape.deep.length === 0 && shape.light.length === 0) return fail("Give at least one window, or pass null to clear the shape.");
        }
        const before = (await ctx.settings()).dayShape ?? null;
        await userCol(ctx.uid, "meta").doc("settings").set({ dayShape: shape ?? FieldValue.delete(), updatedAt: new Date().toISOString() }, { merge: true });
        ctx.meter.writes += 1;
        return {
          result: { dayShape: shape ?? "cleared: work goes anywhere in the working window", note: "Applies to weekly planning from now on and to Up next immediately. Blocks already placed aren't moved." },
          changes: [{ targetType: "settings", targetId: "dayShape", title: "Day shape", before: { dayShape: before }, after: { dayShape: shape } }]
        };
      })
  );
}
