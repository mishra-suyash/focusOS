export type TaskStatus = "todo" | "in_progress" | "done";
export type Priority = "low" | "medium" | "high";
export type Category = "research" | "coding" | "reading" | "writing" | "admin" | "personal";
/** A course's four weekly-planning buckets (lib/courses.ts's `bucketWeeklyTarget`) — a different axis from `Category`. */
export type TaskBucket = "goal" | "assignment" | "backlog" | "revision";
export type TimerMode = "work" | "short_break" | "long_break";
export type ScheduleSlotType = "deep_work" | "reading" | "meal" | "free" | "admin" | "break" | "commute" | "sleep" | "gym" | "class" | "custom" | "external" | "meeting";
export type ScheduleSlotStatus = "upcoming" | "active" | "completed" | "skipped";
export type CourseStatus = "active" | "completed" | "dropped";
export type TermKind = "semester" | "break" | "none" | "degree";
export type ClassAttendance = "attended" | "missed" | "cancelled" | "self_study";
export type TopicStatus = "active" | "retired";
export type CheckpointType = "quiz" | "lab" | "assignment" | "midsem" | "endsem" | "presentation" | "other";
export type CheckpointStatus = "upcoming" | "prepping" | "submitted" | "done" | "missed";
/** plan/17 §5.2 — one status per paper, agreed on by every surface (always read it through
 *  `derivePaperStatus`, lib/papers.ts — the stored copy is a cache for list rendering). `archived`
 *  is legacy only: nothing writes it any more, and `derivePaperStatus` reads an old archived paper
 *  as `shelved` or `dropped` from the Skim verdict that archived it (plan/17 §10). */
export type PaperStatus = "inbox" | "to_read" | "reading" | "read" | "shelved" | "dropped" | "archived";
export type AiProvider = "claude" | "gemini" | "ollama" | "fallback";
export type AiInsightSource = "manual" | "cron";
export type AiTaskId =
  | "course.splitTopics"
  | "plan.tomorrow"
  | "plan.generateDayTemplate"
  | "triage.actions"
  | "review.eod"
  | "paper.readingPlan"
  | "checkpoint.prepPlan"
  | "paper.passAssist"
  | "paper.layeredNotes"
  | "paper.highlightCandidates"
  | "group.synthesis"
  | "insight.daily";
export type AiTaskTier = "small" | "large";
export type AiJobStatus = "queued" | "running" | "partial" | "done" | "failed";
export type AlertSeverity = "critical" | "important" | "general";
export type AlertType =
  | "checkpoint.prep_overdue"
  | "checkpoint.prep_not_started"
  | "revision.backlog"
  | "load_index.low_streak"
  | "load_index.off_track"
  | "class.unlogged"
  | "paper.stale"
  | "goal.milestone_overdue"
  | "task.external_due";
export type RevisionKind = "topic" | "paper" | "paperGroup" | "checkpoint";
export type RevisionGrade = "again" | "hard" | "good" | "easy";
export type LoadIndexBand = "behind" | "light" | "on_track" | "ahead" | "overrun";
export type GoalKind = "survey" | "method" | "baseline" | "related-work" | "reproduce" | "critique";
export type PassStatus = "not_started" | "in_progress" | "done" | "skipped";
/** plan/17 §5.2 — `done` is "Skim was enough": the paper is finished at pass 1. */
export type Pass1Verdict = "continue" | "park" | "drop" | "done";
export type Pass1VerdictReason = "not-interested" | "insufficient-background" | "invalid-assumptions" | "outside-area-but-relevant-later" | "proceeding";
export type Pass2Outcome = "grasped" | "set-aside" | "return-later" | "persevere";
export type PaperNoteKind = "quote" | "idea" | "question" | "critique" | "todo";
export type PaperGroupKind = "cluster" | "survey";

export type UserRole = "owner" | "admin" | "member" | "disabled";
export type UserStatus = "active" | "invited" | "disabled";

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  /** Which tiers/{tierId} doc governs this user's limits and allowed AI models. Unset = the tier marked isDefault, or hardcoded fallbacks if no tiers exist at all. */
  tierId?: string;
  /** Mirror of the Firebase custom claim — display/query data only, never the authorization source. Unset on pre-Phase-4.5 accounts, treated as "member". */
  role?: UserRole;
  status?: UserStatus;
  aiEnabled?: boolean;
  /** Per-user override on top of the assigned tier's limits.aiMonthlyBudgetUsd/blobQuotaMb — re-copied whenever the tier assignment changes. */
  monthlyBudgetUsd?: number;
  blobQuotaMb?: number;
  lastSeenAt?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TierLimits {
  maxRevisionsPerDay: number;
  maxRevisionMinutesPerDay: number;
  aiMonthlyBudgetUsd: number;
  blobQuotaMb: number;
}

/**
 * users/{uid}/... limits and AI-model access, admin-managed and dynamic — an
 * admin can create and delete tiers freely (this is not a hardcoded enum).
 * Lives at the top-level `tiers/{tierId}`, not nested under a user, since one
 * tier is shared by every user assigned to it. Writable only via the Admin
 * SDK (scripts today; the admin panel's API routes in Phase 4.5) — client
 * code only ever reads tiers, never writes them.
 */
export interface Tier {
  id: string;
  name: string;
  description?: string;
  /** Assigned to a user with no explicit tierId. Exactly one tier should hold this at a time. */
  isDefault: boolean;
  limits: TierLimits;
  /** Subset of AI providers this tier's users may call. An empty array means "no AI access on this tier." */
  allowedModels: AiProvider[];
  createdAt: string;
  updatedAt: string;
  updatedBy?: string;
}

export type NewTier = Omit<Tier, "id" | "createdAt" | "updatedAt">;

/** users/{uid}/aiRuns/{runId} — an audit entry for every AI call the provider chain attempts, success or failure. */
export interface AiRun {
  id: string;
  task: AiTaskId;
  provider: AiProvider;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  latencyMs: number;
  ok: boolean;
  error?: string;
  at: string;
}

/** users/{uid}/aiJobs/{jobId} — a long-running (or simply job-tracked) AI task, polled/subscribed by the client. */
export interface AiJob {
  id: string;
  task: AiTaskId;
  refId?: string;
  status: AiJobStatus;
  steps: { name: string; status: AiJobStatus; output?: unknown }[];
  provider?: AiProvider;
  output?: unknown;
  error?: string;
  startedAt: string;
  updatedAt: string;
}

/** users/{uid}/alerts/{dedupeKey} — deduped, severity-tagged signals from lib/ai/triage.ts. */
export interface Alert {
  id: string;
  type: AlertType;
  severity: AlertSeverity;
  title: string;
  detail: string;
  refId?: string;
  dedupeKey: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
}

export interface Task {
  id: string;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: Priority;
  category: Category;
  dueDate?: string;
  estimatedPomodoros?: number;
  completedAt?: string;
  /** "external" (G6): a hard-deadline, non-study task (visa renewal, a form, a submission portal) — excluded from the Load Index's `required` term but still counts toward `actual` on completion. Unset/"internal" is every other task, unchanged. */
  kind?: "internal" | "external";
  /** Only meaningful with kind "external" and a dueDate — days-before-due to surface a reminder (e.g. [7, 2, 0]). */
  reminderLeadDays?: number[];
  /** Plan §11.2 F5 — the status a task had right before it was last marked "done", so unchecking can restore it instead of always landing on "todo". */
  previousStatus?: TaskStatus;
  /** Which course this task belongs to (plan `10.FocusOS-v2-Connected-Flow-Plan.md` §3.1). Only meaningful when the "courses" module is on; absent = unlinked, same as every task before this field existed. */
  courseId?: string;
  /** Set only on a task materialized from a RecurringTaskTemplate (§4) — points back at it. Absent = an ordinary, hand-created task, the common case, unchanged. A generated instance is immutable-after-creation (§4.3): editing it is always just editing that one task by hand. */
  seriesId?: string;
  /** Only meaningful with a `courseId` — which of the course's four weekly buckets (lib/courses.ts's `bucketWeeklyTarget`) this task counts against. Absent = unbucketed, same as every task before this field existed. */
  bucket?: TaskBucket;
  /** Count of completed work-mode focus sessions linked to this task via PomodoroSession.taskId (components/focus-session-provider.tsx). "Sessions left" is always derived as estimatedPomodoros - completedPomodoros, never stored. */
  completedPomodoros?: number;
  /** plan/15 §5.3 — 0 (Sun) – 6 (Sat), same convention as `RoutineBlock.daysOfWeek`. Only meaningful
   *  for an undated backlog task (no `dueDate`, or a past one) offered in `/plan/week` Step 4: when
   *  set, its proposed block(s) are spread across the days leading up to that weekday within the
   *  week being planned, the same lead-time pattern checkpoint prep already uses, instead of landing
   *  wherever the general placement search finds room. Absent = today's floating behavior, unchanged. */
  weeklyTargetDay?: number;
  /** plan/16 §5.1 — longest single sitting this task may be scheduled in, minutes. Absent =
   *  `UserSettings.maxChunkMinutes`, itself defaulting to `DEFAULT_MAX_CHUNK_MINUTES` (50,
   *  lib/timeline.ts). Set per-task only to override; a task that genuinely must happen in one
   *  sitting sets `splittable: false` instead. */
  maxChunkMinutes?: number;
  /** plan/16 §5.1 — false = never split, place as one block or not at all (a fixed-time meeting,
   *  an exam sitting, a lab). Absent/true = split whenever the work exceeds the maximum sitting.
   *  Always implied false when `fixedTime` is set. */
  splittable?: boolean;
  /** plan/16 §5.1/§2.1 — the clock time this task must happen at, if any. Closes the hole where
   *  `RecurringTaskTemplate.time` had nowhere to land, so `taskFromTemplate`
   *  (lib/admin-recurring-tasks.ts) silently dropped it and a fixed 14:00–15:00 TA meeting
   *  materialized as a generic 25-minute block placed wherever the search found room. When set,
   *  the planner hard-pins the block to this time and never splits it. */
  fixedTime?: { startTime: string; endTime: string; location?: string };
  /** plan/21 F2 — the last day this task is still worth doing (a soft suggestion's shelf life). After
   *  it, an unfinished task reads "expired" (`taskState`, lib/tasks.ts): never overdue, never offered
   *  for planning, out of every open list. Derived from the date, never written back as a status. A
   *  hard deadline is a `dueDate`, not this. */
  expiresOn?: string;
  /** plan/21 F2 — set when the task was let go without being done (`dismiss_task`): out of every open
   *  list like a done task, but not counted as done. Cleared by reopening. `status` is left as it was. */
  dismissedAt?: string;
  dismissReason?: string;
  /** plan/21 F5 — what finished looks like ("CSV of 3 runs × 10 turns"). */
  doneWhen?: string;
  /** plan/21 F5 — what finishing produced (a note or a link), given when it's completed. */
  outcome?: string;
  /** plan/23 §5 (B4) — a structured artifact (file, commit, link, number). `outcome` above is the older free-text one; `implArtifacts` counts both. */
  artifact?: SessionOutcome;
  /** plan/23 §7.3 — which part of life this task belongs to. Absent = unassigned. */
  area?: LifeArea;
  /** plan/21 F3 — who created it. Absent = the person. Set at creation and never changed. */
  source?: ItemSource;
  createdAt: string;
  updatedAt: string;
}

/** plan/21 F3 — who created a task, block or proposal. Absent everywhere means the person. */
export type ItemSource = "user" | "butler";

/**
 * plan/21 F1 — a block suggested for a day but not on its plan: `users/{uid}/blockProposals/{id}`.
 * Kept out of `dailySchedules` on purpose: nothing that reads a day's slots (the day score, Workload,
 * catch-up hours, the calendar push, the planner's minute accounting, the wrap-up, Up next) can see
 * it, and proposing for a date never creates that date's schedule document (Start day only applies
 * the default template to a date that has none). Accepting copies `slot` onto the day with the
 * proposal's id as its slot id. A pending proposal whose time has passed reads "declined"
 * (`proposalState`, lib/proposals.ts); nothing deletes it, so it stays as history.
 */
export interface BlockProposal {
  id: string;
  dateKey: string;
  slot: ScheduleSlot;
  reason: string;
  source: ItemSource;
  status: "pending" | "accepted" | "declined";
  /** Why it was declined, when someone said (dismiss_block's reason). */
  declineReason?: string;
  decidedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * plan/23 §1.1 — what kind of work a block or a logged session was. `null`/absent = unclassified,
 * counted exactly as before the field existed. PhD focus is impl + code + lit + course + ta + admin;
 * meeting, degree, fitness, personal and tooling are reported apart and never count as focus.
 */
export type Track = "impl" | "code" | "lit" | "course" | "ta" | "admin" | "meeting" | "degree" | "fitness" | "personal" | "tooling";
/** Who decided the track: the person (never overwritten), the objective the block serves, or a default rule. */
export type TrackSource = "rule" | "user" | "objective";

export interface PomodoroSession {
  id: string;
  label: string;
  category: Category;
  mode: TimerMode;
  minutes: number;
  completedAt: string;
  /** The day it counts for, fixed when it's logged (`sessionDayKey`). Absent on older sessions. */
  dayKey?: string;
  /** The date of `slotId`'s schedule document (`sessionSlotDayKey`). Absent on older sessions. */
  slotDateKey?: string;
  cycle: number;
  taskId?: string;
  slotId?: string;
  productivityRating?: number;
  comment?: string;
  /** Set when this session was a paper-reading pass timer (category "reading"). */
  paperId?: string;
  passNo?: 1 | 2 | 3;
  /** plan/17 §5.3 — a "Find a paper" sitting: reading time spent choosing what to read. Counts
   *  toward the reading habit, capped at one per week for the streak (§13 Q8). */
  findPaper?: boolean;
  /** Copied from the block/task this session was started against, at finalize time (plan/14 §6.2,
   *  §6.4) — the field that turns `completedMinutesThisWeek` from an estimate into a measurement. */
  courseId?: string;
  bucket?: TaskBucket;
  /** plan/23 §1.1 — copied from the block when the session starts; `set_session_track` / the backfill set it otherwise. */
  track?: Track;
  trackSource?: TrackSource;
  /** plan/23 §5 (B4) — what an IMPL or CODE session produced; counts as an implementation artifact. */
  outcome?: SessionOutcome;
  /** plan/23 §5 — the one-line finding asked for when a code block's timer ends. */
  finding?: string;
  /** The code module this session read (plan/23 §5), copied from the block's codebase objective. */
  codebaseId?: string;
  moduleId?: string;
}

/**
 * plan/16 §4/§5.2 — what a block is FOR, in a form that survives being accepted onto a day.
 * Widens `ProposedSlot`'s existing `refType`/`refId` pair (lib/weekplan.ts) with the two cases it
 * never covered (a paper, a goal milestone) and — unlike before, where `acceptProposals` dropped
 * both on the floor — is actually copied onto the slot. `ScheduleSlot.courseId`/`bucket` stay the
 * carriers for course work; this is for the objectives that aren't a course bucket, so nothing
 * here duplicates them.
 */
export type SlotObjectiveRef =
  | { kind: "checkpoint"; id: string }
  | { kind: "paper"; id: string; passNo?: 1 | 2 | 3 }
  | { kind: "goal"; id: string; milestoneId?: string }
  | { kind: "revisionQueue" }
  /** plan/17 §5.1 — an *open* reading sitting: the time is planned, the paper is chosen when it starts. */
  | { kind: "readingHabit" }
  /** plan/23 §1.2 — prep for, or the meeting itself. Needs the guideMeetings module on to be created. */
  | { kind: "meeting"; id: string }
  /** plan/23 §1.2 — work that addresses a guide feedback item. Needs guideMeetings on to be created. */
  | { kind: "feedback"; id: string }
  /** plan/23 §1.2 — a code-reading sitting on a codebase, optionally one module of it. */
  | { kind: "codebase"; id: string; moduleId?: string }
  /** plan/23 §1.2 — a gym block's workout, from OpenGym's plan (`routineRef` "opengym:<routineId>"). */
  | { kind: "workout"; routineRef: string; routineName?: string }
  /** plan/23 §1.2 — a degree/admin task sitting. */
  | { kind: "lifeTask"; id: string };

export interface ScheduleSlot {
  id: string;
  title: string;
  type: ScheduleSlotType;
  startTime: string;
  endTime: string;
  assignedTaskIds?: string[];
  note?: string;
  status: ScheduleSlotStatus;
  color?: string;
  /** Set on a class block or a materialized routine block (see `RoutineBlock`) — undraggable, unresizable, and undeletable in the timeline editor. Never set by hand; `type === "class"` alone already implies this for class blocks (`isLockedSlot`, lib/schedule.ts), so this field only actually needs to be `true` for routine-derived slots. */
  locked?: boolean;
  /** plan/11.FocusOS-v2-Google-Calendar-Sync-Plan.md §4.4/§7 — set only on a slot imported from an
   * external Google Calendar event (`type` is then always `"external"`, also always locked): that
   * event's id, so a later sync finds-and-updates or removes this exact slot instead of creating a
   * duplicate. Absent on every FocusOS-authored slot. */
  sourceGoogleEventId?: string;
  /** Which course this block belongs to (plan/14 §4). Set by `courseSlotsForDate` on a class block
   *  and copied onto a task-derived block by `createTaskBlock`. Absent on every block that isn't
   *  course work — what lets a focus session started inside the block credit the course without
   *  matching on the title string. */
  courseId?: string;
  /** Which of the course's four weekly planning buckets this block counts against. Only meaningful
   *  alongside `courseId`; absent on a class block (class time is not a planned bucket — see §6.3). */
  bucket?: TaskBucket;
  /** plan/16 §4/§5.2 — absent on every block that is only what its `type` says it is. */
  objectiveRef?: SlotObjectiveRef;
  /** plan/16 §5.1 — this block is one sitting of a larger piece of work. `groupId` is shared by
   *  every sibling sitting of the same split (a fresh uuid minted per split, not derived from the
   *  work's id, so re-splitting the same task in a later week produces a distinct set instead of
   *  colliding with the old one). `index`/`total` are 1-based and exist for display and ordering
   *  only — never as the source of progress, which is always derived from real logged minutes
   *  (`remainingMinutes`, lib/tracking.ts). Absent = an ordinary single block, unchanged. */
  chunk?: { groupId: string; index: number; total: number };
  /** plan/16 §5.1 — minutes this sitting was *planned* to contribute, as distinct from
   *  `endTime - startTime`. Never more than the block is long: every save clamps it
   *  (`fitPlannedMinutes`) and every reader takes the smaller of the two (`sittingPlannedMinutes`),
   *  so a shortened sitting is scored against what fits. The week planner measures real duration
   *  (`plannedMinutesThisWeek`), not this. Absent = fall back to the block's own duration. */
  plannedMinutes?: number;
  /** This block needs no focus: a haircut, an errand, a dentist. Work that produces output and is
   *  cognitive is the default (absent); `true` takes the block out of the focus machinery: no focus
   *  timer is started from it, it is not a scored sitting (so Workload, catch-up hours, the day score,
   *  the wrap-up and the on-track streak ignore it), and the sitting bounds don't apply to it. Stored
   *  as `true` or absent, never `false` (`withFocus`, lib/schedule.ts). */
  noFocus?: true;
  /** A soft block: time that is held but not yet certain (a meeting "probably afternoon, TBC"). It
   *  never blocks anything else: overlaps with it are allowed (`validateSlots`), planning and free-time
   *  counts ignore it (`placeInWindow`, `coveredMinutesInWindow`), and the editor lets blocks land on
   *  it. Clear it once the time is confirmed. */
  /** plan/23 §6 — the OpenGym workout this gym block was matched to. */
  workoutId?: string;
  /** plan/23 §10 (A1) — why a planned block didn't happen, asked in the wrap-up. */
  missReason?: { reason: "sick" | "tired" | "overran" | "unplanned" | "other"; note?: string; at: string };
  tentative?: boolean;
  /** A one-off meeting (`type: "meeting"`): who's in it and, while its time isn't fixed, the part of
   *  the day it's expected in. Not a scored sitting: nobody runs a focus timer through a meeting. */
  meeting?: { attendees?: string[]; window?: "morning" | "afternoon" | "evening"; agenda?: string[]; actionItems?: string[] };
  /** plan/20 §3 — set with `status: "skipped"` when the block's work was moved to another time
   *  (`reschedule_block`). The copy carries the work, so the original leaves the day score, Workload's
   *  required minutes, the planner's minute accounting and the calendar push. A plain skip has no
   *  `rescheduledTo` and still counts against the day score. */
  rescheduledTo?: { dateKey: string; slotId: string };
  /** plan/21 F3 — who placed it. Absent = the person (or the planner acting for them). */
  source?: ItemSource;
  /** plan/21 F8 — the person's own answer in the wrap-up: did this block's work get done? Asked of
   *  Butler's blocks, so Butler reads an explicit answer instead of inferring it from focus minutes. */
  selfReport?: { outcome: "done" | "partly" | "not_done"; at: string };
  /** plan/17 §7.3 — this sitting's time was set by hand (a drag or typed time in weekly planning)
   *  before it was accepted. "Keep my moves" re-offers it at the same time when a replan releases it. */
  placedByUser?: boolean;
  /** plan/23 §1.1 — what kind of work this block is. Absent = unclassified. A session started in the
   *  block inherits it; changing it re-tags that block's sessions on that date. */
  track?: Track;
  trackSource?: TrackSource;
}

/** plan/17 §5.1/§6.1 — a weekly reading habit: sittings × minutes, with soft placement preferences. */
export interface ReadingHabit {
  sittings: number;
  minutes: number;
  /** 0 (Sun) – 6 (Sat). Absent = any working day. */
  preferredDays?: number[];
  timeOfDay?: "morning" | "afternoon" | "evening";
}

/**
 * plan/07.FocusOS-v2-Routine-Blocks-and-AI-Templates.md §2 — a recurring personal-time anchor
 * (Sleep, a meal, Gym, or a custom one) configured once in Settings rather than re-typed into
 * every template. `lib/routine.ts`'s `routineSlotsForDate` turns the enabled ones into locked
 * `ScheduleSlot`s for a given date.
 */
export interface RoutineBlock {
  id: string;
  label: string;
  type: ScheduleSlotType;
  startTime: string;
  /** Blocks materialized from this routine need no focus (`ScheduleSlot.noFocus`): a daily haircut-style errand. */
  noFocus?: true;
  /** May be <= `startTime`, meaning this block crosses midnight (e.g. Sleep 23:00→07:00) — see `routineSlotsForDate`'s own doc comment for how that materializes. */
  endTime: string;
  enabled: boolean;
  /** 0 (Sun) – 6 (Sat); absent = every day. */
  daysOfWeek?: number[];
}

export interface DayTemplate {
  id: string;
  name: string;
  description?: string;
  isDefault?: boolean;
  slots: ScheduleSlot[];
  /** 'builtin:<id>' | 'org:<id>' — set when this template was materialized from a catalog entry (U1: builtin only). Absent = a template the user built from scratch. */
  sourceTemplateId?: string;
  /** The catalog entry's version at copy time, so a later catalog change can offer "Update available" without touching this copy. */
  sourceVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface DailySchedule {
  id: string;
  dateKey: string;
  templateId?: string;
  slots: ScheduleSlot[];
  createdAt: string;
  updatedAt: string;
}

export interface WeeklyReview {
  id: string;
  weekStart: string;
  wins: string;
  missedGoals: string;
  blockers: string;
  nextWeekPriorities: string;
  averageFocusRating: number;
  /** plan/14 §4/§5.5 — the forward half of the document: what was committed for `weekStart`'s own
   *  week. `weeklyReviews/{weekStart}` is already keyed by the Monday of its week, so the plan for a
   *  week and the review of it belong on one document. `saveWeeklyReview` writes with `merge: true`,
   *  so saving the review fields above never clobbers this and vice versa. */
  plan?: WeekPlan;
  updatedAt: string;
}

/**
 * plan/14 §4/§5 — `/plan/week`'s Step 3 (targets) through Step 5 (commit) written onto one week's
 * `WeeklyReview`. `targets` is a snapshot taken at commit time (plan/13 §13 decision: kept separate
 * from the live `Course.targetMinutesPerWeek`/`weeklyTargets`, so editing a course's hours in a later
 * week never silently rewrites what an earlier week appears to have targeted). `proposedBlocks` is an
 * array field — a Firestore `merge: true` write replaces it wholesale, so a caller must always send
 * the complete list, never a delta. `blockDecisions` is a map and merges per-key, the same
 * `EveningRollup.slotDecisions` pattern, so a re-opened planner never re-offers a handled proposal.
 */
export interface WeekPlan {
  targets: { courseId: string; bucket: TaskBucket; minutes: number }[];
  /** Capacity numbers as computed at commit time (§5.3) — kept so a later Look back can compare plan to reality. */
  capacity: { freeMinutes: number; committedMinutes: number };
  proposedBlocks: (ProposedSlot & { dateKey: string; courseId?: string; bucket?: TaskBucket })[];
  /**
   * plan/16 — minutes the user has said no to this week, per candidate *family* (`revision:<courseId>`,
   * `checkpoint:<id>`, `paper:<id>`, `revisionQueue`, `task:<id>`).
   *
   * Replaces `blockDecisions` as the thing that makes a dismissal stick. A dismissal could not be a
   * per-candidate flag: what a bucket offers is derived from `target - alreadyPlanned - dismissed`,
   * so the candidate list is regenerated at a different length every time anything changes, and a
   * flag keyed to a position in it silently re-targeted — accepting two of four sittings could leave
   * the planner showing nothing with half the target unplanned. Minutes are the unit the accounting
   * is already in, so a dismissal survives the list being rebuilt at any length.
   *
   * Accepting needs no counterpart here: an accepted proposal becomes a real `ScheduleSlot` on a day,
   * and that slot *is* the record. `blockDecisions` is kept for reading older plans.
   */
  dismissedMinutes?: Record<string, number>;
  blockDecisions?: Record<string, ProposalDecision>;
  completedAt?: string;
  /** plan/17 §6.1 — this week's reading habit, snapshotted at commit like `targets`. */
  readingTarget?: ReadingHabit;
  /** plan/17 §7.6 — one entry per accepted replan, so the current `proposedBlocks` can explain how
   *  it got there. */
  revisions?: { at: string; reason: "manual" | "missed" | "dayOff"; released: number; placed: number; keptMoves: number }[];
  /** Set when the week was committed from Claude (`commit_week`) rather than in /plan/week. */
  committedFrom?: "chat";
  /** What was on the calendar when the week was committed: blocks Claude placed are real sittings on
   *  their days (the record an accepted proposal also becomes), so a commit from chat records them
   *  here rather than as `proposedBlocks`, which the planner would offer again. */
  placedAtCommit?: { sittings: number; minutes: number; byDay: Record<string, number> };
}

export interface CourseSession {
  id: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  location?: string;
}

export interface Term {
  id: string;
  name: string;
  kind: TermKind;
  startDate: string;
  endDate: string;
  createdAt: string;
  updatedAt: string;
}

export interface Course {
  id: string;
  termId?: string;
  name: string;
  code?: string;
  instructor?: string;
  color?: string;
  /** @deprecated free-text term label from Phase 0, kept for old records; use termId. */
  term?: string;
  status: CourseStatus;
  /** Bounds the course is actually meeting; defaults to the term's dates when unset. */
  startDate?: string;
  endDate?: string;
  targetMinutesPerWeek?: number;
  /** plan/16 §5.4, settling §8 Q8 — whether this course's `targetMinutesPerWeek` may turn itself
   *  into recurring "Revise <course>" tasks that land on days without anyone choosing a time.
   *
   *  Off is the default for a new course, which is the behavior change: that passive path is
   *  precisely the "course things appearing on the timeline nobody chose" this plan is about, and
   *  with weekly planning able to place revision deliberately (§5.3) it is no longer the only way
   *  the target becomes real work. The target itself keeps its real job either way — it is
   *  `bucketWeeklyTarget`'s "revision" input and therefore drives the weekly planner's proposals.
   *
   *  Absent is read as off for a course with no auto template, and as *on* for one that already has
   *  one (`planRevisionTemplateSync`'s `!autoEnabled && !existing` rule): the plan's stronger
   *  option was to remove the mechanism outright, and the cost it named — a user who sets a target
   *  and never opens the planner gets zero revision work — is real. Existing courses keep working;
   *  new ones opt in. Nothing is ever deleted: turning it off pauses the template. */
  autoRevisionTasks?: boolean;
  /** The "assignment"/"backlog" weekly buckets (lib/courses.ts's `bucketWeeklyTarget`) — additive alongside `targetMinutesPerWeek`, which stays the "revision" bucket's target unchanged (still read by `planRevisionTemplateSync`/`courseTargetMinutesForDay`). The "goal" bucket has no stored target here — it's derived from linked Goals' own `targetHoursPerWeek`. */
  weeklyTargets?: { assignment?: number; backlog?: number };
  sessions: CourseSession[];
  createdAt: string;
  updatedAt: string;
}

export type RecurrenceCadence = "weekly" | "biweekly";

/**
 * A weekly/biweekly commitment (plan `10.FocusOS-v2-Connected-Flow-Plan.md` §3.2/§4) — a TA meeting,
 * office hours, or a problem set due every Friday — configured once and materialized into ordinary
 * `Task` docs (`Task.seriesId` pointing back here) on a rolling window, the same "compute a rule
 * into concrete records" pattern `RoutineBlock`/`CourseSession` already use for `ScheduleSlot`s.
 * Lives at users/{uid}/recurringTaskTemplates/{id}, a flat collection (not nested under the
 * course), so `Task.courseId`/`Paper.relatedCourseId` and this can all be queried the same way.
 */
export interface RecurringTaskTemplate {
  id: string;
  title: string;
  courseId?: string;
  category: Category;
  priority: Priority;
  estimatedPomodoros?: number;
  description?: string;
  cadence: RecurrenceCadence;
  /** 0 (Sun) – 6 (Sat), one or more — same convention as RoutineBlock.daysOfWeek and CourseSession.dayOfWeek. */
  daysOfWeek: number[];
  /** Required whenever cadence is "biweekly" (parity — odd/even calendar week — is computed relative to it); meaningless and left unset for "weekly". Set once at creation time (to that moment's date), so this is never left unset in practice for a biweekly template. */
  anchorDate?: string;
  /** Optional clock time. Plain due-dated tasks like "grade problem sets" leave this unset. */
  time?: { startTime: string; endTime: string; location?: string };
  active: boolean;
  /** Bounds, resolved and copied in at creation time from the linked course's own startDate/endDate (the same "copy the term's dates in" pattern `CourseForm`'s submit handler already uses). Left unset for an unlinked template, which then runs indefinitely until paused. */
  startDate?: string;
  endDate?: string;
  /** Set only for the one template `lib/recurring-tasks.ts`'s `planRevisionTemplateSync` creates and keeps in sync with a course's `targetMinutesPerWeek` — lets that sync find "the" auto revision template for a course without guessing from its title, and lets the UI treat it differently from a hand-added commitment (e.g. hide its delete button in favor of "clear the hours to stop it"). Unset on every manually-created template. */
  generatedFrom?: "courseRevisionTarget";
  /** Which of the course's four weekly planning buckets a task generated from this template should
   *  land in (plan/14 §4/L2). `planRevisionTemplateSync` sets this to "revision" on the auto
   *  template it creates; `taskFromTemplate` copies it onto every generated task so
   *  `tasksDueThisWeek`'s `bucket` filter can see it. Unset on a template with no bucket meaning. */
  bucket?: TaskBucket;
  createdAt: string;
  updatedAt: string;
}

export type NewRecurringTaskTemplate = Omit<RecurringTaskTemplate, "id" | "createdAt" | "updatedAt">;

/** One class session's log, doc id = yyyy-MM-dd, nested under courses/{courseId}/classLogs. */
export interface ClassLog {
  id: string;
  courseId: string;
  date: string;
  attendance: ClassAttendance;
  topicIds: string[];
  rawTopics?: string;
  understanding?: number;
  notes?: string;
  durationMin?: number;
  updatedAt: string;
}

/** Flat, cross-course — the unit future revision reviews (Phase 2). */
export interface Topic {
  id: string;
  courseId: string;
  title: string;
  firstSeenDate: string;
  classLogIds: string[];
  confidence: number;
  status: TopicStatus;
  revisionItemId?: string;
  createdAt: string;
  updatedAt: string;
}

/** A quiz/lab/assignment/exam, nested under courses/{courseId}/checkpoints. */
export interface Checkpoint {
  id: string;
  courseId: string;
  type: CheckpointType;
  title: string;
  dueAt: string;
  weightPct?: number;
  requiresPrep: boolean;
  prepLeadDays: number;
  prepEstimateMin: number;
  topicIds: string[];
  status: CheckpointStatus;
  result?: { score: number; max: number; notes?: string };
  /** AI-generated (checkpoint.prepPlan task) or its deterministic fallback — scope topics sorted by lowest confidence. */
  prepPlan?: string[];
  createdAt: string;
  updatedAt: string;
}

/** Flat — the unit of spaced-repetition review (Phase 2 revision engine). */
export interface RevisionItem {
  id: string;
  kind: RevisionKind;
  refId: string;
  courseId?: string;
  title: string;
  ladderIndex: number;
  dueDate: string;
  lastReviewedAt?: string;
  reps: number;
  lapses: number;
  suspended: boolean;
  retiredAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LoadIndexSnapshot {
  requiredMinutes: number;
  actualMinutes: number;
  value: number;
  band: LoadIndexBand;
  computedAt: string;
}

export interface Pass1Output {
  steps: { titleAbstractIntro: boolean; headings: boolean; conclusions: boolean; references: boolean };
  category?: string;
  context?: string;
  correctness?: string;
  contributions: string[];
  clarityRating?: number;
  clarityNote?: string;
  /** Feeds the paper-group survey workflow's computable shared-citations check. */
  referencesAlreadyRead: string[];
  verdict: Pass1Verdict;
  verdictReason: Pass1VerdictReason;
}

export interface Pass2Figure {
  ref: string;
  axesLabelled?: boolean;
  errorBars?: boolean;
  significanceOk?: boolean;
  note?: string;
}

export interface Pass2Output {
  keyPoints: string[];
  figures: Pass2Figure[];
  /** Feeds the paper-group survey workflow's computable shared-citations check. */
  unreadReferencesMarked: string[];
  /** The exit test — must be fillable by a reader who never opened the PDF. */
  summary: string;
  unclear: string[];
  outcome: Pass2Outcome;
  returnAfter?: { backgroundToRead: string[]; revisitOn: string };
}

export interface StructureRecall {
  recalled: string;
  actual: string[];
  selfGrade: number;
  at: string;
}

export interface Pass3Output {
  assumptionsChallenged: { statement: string; challenge: string }[];
  reImplementation?: string;
  wouldPresentDifferently?: string;
  strongPoints: string[];
  weakPoints: string[];
  implicitAssumptions: string[];
  missingCitations: string[];
  techniqueIssues: string[];
  futureWorkIdeas: string[];
  /** The completion gate: reconstruct the paper's structure from memory before this pass counts as done. */
  structureRecall?: StructureRecall;
}

export interface PassState {
  status: PassStatus;
  startedAt?: string;
  completedAt?: string;
  /** plan/17 §5.5 — a cached readout of the focus-session minutes logged against this pass
   *  (`passSessionMinutes`), written when the pass ends. Never wall-clock: a Read left open over a
   *  weekend used to record ~2,880 minutes here and feed it to `calibratedPassEstimate`. */
  minutes?: number;
  output?: Pass1Output | Pass2Output | Pass3Output;
  /** plan/17 §5.4 — where the end-of-sitting check-in says you got to, so the next sitting resumes there. */
  lastPage?: number;
}

export interface Paper {
  id: string;
  title: string;
  authors: string[];
  venue?: string;
  year?: number;
  link?: string;
  doi?: string;
  /** Optional attached PDF, uploaded via the files subsystem. Link-only papers have no fileId. */
  fileId?: string;
  /** Derived from pass completion — see lib/papers.ts. Kept on the doc for fast list rendering. */
  status: PaperStatus;
  priority: Priority;
  tags: string[];
  /** Required before pass1 may be started — see lib/papers.ts's startFirstPass gate. */
  goal?: string;
  goalKind?: GoalKind;
  /** AI-generated (paper.readingPlan task) or its deterministic fallback — a generic pass-by-pass checklist. */
  readingPlan?: string[];
  /** Cached Anthropic Files API id for this paper's PDF (Phase 5) — uploaded once, reused by every paper.layeredNotes/paper.highlightCandidates call so the bytes are never re-sent. Cleared if the attached fileId ever changes. */
  anthropicFileId?: string;
  /** AI-generated (paper.layeredNotes task, no fallback) — regenerating overwrites this field; aiRuns keeps the audit trail of prior generations. */
  layeredNotes?: LayeredNotes;
  pass1?: PassState;
  pass2?: PassState;
  pass3?: PassState;
  /** Derived 0/33/66/100 from pass completion — never set directly by a slider. */
  progress: number;
  groupIds: string[];
  revisionItemId?: string;
  relatedCourseId?: string;
  relatedTaskId?: string;
  /** plan/20 §4 — the Goal (`goals/{id}`) this paper's reading counts toward: its sittings and focus
   *  time count in that goal's weekly pace and come off the goal's share of Workload. Distinct from
   *  `goal`, which is the reading-goal text asked before a Skim. */
  goalId?: string;
  citationKey?: string;
  /** The reference the paper was captured from, when its title was pasted as a citation ("Marty et
   *  al. 2019, 'Snap: …' (SOSP)"). `title` keeps only the paper's own title (`splitCitation`). */
  citation?: string;
  readAt?: string;
  /** plan/15 §5.3 — 0 (Sun) – 6 (Sat), same convention as `Task.weeklyTargetDay`. Only meaningful
   *  for a paper offered as a stale-reading candidate in `/plan/week` Step 4: when set, its reading
   *  time is spread across the days leading up to that weekday, landing by it, instead of one
   *  floating 45-minute block placed wherever the general search finds room. */
  weeklyTargetDay?: number;
  /** plan/17 §5.1 — position in Up next (ISO time; earlier = sooner; reordering rewrites it).
   *  Absent = not queued. */
  queuedAt?: string;
  /** plan/17 §5.2 — the date (yyyy-MM-dd) a shelved paper comes back. `null` means "explicitly
   *  taken off the shelf", which is what stops a legacy archived/set-aside paper being re-derived as
   *  shelved; absent means "never touched by plan/17", where the legacy derivation applies. */
  shelvedUntil?: string | null;
  /** plan/17 §5.2 — set by "Drop" from any screen (not by a pass outcome, which derives it). */
  droppedAt?: string;
  /** plan/17 §5.6 — captured but not yet triaged (a pasted link, a harvested citation). Cleared by
   *  Queue / Shelve / Drop. A paper with any pass started is never in the inbox. */
  inbox?: boolean;
  /** plan/17 §8 — where the paper came from, so a harvested suggestion can say which paper cited it. */
  source?: { kind: "manual" | "link" | "citation" | "background"; fromPaperId?: string };
  /** plan/17 §5.2 — a pass redone after the paper came back off the shelf keeps its earlier attempt
   *  here rather than overwriting it. */
  previousPasses?: { passNo: 1 | 2 | 3; state: PassState }[];
  createdAt: string;
  updatedAt: string;
}

export type NotesLayer = "L1" | "L2" | "L3";
export type HighlightCategory = "claim" | "method" | "result" | "limitation" | "definition" | "weakness";

/**
 * The `paper.layeredNotes` task's output (plan §8.6), stored directly on
 * `Paper.layeredNotes` — designed to be re-fed to a model later as compact
 * context (`promptPack`) instead of re-uploading the PDF. `relatedInLibrary`
 * from the original spec was deliberately cut: no similarity/embedding search
 * exists in this codebase, and a naive title-guessing version would just be
 * unreliable noise.
 */
export interface LayeredNotes {
  version: number;
  generatedAt: string;
  provider: AiProvider;
  model?: string;
  L0: string;
  L1: { problem: string; contribution: string; result: string; whyItMattersToMe: string };
  L2: { method: string[]; datasets: string[]; metrics: string[]; baselines: string[]; ablations: string[]; assumptions: string[] };
  L3: { formulation: string; hyperparameters: string; failureModes: string[]; reproductionChecklist: string[] };
  citationsToRead: string[];
  openQuestions: string[];
  claimsToVerify: string[];
  sourceRefs: { quote: string; page: number; layer: NotesLayer }[];
  /** <=1200 tokens — what a future AI call about this paper should inject instead of the PDF. */
  promptPack: string;
}

/** The `paper.highlightCandidates` task's raw output, before matching against the rendered PDF text. */
export interface HighlightCandidate {
  quote: string;
  category: HighlightCategory;
  note: string;
  layer: NotesLayer;
}

/** A quad in unscaled PDF page-space (points, origin bottom-left) — resolution-independent, used both for on-screen overlay (via pdf.js's viewport transform) and pdf-lib export (which operates in the same space). */
export interface HighlightQuad {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * users/{uid}/papers/{paperId}/annotations/{annotationId} — the source of
 * truth for the PDF highlight overlay (plan §8.7 step 5): non-destructive,
 * editable, and independent of any specific render. An AI-sourced highlight
 * that failed to match the rendered text (`matched: false`) has no `page`/
 * `quads` and surfaces as a plain note in the sidebar instead of disappearing.
 */
export interface Annotation {
  id: string;
  page?: number;
  quads?: HighlightQuad[];
  quote: string;
  category: HighlightCategory;
  note?: string;
  layer?: NotesLayer;
  source: "ai" | "manual";
  matched: boolean;
  createdAt: string;
}

export type NewAnnotation = Omit<Annotation, "id" | "createdAt">;

/** papers/{paperId}/notes/{noteId}. */
export interface PaperNote {
  id: string;
  paperId: string;
  passNo?: 1 | 2 | 3;
  kind: PaperNoteKind;
  body: string;
  anchorPage?: number;
  anchorQuote?: string;
  createdAt: string;
}

export interface SurveyState {
  stage: number;
  seedPapers: string[];
  surveyFound?: string;
  topVenues: string[];
  proceedingsScanned: { venue: string; year: number; at: string }[];
  iterationsDone: number;
}

export interface PaperGroup {
  id: string;
  name: string;
  purpose?: string;
  kind: PaperGroupKind;
  paperIds: string[];
  revisionItemId?: string;
  survey?: SurveyState;
  lastSynthesis?: { text: string; at: string };
  createdAt: string;
  updatedAt: string;
}

/** users/{uid}/files/{fileId} — Vercel Blob metadata; the bytes never touch Firestore. */
export interface FileRef {
  id: string;
  url: string;
  pathname: string;
  bytes: number;
  contentType: string;
  linkedTo: { type: "paper"; id: string };
  uploadedAt: string;
}

/** A single day's workday-session (clock in/out + hydration/break counters). Embedded on `Day`. */
export interface DaySession {
  startedAt: string;
  endedAt?: string;
  hydrationCount: number;
  breaksTaken: number;
  lastHydrationAt?: string;
  lastBreakPromptAt?: string;
}

/** The daily review, embedded on `Day`. */
export interface DayReview {
  done?: string;
  blocked?: string;
  carryForward?: string;
  focusRating?: number;
  energyRating?: number;
  submittedAt?: string;
}

/** Deterministic, no AI involved (plan §10.1) — a computed readout, always available. Written for `date` at the start of that day, by the morning cron or on-demand. */
export interface MorningBrief {
  generatedAt: string;
  revisionsDue: number;
  checkpointsInWindow: { id: string; title: string; dueAt: string }[];
  /** plan/17 §9 — the papers pinned to today's reading sittings (with the slot they're pinned to),
   *  not "every paper whose status is reading", which included papers you'd set aside and missed the
   *  ones actually planned for today. */
  papersScheduled: { id: string; title: string; slotId?: string }[];
  /** plan/17 §9 — today's open reading sittings: time planned, paper picked when it starts. */
  openReadingSittings?: number;
  goalMilestonesThisWeek: { goalId: string; goalTitle: string; milestoneId: string; title: string; dueAt?: string }[];
  externalTasksInWindow: { id: string; title: string; dueDate: string }[];
  unresolvedCriticalAlerts: number;
  requiredMinutesTarget: number;
}

export interface ProposedTask {
  title: string;
  category: Category;
  estimatePomodoros: number;
  severity: AlertSeverity;
}

export interface ProposedSlot {
  title: string;
  type: ScheduleSlotType;
  startTime: string;
  endTime: string;
  refType?: "checkpoint" | "revision";
  refId?: string;
  /** plan/16 §5.2 — carried so a committed `WeekPlan.proposedBlocks` entry re-read on a later visit
   *  still knows what it was for, instead of degrading to a bare title the way it used to. */
  objectiveRef?: SlotObjectiveRef;
  chunk?: { groupId: string; index: number; total: number };
  plannedMinutes?: number;
  /** plan/16 §5.3 — the candidate's own stable key (`WeekProposalCandidate.key`), stored so a
   *  committed week's `blockDecisions` keep resolving against the same proposals when the plan is
   *  re-opened. Absent on anything written before `16`, which falls back to the array index. */
  key?: string;
}

export type ProposalDecision = "accepted" | "dismissed";

/**
 * Written for `date` at end of day, comparing that day's plan vs. actual (plan
 * §10.1). `summary`/`improvements` come from the `review.eod` AI task (with
 * its existing numeric fallback); `proposedTasks`/`proposedSlots` are always
 * built deterministically (the same due-date-sorted logic `plan.tomorrow`'s
 * fallback already uses) so what's actually accept-able never depends on an
 * AI call succeeding — "no feature is AI-only" extends to the daily loop too.
 * Nothing here is ever auto-applied; `taskDecisions`/`slotDecisions` track
 * what you've already accepted/dismissed by array index, keyed as strings,
 * so re-opening the page doesn't re-offer a proposal you already acted on.
 */
export interface EveningRollup {
  generatedAt: string;
  provider: AiProvider;
  degraded?: boolean;
  summary: string;
  improvements: { text: string; severity: AlertSeverity }[];
  proposedTasks: ProposedTask[];
  proposedSlots: ProposedSlot[];
  unloggedClasses: string[];
  taskDecisions?: Record<string, ProposalDecision>;
  slotDecisions?: Record<string, ProposalDecision>;
}

/**
 * The merged per-day document (doc id = yyyy-MM-dd). Replaces the old separate
 * dailyPlans / dailyNotes / dailyReviews / workdaySessions collections so one
 * day view costs one Firestore read instead of four.
 */
export interface Day {
  id: string;
  date: string;
  session?: DaySession;
  pinnedTaskIds: string[];
  scratchpad?: string;
  /** plan/23 §7.1 (A2) — the morning check-in. The evening `review` stays as it was. */
  checkin?: Checkin;
  review?: DayReview;
  loadIndex?: LoadIndexSnapshot;
  brief?: MorningBrief;
  /** plan/21 F7 — a written brief for the day (Markdown), set from chat (`set_day_brief`) and shown on
   *  Today. Separate from `brief`, which is the morning cron's structured summary. */
  dayBrief?: { markdown: string; source: ItemSource; updatedAt: string };
  rollup?: EveningRollup;
  /** plan/15 §4 — this date is a day off, marked in advance or reported after the fact. Absent
   *  (the default, same convention every other optional `Day` field uses) means an ordinary day.
   *  Read by the weekly planner (excluded from placement and from the capacity meter's `free` term
   *  for that date), Workload (`computeRequiredMinutes` returns 0), Up next, and Start day. */
  dayOff?: {
    reason?: string;
    /** Distinguishes "marked in advance" from "reported after the fact" only for display (Look
     *  back's "Days off" stat) — both work identically everywhere else. */
    markedAt: string;
  };
  /** Set by close-day when it writes the day's final record, so a later run leaves that record alone. */
  closedAt?: string;
  /** plan/16 §5.6 — the day's score snapshot, written at the same points `loadIndex` already is
   *  (End day, the evening rollup cron) and for the same reason: a historical record that must not
   *  silently change when a later edit changes what "today" would compute to. Every field is
   *  derived from data already stored elsewhere (`computeDayScore`, lib/gamify.ts) — nothing here
   *  is the source of truth for anything, and a missing snapshot is simply recomputed for display.
   *  `score` is null for a day with nothing planned and for a day off: an unplanned day is not a
   *  failed one, the same distinction plan/15 §5.1 drew for `computeRequiredMinutes`. */
  game?: {
    score: number | null;
    sittingsClosed: number;
    sittingsPlanned: number;
    minutesLogged: number;
    minutesPlanned: number;
    computedAt: string;
  };
  updatedAt: string;
}

export type GoalHorizon = "week" | "term" | "break" | "year" | "phd";
/** `proposed` (plan/23 §7.3): Butler suggested it; it counts for nothing until the person accepts. */
export type GoalStatus = "active" | "paused" | "achieved" | "dropped" | "proposed";
/** plan/23 §7.3 — which part of life a task or goal belongs to. */
export type LifeArea = "research" | "academics" | "fitness" | "degree" | "personal" | "admin";
export type ReviewCadence = "weekly" | "monthly";

export interface GoalMilestone {
  id: string;
  title: string;
  dueAt?: string;
  done: boolean;
}

/**
 * The long-horizon layer that survives term boundaries (plan §11.1). A goal
 * with `horizon: "break"` and a `termId` pointing at a break term only
 * contributes to the Load Index during that term — see `lib/goals.ts`.
 */
export interface Goal {
  id: string;
  title: string;
  horizon: GoalHorizon;
  termId?: string;
  why?: string;
  definitionOfDone: string;
  milestones: GoalMilestone[];
  linked: {
    /** The one relationship actually surfaced in the UI (`/goals`'s course-link checkboxes) and read back (the course card's "Linked goals" list — plan `10.FocusOS-v2-Connected-Flow-Plan.md` §5.1). */
    courseIds: string[];
    /** @deprecated Never had UI, never read anywhere. Once Task/Paper carry `courseId`/`relatedCourseId`, "papers/tasks for this goal" is already answerable transitively via the goal's linked courses — a second direct link would just be two sources of truth to keep in sync by hand. Left in the type only so existing empty-array documents don't need a migration; do not add UI for this. */
    paperIds: string[];
    /** @deprecated see paperIds. */
    taskIds: string[];
    /** @deprecated see paperIds. Sub-goal nesting is a real idea but a separate one from that plan's pass. */
    goalIds: string[];
  };
  targetHoursPerWeek?: number;
  /** plan/23 §7.3 (A4) — absent on every goal before areas existed. */
  area?: LifeArea;
  kind?: "long" | "short";
  parentGoalId?: string;
  targetDate?: string;
  doneWhen?: string;
  source?: ItemSource;
  status: GoalStatus;
  reviewCadence: ReviewCadence;
  lastReviewedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type NewGoal = Omit<Goal, "id" | "createdAt" | "updatedAt">;

export interface AiInsight {
  id: string;
  date: string;
  provider: AiProvider;
  summary: string;
  suggestions: string[];
  generatedAt: string;
  source: AiInsightSource;
  /** True when every real provider failed/was unavailable and this is the rule-based fallback. */
  degraded?: boolean;
}

export type PackId = "coursework" | "research" | "writing" | "everything" | "core";
export type OnboardingStatus = "pending" | "in_progress" | "done" | "skipped";
export type TimerPresetId = "classic" | "extended" | "short" | "custom";

/** Per-user preferences synced across devices (theme, reminder intervals). Doc id = "settings". */
export interface UserSettings {
  theme?: "light" | "dark";
  hydrationMinutes: number;
  breakMinutes: number;
  /** Template applied by "Start day" when no term is active or the active term is a break. */
  breakTemplateId?: string;
  maxRevisionsPerDay?: number;
  maxRevisionMinutesPerDay?: number;
  /** Focus timer lengths, minutes. Unset = the classic 25/5/15 defaults. */
  workMinutes?: number;
  shortBreakMinutes?: number;
  longBreakMinutes?: number;
  timerPresetId?: TimerPresetId;
  /** Which starter pack this account is on (plan §8.1). Absent = derived as "everything" for pre-onboarding accounts by the migration script. */
  packId?: PackId;
  /** Present = a custom module selection overriding the pack's defaults; absent = derived from packId. */
  enabledModules?: string[];
  /** plan/23 — default-on modules (`FeatureModule.defaultOn`) the person turned off. A default-on module
   *  is on unless named here, so accounts with an explicit `enabledModules` list still get it. */
  modulesOff?: string[];
  /** plan/23 §3 — the Coach tab's settings. */
  coach?: CoachSettings;
  /** The last module switch made over MCP (`set_module_enabled`), so every open tab can say so once. */
  moduleChange?: { key: string; enabled: boolean; by: ItemSource; at: string };
  /** plan/23 §4.4 — the first-enable backfill offer was answered (taken or declined); it isn't offered again. */
  guideBackfill?: { resolvedAt: string; created: number };
  onboarding?: {
    status: OnboardingStatus;
    step?: number;
    completedAt?: string;
    checklistDismissed?: boolean;
  };
  /** 'HH:mm' — used to shift built-in/day templates via shiftTemplateSlots. */
  dayStartTime?: string;
  dashboardWidgets?: string[];
  /** Rows shown in the floating focus widget (Document Picture-in-Picture) — see `lib/floating-widget.ts`. Same "absent = defaults, explicit list always wins" convention as `dashboardWidgets`. */
  floatingWidgetItems?: string[];
  /** Nudge keys (plan §11.1) that have been shown and dismissed — never shown again. */
  dismissedHints?: string[];
  /** The contextual nudge currently "locked in" for `shownDate` (plan §11.1: "one new per day") —
   * dismissing it adds its key to `dismissedHints` but leaves this in place so a different nudge
   * can't appear until the next day, even if more than one currently qualifies. */
  activeNudge?: { key: string; shownDate: string };
  /** One-time "We renamed a few things" notice (plan §10.2) has been shown and dismissed. */
  vocabularyRenameSeen?: boolean;
  /** Absent = `DEFAULT_ROUTINE_BLOCKS` (lib/routine.ts) — nothing is written here until the user actually edits something on `/settings/routine`, matching every other settings default in this interface. */
  routineBlocks?: RoutineBlock[];
  /** IANA name (e.g. "Asia/Kolkata"). Absent = `DEFAULT_TIMEZONE` (lib/google-calendar.ts) — makes
   * the app's long-standing implicit single-timezone assumption (vercel.json's IST-offset cron
   * schedules) an explicit, overridable setting, since every timed Google Calendar event needs a
   * real IANA timezone (plan/11.FocusOS-v2-Google-Calendar-Sync-Plan.md §4.1). */
  timezone?: string;
  /** "HH:mm" up to 05:00: work before this counts for the day before. Absent = midnight. */
  dayEndsAt?: string;
  /** plan/14 §5.6/§4 — when the weekly planning session happens. Absent = the feature is off and
   *  `weeklyPlanningSlotForDate` (lib/weekplan.ts) materializes nothing, the same "absent means the
   *  default" convention `routineBlocks` already uses. */
  weeklyPlanning?: {
    enabled: boolean;
    /** 0 (Sun) – 6 (Sat) — same convention as `RoutineBlock.daysOfWeek` and `CourseSession.dayOfWeek`. */
    dayOfWeek: number;
    startTime: string;
    endTime: string;
  };
  /** plan/14 §4/§5.3 — the hours the user actually intends to work. Absent = `DEFAULT_WORKING_WINDOW`
   *  (lib/weekplan.ts). Read by the weekly planner's capacity meter and its block placement bounds —
   *  without it, "free time" means every waking minute, which is not a number anyone plans against. */
  workingWindow?: { startTime: string; endTime: string; daysOfWeek: number[] };
  /** The shape of a working day: when deep work happens and when only light work does. Absent = no
   *  shape, and work goes anywhere in `workingWindow` (the behaviour before this existed). When set,
   *  the weekly planner puts deep work (deep_work, reading) only in `deep` windows and light work
   *  (admin, the revision queue) in `light` windows first, then `deep`; Up next suggests no work
   *  outside every window and no assessment prep in a light one; nothing is placed outside them.
   *  Windows are "HH:mm" ranges inside the working window's days (`lib/weekplan.ts` `dayShapeWindows`). */
  /** The day (yyyy-MM-dd) catch-up hours were last cleared on: shortfall from that day and earlier no
   *  longer counts (`daysSinceCatchUpClear`). Absent = never cleared. Day records are kept as they are. */
  catchUpClearedOn?: string;
  /** Starting a reading sitting opens the reader (or the paper's page) straight away. Absent/false =
   *  it stays where you are and offers "Open reader" in a toast (`useReadingSitting`). */
  autoOpenReader?: boolean;
  /** The cross on the dashboard's "Hard deadlines with no time blocked" banner and on "Up next" hides
   *  that card until this ISO instant (six hours on). Synced with the account so every tab, the
   *  floating widget and every device agree. Expired values are ignored, never cleaned up. */
  hiddenUntil?: { deadlines?: string; upNext?: string };
  /** The Workload value a day must reach to count toward the on-track streak (0.8, 0.9 or 1.0).
   *  Absent = 0.9, what the streak always used. See `computeOnTrackStreak` (lib/streak.ts). */
  streakThreshold?: number;
  /** A soft cap on sittings in one day (default 7, `DEFAULT_MAX_SITTINGS_PER_DAY`). Going over it is
   *  allowed but warned about: in Claude's week view and block writes, and by the lead-up planner. */
  maxSittingsPerDay?: number;
  dayShape?: { deep: { startTime: string; endTime: string }[]; light: { startTime: string; endTime: string }[] };
  /** plan/16 §5.1 — global cap on one sitting, minutes. Absent = `DEFAULT_MAX_CHUNK_MINUTES` (50,
   *  lib/timeline.ts). A per-task `Task.maxChunkMinutes` overrides it. */
  maxChunkMinutes?: number;
  /** plan/16 §5.1 — never propose a sitting shorter than this; a remainder below it is folded back
   *  into its siblings rather than scheduled on its own. Absent = `DEFAULT_MIN_CHUNK_MINUTES` (15),
   *  which matches `placeInWindow`'s own 15-minute search step (lib/weekplan.ts). */
  minChunkMinutes?: number;
  /** plan/16 §5.7 — OS-level notifications at sitting boundaries. Absent = off. `granted` mirrors
   *  the browser permission at the time the user opted in; it is a UI hint only, never the
   *  authorization source — the live `Notification.permission` always is. */
  sittingNotifications?: { enabled: boolean; leadMinutes: number; granted?: boolean };
  /** plan/18 §5.1 — in-app sound. Absent = on, with only the two timer-end chimes (`resolveSounds`,
   *  lib/cues.ts). Every sound is a public-domain recording in `public/sounds/` (CREDITS.md there). */
  sounds?: {
    enabled: boolean;
    volume: number;
    cues?: Partial<Record<"sessionEnd" | "breakEnd" | "headsUp" | "reminder" | "blockClosed", boolean>>;
    /** plan/18 Phase 5's single noise switch — superseded by `soundscape`, read only to carry an
     *  existing choice over (`resolveSoundscape`, lib/soundscape.ts). Never written any more. */
    ambient?: { enabled: boolean; kind: "brown" | "grey" | "white"; volume: number };
  };
  /** The background-sound mixer (lib/soundscape.ts): a level per track (0–1, absent = off), a master
   *  level, and whether the mix also plays during focus countdowns. Absent = empty mix, autoFocus on.
   *  The play/pause state itself is per device, not synced (`focusos-soundscape` in localStorage). */
  soundscape?: {
    levels: Partial<Record<string, number>>;
    master: number;
    autoFocus: boolean;
    /** "My mix": the one mix the user saved, to come back to after trying a preset. */
    custom?: Partial<Record<string, number>>;
  };
  /** plan/18 §4 — OS notifications beyond the sitting ones above. `timerEnd` absent = off;
   *  `blockStart` absent = on (what the block-start notification did before it had a setting). */
  notifications?: { timerEnd?: boolean; blockStart?: boolean };
  /** plan/16 §5.4 — how many days ahead weekly planning's "What's coming" looks. Absent = 14. */
  upcomingHorizonDays?: number;
  /** plan/16 §6 Phase 1's callout — whether the one-time "your week is shaped differently now"
   *  notice on /plan/week has been dismissed. Phase 1 changed the shape of every existing weekly
   *  plan with no flag: a 3-hour revision target went from seven 25-minute chunks to four 45-minute
   *  sittings, because 25 was only ever a *timer* default and never a considered statement about
   *  how long a block of revision should be. That is the intended improvement, and it is also the
   *  most visible consequence of the earliest phase, so it is announced once rather than simply
   *  turning up. Absent = not yet seen. */
  seenSittingsNotice?: boolean;
  /** plan/17 §5.1 — the default weekly reading habit, and the sources a "Find a paper" sitting
   *  opens. Absent = `DEFAULT_READING_HABIT` (lib/papers.ts). Step 3 of weekly planning can change
   *  one week without touching this. */
  readingHabit?: ReadingHabit & { sources?: { label: string; url: string }[] };
  updatedAt: string;
}

export type NewTask = Omit<Task, "id" | "createdAt" | "updatedAt" | "completedAt"> & {
  completedAt?: string;
};

export type NewDayTemplate = Omit<DayTemplate, "id" | "createdAt" | "updatedAt">;
export type NewTerm = Omit<Term, "id" | "createdAt" | "updatedAt">;
export type NewCourse = Omit<Course, "id" | "createdAt" | "updatedAt">;
export type NewPaper = Omit<Paper, "id" | "createdAt" | "updatedAt" | "progress" | "groupIds"> & {
  progress?: number;
  groupIds?: string[];
};
export type NewClassLog = Omit<ClassLog, "id" | "updatedAt">;
export type NewTopic = Omit<Topic, "id" | "createdAt" | "updatedAt">;
export type NewCheckpoint = Omit<Checkpoint, "id" | "createdAt" | "updatedAt">;
export type NewRevisionItem = Omit<RevisionItem, "id" | "createdAt" | "updatedAt">;
export type NewPaperNote = Omit<PaperNote, "id" | "createdAt">;
export type NewPaperGroup = Omit<PaperGroup, "id" | "createdAt" | "updatedAt">;
export type NewFileRef = Omit<FileRef, "id">;

/** admin/settings — server-only (Admin SDK), never client-readable. Runtime switches + access policy. */
export interface AdminSettings {
  signupMode: "closed" | "invite" | "open";
  allowedEmailDomains: string[];
  maxActiveUsers: number;
  defaultUserBudgetUsd: number;
  defaultUserBlobMb: number;
  aiGloballyEnabled: boolean;
  cronEnabled: boolean;
  maintenanceMode: boolean;
  chainOrder: ("local" | "claude" | "gemini")[];
  signInMethods: {
    google: boolean;
    emailPassword: boolean;
    emailLink: boolean;
    anonymous: boolean;
  };
  ownerBootstrapped?: boolean;
  /** plan/19 §4.3 — the MCP server's kill switch (Claude connector). Absent = off. */
  mcpEnabled?: boolean;
  /** plan/19 D2 — whether member accounts may connect Claude too. Owner and admin always may while
   *  `mcpEnabled` is on. Absent = off. */
  mcpMembersAllowed?: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export type AuditAction =
  | "settings.update"
  | "mcp.toggle"
  | "ai.killswitch"
  | "cron.toggle"
  | "maintenance.toggle"
  | "chain.reorder"
  | "user.role.change"
  | "user.disable"
  | "user.enable"
  | "user.delete"
  | "user.budget.change"
  | "user.invite"
  | "user.export"
  | "ollama.config.change"
  | "ollama.address.heartbeat"
  | "ollama.toggle"
  | "signin.method.toggle"
  | "tier.create"
  | "tier.update"
  | "tier.delete"
  | "tier.set-default"
  | "user.tier.change"
  | "owner.bootstrap"
  | "template.create"
  | "template.update"
  | "template.publish"
  | "template.archive"
  | "template.import"
  | "template.pack-default.set"
  | "template.builtin.hide";

/** admin/auditLog/{entryId} — append-only, Admin SDK only. */
export interface AuditEntry {
  id: string;
  at: string;
  actorUid: string;
  actorEmail: string;
  action: AuditAction;
  targetType: "user" | "settings" | "ollama" | "tier" | "template";
  targetId: string;
  before?: unknown;
  after?: unknown;
}

export type AdminJobKind = "user.delete";
export type AdminJobStatus = "queued" | "running" | "done" | "failed";

/** adminJobs/{jobId} — resumable admin-triggered background work (currently just user deletion). */
export interface AdminJob {
  id: string;
  kind: AdminJobKind;
  targetUid: string;
  exportFirst: boolean;
  status: AdminJobStatus;
  exportUrl?: string;
  deletedCollections: string[];
  error?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * plan/11.FocusOS-v2-Google-Calendar-Sync-Plan.md §4.2 — the non-secret half of the connection.
 * Lives at users/{uid}/integrations/googleCalendar (one doc), read/written by the client SDK
 * exactly like `UserSettings`. The refresh token itself is never in here — see
 * `lib/google-calendar-admin.ts`'s server-only token doc, stored outside `users/{uid}/**` entirely.
 *
 * Every field but `connected` and `updatedAt` is optional: the OAuth callback writes this doc once,
 * as its last step, with only what it already knows at connect time (`connected`, the email, the
 * calendar id) — `pushEnabled`/`importCalendarIds` are only ever set later by a Settings toggle.
 * Every read merges defaults first (`DEFAULT_PUSH_ENABLED` in lib/google-calendar.ts), the same
 * "absent means the default" convention `useUserSettings` already uses — never dereferenced as
 * `connection.pushEnabled.courseSessions` directly.
 */
export interface GoogleCalendarConnection {
  connected: boolean;
  googleAccountEmail?: string;
  /** The "FocusOS" secondary calendar's Google id, created once on first connect. */
  focusOsCalendarId?: string;
  /** Which of the user's own calendars to pull from. Absent = not yet chosen. Phase 1 (push-only)
   * never reads this — reserved for Phase 2's pull direction. */
  importCalendarIds?: string[];
  pushEnabled?: { courseSessions: boolean; checkpoints: boolean; timedCommitments: boolean; tasksWithDueDate: boolean; planBlocks: boolean };
  /** Reserved for Phase 2 — Phase 1 has no pull direction to enable/disable. */
  pullEnabled?: boolean;
  /** Per importCalendarIds entry — Google's incremental-sync cursor. Reserved for Phase 2. */
  syncTokens?: Record<string, string>;
  lastPushAt?: string;
  lastPullAt?: string;
  /** Set when a sync hits a real failure (e.g. the user revoked access from their Google Account
   * page) — surfaced in Settings so the user knows to reconnect. */
  lastError?: string;
  updatedAt: string;
}

/**
 * plan/11.FocusOS-v2-Google-Calendar-Sync-Plan.md §4.5 — maps one FocusOS record to the Google event
 * pushed for it. Lives at users/{uid}/googleCalendarLinks/{refKey}, `refKey` a deterministic
 * composite string (`lib/google-calendar.ts`'s `checkpointRefKey`/`recurringTemplateRefKey`/
 * `courseSessionRefKey`/`taskRefKey`), never a random id, so the push diff (§6.3) can always find
 * "the Google event for this record" without a query. A dedicated collection rather than a
 * `googleEventId` field bolted onto `Course`/`Checkpoint`/`RecurringTaskTemplate` directly, so this
 * whole feature can be deleted later without touching those interfaces.
 */
export interface GoogleCalendarLink {
  googleEventId: string;
  /** A fingerprint of the last-pushed content (`lib/google-calendar.ts`'s `hashEventDraft`) — lets
   * the push diff skip a no-op `events.update` call when nothing about the record actually changed. */
  contentHash?: string;
  /** What was pushed, recorded so a later push can say by name which event it removed. Absent on
   *  links written before this was recorded; the push then reads the event from Google. */
  title?: string;
  /** The date the event is on (yyyy-MM-dd), for a dated event. */
  dateKey?: string;
  updatedAt: string;
}


/** plan/23 §3 — Coach → Week settings. Every number the owner's Butler docs define is data here, never a default in code. */
export interface CoachSettings {
  /** Metric key → the final target the ramp is heading for (butler-v3-plan §3). Empty until supplied. */
  finalTargets?: Record<string, number>;
  /** "HH:mm" wake time the check-in is measured against. */
  wakeAnchor?: string;
  /** The most a weekly target may rise on the last, as a percent. */
  rampMaxStepPct?: number;
  /** Share of last week's target that must be met before the ramp advances (0–1). */
  advanceThreshold?: number;
  /** What the guide is called in the Guide meetings tab. */
  guideName?: string;
  /** May Butler turn the Guide meetings module on (never off, never any other module). */
  butlerMayEnableModules?: boolean;
  /** Metric values over the 14 days before the programme began, stored once (butler-v3-plan §2). */
  baselineB0?: { capturedAt: string; values: Record<string, number | null> };
  /** Grade rubrics, as criteria the owner supplied. Absent = grade chips say there is no rubric yet. */
  rubrics?: { phd?: GradeRubric; life?: GradeRubric };
}

export interface GradeRubric {
  /** Best grade first. A grade is the first whose every criterion holds. */
  grades: { grade: string; criteria: { metric: string; op: ">=" | "<=" | ">" | "<"; value: number; label?: string }[] }[];
}

/** `dismissed`: the person turned a proposal down. Kept as history; Butler may propose again over it. */
export type WeekTargetsStatus = "proposed" | "accepted" | "adjusted" | "dismissed";

export interface WeekTargetRow {
  metric: string;
  baseline?: number | null;
  lastTarget?: number | null;
  lastActual?: number | null;
  target: number;
  rule?: string;
  /** The ramp's end point for this metric, for display next to the week's step. */
  final?: number;
}

/** `weeklyTargets/{weekStart}` (Monday, yyyy-MM-dd). */
export interface WeeklyTargets {
  id: string;
  weekStart: string;
  status: WeekTargetsStatus;
  proposedBy: ItemSource;
  note?: string;
  rows: WeekTargetRow[];
  createdAt: string;
  acceptedAt?: string;
  dismissedAt?: string;
  updatedAt: string;
}

// ---- plan/23 P2–P5 ----

export interface SessionOutcome {
  type: "file" | "commit" | "link" | "number";
  ref: string;
  note?: string;
}

/** plan/23 §7.1 (A2) — `days/{date}.checkin`. Written by the person; Butler reads it. */
export interface Checkin {
  wakeTime?: string;
  bedTime?: string;
  sleepHours?: number;
  energyAM?: number;
  mood?: number;
  note?: string;
  source: ItemSource;
}

export type MeetingWith = "guide" | "ta" | "peer" | "other";
export type MeetingStatus = "requested" | "scheduled" | "held" | "cancelled";

/** `meetings/{id}` (plan/23 §4.1). The block's `meeting.agenda` is a mirror of `agenda` here. */
export interface Meeting {
  id: string;
  with: MeetingWith;
  title: string;
  date?: string | null;
  slotId?: string | null;
  status: MeetingStatus;
  agenda: string[];
  agendaSentAt?: string | null;
  notes?: string;
  actionItems: { text: string; taskId?: string }[];
  prepSlotIds?: string[];
  nextMeetingAsked?: boolean;
  /** The task a `requested` placeholder was made from. */
  taskId?: string;
  createdBy: ItemSource;
  heldAt?: string;
  /** Set by the backfill so a re-run finds it again. */
  backfillKey?: string;
  createdAt: string;
  updatedAt: string;
}

export type FeedbackKind = "direction" | "critique" | "request" | "resource";
export type FeedbackStatus = "open" | "in_progress" | "addressed" | "dropped";

/** `feedbackItems/{id}` (plan/23 §4.1). `text` is the person's words, never paraphrased by Butler. */
export interface FeedbackItem {
  id: string;
  meetingId: string;
  from: "guide";
  text: string;
  kind: FeedbackKind;
  status: FeedbackStatus;
  dueDate?: string | null;
  linkedTaskIds: string[];
  linkedGoalId?: string | null;
  linkedPaperId?: string | null;
  linkedCodebaseId?: string | null;
  evidence: { type: "session" | "task" | "artifact" | "slot"; ref: string; note?: string }[];
  source: "user" | "butler_capture";
  confirmed: boolean;
  /** Butler's suggestion, shown as "Butler suggests: addressed" with an Accept / Reject. */
  proposedStatus?: FeedbackStatus | null;
  capturedFrom?: { date: string; field: "review" | "scratchpad" | "chat"; exactText: string };
  createdAt: string;
  addressedAt?: string;
  updatedAt: string;
}

export type CodebaseStatus = "proposed" | "to_read" | "reading" | "paused" | "done";
export type CodeModuleStatus = "proposed" | "to_read" | "reading" | "understood";

/** `codebases/{id}` (plan/23 §5). `minutesSpent` is derived from sessions; never stored. */
export interface Codebase {
  id: string;
  name: string;
  repoUrl?: string;
  ref?: string;
  goal?: string;
  goalId?: string;
  linkedPaperIds: string[];
  status: CodebaseStatus;
  createdBy: ItemSource;
  createdAt: string;
  updatedAt: string;
}

/** `codebases/{id}/modules/{mid}`. */
export interface CodeModule {
  id: string;
  path: string;
  symbol?: string;
  question?: string;
  status: CodeModuleStatus;
  createdBy: ItemSource;
  createdAt: string;
  updatedAt: string;
}

/** `codebases/{id}/notes/{nid}`. */
export interface CodeNote {
  id: string;
  moduleId?: string;
  kind: "finding" | "question" | "idea" | "todo";
  body: string;
  lineRef?: string;
  permalink?: string;
  sessionId?: string;
  author: ItemSource;
  createdAt: string;
}

/** `workouts/{openGymId}` — a read-only mirror of an OpenGym workout (plan/23 §6). */
export interface Workout {
  id: string;
  date: string;
  routineId?: string;
  routineName?: string;
  startedAt: string;
  durationMin: number;
  setsDone?: number;
  setsPlanned?: number;
  volume?: number;
  prs?: string[];
  /** Hard sets per muscle group, when OpenGym reports them: the Body tab's 30-day balance chart. */
  muscleSets?: Record<string, number>;
  syncedAt: string;
}

/** `bodyMetrics/{date}` — a read-only mirror of OpenGym body-weight readings. */
export interface BodyMetric {
  id: string;
  date: string;
  weightKg: number;
  readings?: { at?: string; weightKg: number }[];
  source: "opengym" | "manual";
  syncedAt: string;
}

/** `trainingPlan/current` — weekday (0 Sun – 6 Sat) → the routine OpenGym plans for it. */
export interface TrainingPlan {
  id: string;
  days: Record<string, { routineId: string; routineName: string } | null>;
  syncedAt: string;
}
