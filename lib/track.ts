/**
 * plan/23 §1.1 — the track of a block or a logged session: what kind of work it was.
 *
 * Pure, so the app, the MCP server and the backfill script share one definition. `track` absent/null
 * means unclassified, and unclassified work is counted everywhere exactly as it was before the field
 * existed — nothing here may change a number for work nobody has classified.
 */
import type { PomodoroSession, ScheduleSlot, Track, TrackSource } from "@/types";

export const TRACKS: Track[] = ["impl", "code", "lit", "course", "ta", "admin", "meeting", "degree", "fitness", "personal", "tooling"];

export const TRACK_LABELS: Record<Track, string> = {
  impl: "Implementation",
  code: "Code reading",
  lit: "Literature",
  course: "Coursework",
  ta: "TA duties",
  admin: "Admin",
  meeting: "Meetings",
  degree: "Online degree",
  fitness: "Fitness",
  personal: "Personal",
  tooling: "Tooling (FocusOS/OpenGym)"
};

export function isTrack(value: unknown): value is Track {
  return typeof value === "string" && (TRACKS as string[]).includes(value);
}

/** "PhD focus" (spec §1.1): the tracks whose minutes count as research-degree work. */
export const PHD_FOCUS_TRACKS: ReadonlySet<Track> = new Set<Track>(["impl", "code", "lit", "course", "ta", "admin"]);

/** Reported apart from PhD focus, and kept out of Workload (spec §1.1): the Load Index is about the PhD plan. */
export const LOAD_EXCLUDED_TRACKS: ReadonlySet<Track> = new Set<Track>(["degree", "fitness", "personal", "tooling"]);

export function isPhdFocusTrack(track: Track | null | undefined): boolean {
  return track != null && PHD_FOCUS_TRACKS.has(track);
}

/** True only for a classified track outside the PhD plan. Unclassified work is never excluded. */
export function isLoadExcluded(item: { track?: Track | null }): boolean {
  return item.track != null && LOAD_EXCLUDED_TRACKS.has(item.track);
}

/** Context a default needs that a slot alone doesn't carry. All optional: a missing lookup means "don't know", which falls through. */
export interface TrackContext {
  /** What kind of term a course sits in. Only "semester" and "degree" decide a track. */
  courseTermKind?: (courseId: string) => string | undefined;
  /** The category of the first assigned task, when there is one. */
  taskCategory?: (taskIds: string[]) => string | undefined;
  /** The life area (plan/23 §7.3) of a task, for a `lifeTask` objective. */
  taskArea?: (taskId: string) => string | undefined;
  /** Is this goal milestone implementation work? (area research and the title or milestone says so). */
  goalIsImplementation?: (goalId: string, milestoneId?: string) => boolean;
}

/** A research goal whose title or milestone reads like building something (spec §1.1: "title/kind marks it implementation"). */
const IMPLEMENTATION_WORDS = /\b(impl(ement(ation)?)?|build|prototype|code|coding|port|integrate|develop)\b/i;

const AREA_TRACK: Record<string, Track | null> = { research: null, academics: "course", fitness: "fitness", degree: "degree", personal: "personal", admin: "admin" };

/**
 * Builds the lookups a default needs from the person's own records. Passed wherever a block's track is
 * *resolved* (a session starting, a block shown over MCP, the metrics), so a course in a degree term
 * reads `degree` and an admin task reads `admin` instead of falling through to "unclassified".
 */
export function trackContextOf(data: {
  courses?: { id: string; termId?: string }[];
  terms?: { id: string; kind: string }[];
  tasks?: { id: string; category?: string; area?: string }[];
  goals?: { id: string; title: string; area?: string; milestones?: { id: string; title: string }[] }[];
}): TrackContext {
  const termKind = new Map((data.terms ?? []).map((term) => [term.id, term.kind]));
  const courseTerm = new Map((data.courses ?? []).map((course) => [course.id, course.termId]));
  const task = new Map((data.tasks ?? []).map((item) => [item.id, item]));
  const goals = new Map((data.goals ?? []).map((item) => [item.id, item]));
  return {
    courseTermKind: (courseId) => {
      const termId = courseTerm.get(courseId);
      return termId ? termKind.get(termId) : undefined;
    },
    taskCategory: (ids) => task.get(ids[0])?.category,
    taskArea: (id) => task.get(id)?.area,
    goalIsImplementation: (goalId, milestoneId) => {
      const goal = goals.get(goalId);
      if (!goal || goal.area !== "research") return false;
      const text = `${goal.title} ${milestoneId ? goal.milestones?.find((m) => m.id === milestoneId)?.title ?? "" : ""}`;
      return IMPLEMENTATION_WORDS.test(text);
    }
  };
}

/**
 * The default track for a block, from what it is for. First match wins, in the spec's order. `null`
 * is "unclassified" (shown as a chip; one tap fixes it), never a guess.
 */
export function defaultTrackForSlot(
  slot: Pick<ScheduleSlot, "type" | "objectiveRef" | "courseId" | "assignedTaskIds">,
  context: TrackContext = {}
): Track | null {
  const ref = slot.objectiveRef;
  if (ref?.kind === "paper" || ref?.kind === "readingHabit") return "lit";
  // plan/23 §1.1 — the new objective kinds. Prep for a meeting stays admin; a feedback block takes its task's track, else impl.
  if (ref?.kind === "codebase") return "code";
  if (ref?.kind === "workout") return "fitness";
  if (ref?.kind === "meeting") return slot.type === "meeting" ? "meeting" : "admin";
  if (ref?.kind === "feedback") return slot.assignedTaskIds?.length && context.taskCategory?.(slot.assignedTaskIds) === "admin" ? "admin" : "impl";
  if (ref?.kind === "lifeTask") {
    const area = context.taskArea?.(ref.id);
    if (area && area in AREA_TRACK && AREA_TRACK[area]) return AREA_TRACK[area];
    return context.taskCategory?.([ref.id]) === "admin" ? "admin" : null;
  }
  if (ref?.kind === "checkpoint" || ref?.kind === "revisionQueue") return "course";
  if (ref?.kind === "goal" && context.goalIsImplementation?.(ref.id, ref.milestoneId)) return "impl";
  const termKind = slot.courseId ? context.courseTermKind?.(slot.courseId) : undefined;
  if (termKind === "degree") return "degree";
  if (termKind === "semester") return "course";
  if (slot.type === "meeting") return "meeting";
  if (slot.type === "gym") return "fitness";
  if (slot.type === "meal" || slot.type === "sleep" || slot.type === "break" || slot.type === "commute" || slot.type === "free") return "personal";
  if (slot.assignedTaskIds?.length && context.taskCategory?.(slot.assignedTaskIds) === "admin") return "admin";
  return null;
}

/** What a block's own fields say: an explicit track, else the default. Source says which. */
export function resolveSlotTrack(
  slot: Pick<ScheduleSlot, "type" | "objectiveRef" | "courseId" | "assignedTaskIds" | "track" | "trackSource">,
  context: TrackContext = {}
): { track: Track | null; trackSource: TrackSource | null } {
  if (slot.track) return { track: slot.track, trackSource: slot.trackSource ?? "user" };
  const track = defaultTrackForSlot(slot, context);
  return { track, trackSource: track ? (slot.objectiveRef ? "objective" : "rule") : null };
}

/**
 * One-off backfill rule for sessions logged before `track` existed (spec §1.1), applied to the label
 * and the links the session already carries. Returns null when no rule matches; the caller leaves the
 * session unclassified. A session whose `trackSource` is "user" must never reach this: the person's
 * choice is not a rule's to overwrite (`backfillTrackFor` guards it).
 */
export function trackFromLabel(session: Pick<PomodoroSession, "label" | "paperId" | "courseId">, context: TrackContext = {}): Track | null {
  const label = (session.label ?? "").trim();
  if (/^IMPL\b/i.test(label)) return "impl";
  if (/^CODE\s*:/i.test(label)) return "code";
  if (session.paperId) return "lit";
  if (/^(TDS|MAD\s*\d*|BS)\b/i.test(label)) return "degree";
  if (/^gym\b/i.test(label)) return "fitness";
  if (/^(NGS|TA\s+Meeting)\b/i.test(label) || /^meet(ing)?\s+with\b/i.test(label)) return "meeting";
  // A course in a degree term is degree work (plan/23 §7.2), not coursework toward the research degree.
  if (session.courseId) return context.courseTermKind?.(session.courseId) === "degree" ? "degree" : "course";
  return null;
}

export type BackfillRule = "impl-label" | "code-label" | "paper" | "degree-label" | "gym-label" | "meeting-label" | "course" | "degree-course" | "none";

/** The rule `trackFromLabel` matched, for the backfill's per-rule counts (spec §12.1). */
export function backfillRuleFor(session: Pick<PomodoroSession, "label" | "paperId" | "courseId">, context: TrackContext = {}): BackfillRule {
  const label = (session.label ?? "").trim();
  if (/^IMPL\b/i.test(label)) return "impl-label";
  if (/^CODE\s*:/i.test(label)) return "code-label";
  if (session.paperId) return "paper";
  if (/^(TDS|MAD\s*\d*|BS)\b/i.test(label)) return "degree-label";
  if (/^gym\b/i.test(label)) return "gym-label";
  if (/^(NGS|TA\s+Meeting)\b/i.test(label) || /^meet(ing)?\s+with\b/i.test(label)) return "meeting-label";
  if (session.courseId) return context.courseTermKind?.(session.courseId) === "degree" ? "degree-course" : "course";
  return "none";
}

/**
 * What to write onto a session during the backfill, or null to leave it alone. Idempotent: a session
 * that already has a track (from the person, a block, or an earlier run) is never touched.
 */
export function backfillTrackFor(session: Pick<PomodoroSession, "label" | "paperId" | "courseId" | "track" | "trackSource">, context: TrackContext = {}): { track: Track; trackSource: "rule" } | null {
  if (session.track || session.trackSource === "user") return null;
  const track = trackFromLabel(session, context);
  return track ? { track, trackSource: "rule" } : null;
}

/** Does this logged session's date-and-block match a block? Recurring slots reuse one id on every date, so the date matters. */
export function sessionBelongsToBlock(
  session: Pick<PomodoroSession, "slotId" | "slotDateKey" | "completedAt">,
  block: { slotId: string; dateKey: string },
  slotDateOf: (session: Pick<PomodoroSession, "slotDateKey" | "completedAt">) => string
): boolean {
  return session.slotId === block.slotId && slotDateOf(session) === block.dateKey;
}

/**
 * The patch that re-tags a block's sessions when the block's track changes (spec §1.1): every session
 * of that block on that date, except ones the person tagged themselves. Returns the sessions to write.
 */
export function sessionsToRetag<T extends Pick<PomodoroSession, "slotId" | "slotDateKey" | "completedAt" | "track" | "trackSource">>(
  sessions: T[],
  block: { slotId: string; dateKey: string },
  track: Track | null,
  slotDateOf: (session: Pick<PomodoroSession, "slotDateKey" | "completedAt">) => string
): T[] {
  return sessions.filter((session) => sessionBelongsToBlock(session, block, slotDateOf) && session.trackSource !== "user" && (session.track ?? null) !== track);
}
