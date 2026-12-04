/**
 * A day's blocks as the app opens it — shared by the schedule writes and get_day/get_week, so what
 * Claude reads is what it edits.
 */
import type { ToolContext } from "@/lib/mcp/context";
import { openedDaySlots } from "@/lib/day-layers";
import type { Course, RecurringTaskTemplate, ScheduleSlot, Term } from "@/types";

/** Terms, courses and commitments, read once per request. Commitment tools write templates, but each tool call is its own request (and context), so a write is seen by the next call. */
const fixedSources = new WeakMap<ToolContext, Promise<[Term[], Course[], RecurringTaskTemplate[]]>>();

/** The day as the app would open it (`openedDaySlots`, shared with the app's own surfaces). */
export async function dayAsOpened(ctx: ToolContext, date: string, saved: ScheduleSlot[]): Promise<ScheduleSlot[]> {
  if (!fixedSources.has(ctx)) fixedSources.set(ctx, Promise.all([ctx.list<Term>("terms"), ctx.list<Course>("courses"), ctx.list<RecurringTaskTemplate>("recurringTaskTemplates")]));
  const [settings, modules, [terms, courses, templates]] = await Promise.all([ctx.settings(), ctx.modules(), fixedSources.get(ctx)!]);
  return openedDaySlots(date, saved, { terms, courses, templates, settings, coursesEnabled: modules.has("courses") });
}
