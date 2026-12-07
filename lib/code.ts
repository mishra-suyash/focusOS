/**
 * plan/23 §5 — code reading: what a codebase's progress is, and when a module counts as understood.
 * Minutes are derived from the sessions logged in blocks that point at the codebase (never stored on it:
 * a stored total would drift from the sessions it summarises), and a module goes `understood` only with
 * at least one finding note.
 */
import type { CodeModule, CodeNote, Codebase, PomodoroSession, SessionOutcome } from "@/types";

export const CODEBASE_STATUS_LABELS: Record<Codebase["status"], string> = { proposed: "Proposed", to_read: "To read", reading: "Reading", paused: "Paused", done: "Done" };
export const MODULE_STATUS_LABELS: Record<CodeModule["status"], string> = { proposed: "Proposed", to_read: "To read", reading: "Reading", understood: "Understood" };
export const NOTE_KIND_LABELS: Record<CodeNote["kind"], string> = { finding: "Finding", question: "Question", idea: "Idea", todo: "To do" };
export const OUTCOME_TYPES: SessionOutcome["type"][] = ["file", "commit", "link", "number"];

type SessionLike = Pick<PomodoroSession, "mode" | "minutes" | "codebaseId" | "moduleId">;

/** Focus minutes logged against a codebase (and, with `moduleId`, one of its modules). */
export function codeMinutes(sessions: SessionLike[], codebaseId: string, moduleId?: string): number {
  return sessions.filter((session) => session.mode === "work" && session.codebaseId === codebaseId && (moduleId === undefined || session.moduleId === moduleId)).reduce((sum, session) => sum + session.minutes, 0);
}

export interface CodebaseProgress {
  modulesTotal: number;
  understood: number;
  minutes: number;
}

export function codebaseProgress(codebase: Pick<Codebase, "id">, modules: Pick<CodeModule, "status">[], sessions: SessionLike[]): CodebaseProgress {
  const live = modules.filter((module) => module.status !== "proposed");
  return { modulesTotal: live.length, understood: live.filter((module) => module.status === "understood").length, minutes: codeMinutes(sessions, codebase.id) };
}

/** A module is understood only with at least one finding note (spec §5). */
export function understoodRefusal(notes: Pick<CodeNote, "moduleId" | "kind">[], moduleId: string): string | null {
  return notes.some((note) => note.moduleId === moduleId && note.kind === "finding") ? null : "A module is understood only with at least one finding note: add what you found (add_code_note, kind finding) first.";
}

/** Reading a module at all moves it, and its codebase, out of "to read". Derived for display; the person's status choice is what is stored. */
export function effectiveModuleStatus(module: Pick<CodeModule, "status">, minutes: number): CodeModule["status"] {
  return module.status === "to_read" && minutes > 0 ? "reading" : module.status;
}

/** One line for a note's source: a permalink when there is one, else the file and lines. */
export function noteSource(note: Pick<CodeNote, "permalink" | "lineRef">): string | undefined {
  return note.permalink || note.lineRef || undefined;
}

export function isValidOutcome(outcome: Partial<SessionOutcome>): outcome is SessionOutcome {
  return Boolean(outcome.type && OUTCOME_TYPES.includes(outcome.type) && outcome.ref && outcome.ref.trim().length > 0);
}
