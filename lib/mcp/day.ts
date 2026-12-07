/**
 * A day's blocks as the app opens it — shared by the schedule writes and get_day/get_week, so what
 * Claude reads is what it edits.
 */
import type { ToolContext } from "@/lib/mcp/context";
import { openedDaySlots } from "@/lib/day-layers";
import { trackContextOf, type TrackContext } from "@/lib/track";
import type { Course, Goal, RecurringTaskTemplate, ScheduleSlot, Task, Term, TrainingPlan } from "@/types";

/** Terms, courses and commitments, read once per request. Commitment tools write templates, but each tool call is its own request (and context), so a write is seen by the next call. */
const fixedSources = new WeakMap<ToolContext, Promise<[Term[], Course[], RecurringTaskTemplate[], TrainingPlan | null]>>();

/** The day as the app would open it (`openedDaySlots`, shared with the app's own surfaces). */
export async function dayAsOpened(ctx: ToolContext, date: string, saved: ScheduleSlot[]): Promise<ScheduleSlot[]> {
  if (!fixedSources.has(ctx)) fixedSources.set(ctx, Promise.all([ctx.list<Term>("terms"), ctx.list<Course>("courses"), ctx.list<RecurringTaskTemplate>("recurringTaskTemplates"), ctx.get<TrainingPlan>("trainingPlan", "current")]));
  const [settings, modules, [terms, courses, templates, trainingPlan]] = await Promise.all([ctx.settings(), ctx.modules(), fixedSources.get(ctx)!]);
  return openedDaySlots(date, saved, { terms, courses, templates, settings, coursesEnabled: modules.has("courses"), trainingPlan });
}

const trackContexts = new WeakMap<ToolContext, Promise<TrackContext>>();

/** What a block's default track needs from the person's records (a course in a degree term is `degree`, an admin task `admin`), read once per request. */
export function trackContextFor(ctx: ToolContext): Promise<TrackContext> {
  if (!trackContexts.has(ctx)) {
    trackContexts.set(
      ctx,
      Promise.all([ctx.list<Course>("courses"), ctx.list<Term>("terms"), ctx.list<Task>("tasks"), ctx.list<Goal>("goals")]).then(([courses, terms, tasks, goals]) => trackContextOf({ courses, terms, tasks, goals }))
    );
  }
  return trackContexts.get(ctx)!;
}
