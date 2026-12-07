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
  if (ref?.kind === "checkpoint" || ref?.kind === "revisionQueue") return "course";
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
export function trackFromLabel(session: Pick<PomodoroSession, "label" | "paperId" | "courseId">): Track | null {
  const label = (session.label ?? "").trim();
  if (/^IMPL\b/i.test(label)) return "impl";
  if (/^CODE\s*:/i.test(label)) return "code";
  if (session.paperId) return "lit";
  if (/^(TDS|MAD\s*\d*|BS)\b/i.test(label)) return "degree";
  if (/^gym\b/i.test(label)) return "fitness";
  if (/^(NGS|TA\s+Meeting)\b/i.test(label) || /^meet(ing)?\s+with\b/i.test(label)) return "meeting";
  if (session.courseId) return "course";
  return null;
}

export type BackfillRule = "impl-label" | "code-label" | "paper" | "degree-label" | "gym-label" | "meeting-label" | "course" | "none";

/** The rule `trackFromLabel` matched, for the backfill's per-rule counts (spec §12.1). */
export function backfillRuleFor(session: Pick<PomodoroSession, "label" | "paperId" | "courseId">): BackfillRule {
  const label = (session.label ?? "").trim();
  if (/^IMPL\b/i.test(label)) return "impl-label";
  if (/^CODE\s*:/i.test(label)) return "code-label";
  if (session.paperId) return "paper";
  if (/^(TDS|MAD\s*\d*|BS)\b/i.test(label)) return "degree-label";
  if (/^gym\b/i.test(label)) return "gym-label";
  if (/^(NGS|TA\s+Meeting)\b/i.test(label) || /^meet(ing)?\s+with\b/i.test(label)) return "meeting-label";
  if (session.courseId) return "course";
  return "none";
}

/**
 * What to write onto a session during the backfill, or null to leave it alone. Idempotent: a session
 * that already has a track (from the person, a block, or an earlier run) is never touched.
 */
export function backfillTrackFor(session: Pick<PomodoroSession, "label" | "paperId" | "courseId" | "track" | "trackSource">): { track: Track; trackSource: "rule" } | null {
  if (session.track || session.trackSource === "user") return null;
  const track = trackFromLabel(session);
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
