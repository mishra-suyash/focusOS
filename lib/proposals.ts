/**
 * plan/21 — suggestions from Butler (or anyone) that don't become backlog.
 *
 * F1: a proposed block lives in `users/{uid}/blockProposals`, never in `dailySchedules`, so it is invisible
 * to every reader of a day's slots (the day score, Workload, catch-up hours, the calendar push, the
 * planner's minute accounting, the wrap-up, Up next) until the person accepts it. Untaken, it lapses
 * when its start time passes: nothing has to delete it, and it stays as history for the weekly review.
 *
 * F4: the free time on a day, net of everything already there, in gaps a sitting fits.
 */
import { minutesFromTime, minutesToTime } from "@/lib/schedule";
import type { BlockProposal, ScheduleSlot } from "@/types";

export type ProposalState = "pending" | "accepted" | "declined";

/**
 * Where a proposal stands now. A pending proposal whose start time has passed (an earlier date, or
 * today past its start) reads "declined": it can no longer be accepted, since a block is never placed
 * in the past, and it lapsed without the person taking it.
 */
export function proposalState(proposal: Pick<BlockProposal, "status" | "dateKey" | "slot">, clock: { scheduleDay: string; minute: number }): ProposalState {
  if (proposal.status !== "pending") return proposal.status;
  return proposalLapsed(proposal, clock) ? "declined" : "pending";
}

/** True for a pending proposal whose time has come without being accepted. */
export function proposalLapsed(proposal: Pick<BlockProposal, "status" | "dateKey" | "slot">, clock: { scheduleDay: string; minute: number }): boolean {
  if (proposal.status !== "pending") return false;
  if (proposal.dateKey < clock.scheduleDay) return true;
  return proposal.dateKey === clock.scheduleDay && minutesFromTime(proposal.slot.startTime) <= clock.minute;
}

/** The pending proposals for one date, in time order. */
export function pendingProposals<T extends Pick<BlockProposal, "status" | "dateKey" | "slot">>(proposals: T[], dateKey: string, clock: { scheduleDay: string; minute: number }): T[] {
  return proposals
    .filter((proposal) => proposal.dateKey === dateKey && proposalState(proposal, clock) === "pending")
    .sort((a, b) => a.slot.startTime.localeCompare(b.slot.startTime));
}

export interface FreeGap {
  startTime: string;
  endTime: string;
  minutes: number;
  /** The day shape's label for the window the gap is in, when a shape is set. */
  energy?: "deep" | "light";
  /** The longest single sitting that fits here (the gap, capped at the longest sitting). */
  longestSitting: number;
}

/**
 * The gaps in `windows` not covered by any block, at least `minMinutes` long (and never shorter than the
 * shortest sitting, so every gap returned can take one). Every block counts as taken, tentative ones too:
 * the planner may treat a held meeting as soft, but a suggestion placed on top of one would only clash
 * later. `alsoBusy` adds ranges that aren't blocks (pending proposals, so two suggestions don't stack).
 * `floor` is the earliest usable minute (now, on today).
 */
export function freeGaps(params: {
  slots: Pick<ScheduleSlot, "startTime" | "endTime">[];
  alsoBusy?: Pick<ScheduleSlot, "startTime" | "endTime">[];
  windows: { start: number; end: number; energy?: "deep" | "light" }[];
  floor?: number;
  minMinutes?: number;
  bounds: { minChunkMinutes: number; maxChunkMinutes: number };
}): FreeGap[] {
  const busy = [...params.slots, ...(params.alsoBusy ?? [])]
    .map((slot) => ({ start: minutesFromTime(slot.startTime), end: minutesFromTime(slot.endTime) }))
    .filter((range) => range.end > range.start)
    .sort((a, b) => a.start - b.start);
  const least = Math.max(params.bounds.minChunkMinutes, params.minMinutes ?? 0);
  const gaps: FreeGap[] = [];
  for (const window of [...params.windows].sort((a, b) => a.start - b.start)) {
    let cursor = Math.max(window.start, params.floor ?? 0);
    const flush = (end: number) => {
      if (end - cursor >= least) {
        gaps.push({
          startTime: minutesToTime(cursor),
          endTime: minutesToTime(end),
          minutes: end - cursor,
          ...(window.energy ? { energy: window.energy } : {}),
          longestSitting: Math.min(end - cursor, params.bounds.maxChunkMinutes)
        });
      }
    };
    for (const range of busy) {
      if (range.end <= cursor) continue;
      if (range.start >= window.end) break;
      if (range.start > cursor) flush(Math.min(range.start, window.end));
      cursor = Math.max(cursor, range.end);
      if (cursor >= window.end) break;
    }
    if (cursor < window.end) flush(window.end);
  }
  return gaps;
}
