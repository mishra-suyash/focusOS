"use client";

import { useRef, useState } from "react";
import { clsx } from "clsx";
import { getDay, parseISO } from "date-fns";
import { Lock } from "lucide-react";
import { TypedTimeInput } from "@/components/plan/typed-time-input";
import { minutesFromTime, minutesToTime, slotTypeStyles } from "@/lib/schedule";
import { magnetize, minutesToPx, pxToMinutes, snapMinutes } from "@/lib/timeline";
import type { ProposalDecision, ScheduleSlot } from "@/types";
import { freeMinutesOnDay, usableWindow, type NowFloor, type WeekProposal, type WorkingWindow } from "@/lib/weekplan";

/**
 * plan/16 §5.3 — the week you can actually plan on.
 *
 * Step 4 used to be an accept/dismiss list of text rows at whatever times `placeProposals` chose,
 * with no way to say "not there, here" short of dismissing a proposal and hand-building a block on
 * `/plan/day` (§2.3). This is the grid: days across, the working window down, proposed sittings
 * draggable between any free position on any working day.
 *
 * Deliberately *not* a second `TimeGrid`. That component owns a single day and does create, resize,
 * ripple, lane layout and long-press arming against real saved slots; this one moves proposals that
 * aren't saved anywhere yet, and moving is the only gesture it has. What the two share is the pure
 * geometry in `lib/timeline.ts` (`minutesToPx`/`pxToMinutes`/`snapMinutes`/`magnetize`), so a
 * dragged position here is always one `placeInWindow`'s own 15-minute search step could have
 * produced, and the one thing added is a horizontal hit test mapping x to a date key.
 *
 * Three rules this surface holds itself to:
 *
 * 1. **Nothing is written until Accept.** A drag updates local state and this grid's capacity
 *    readout, nothing else. `WeekPlan.proposedBlocks` is a Firestore array field — a `merge: true`
 *    write replaces it wholesale — so per-drag persistence would rewrite the whole array on every
 *    pointer-up. Accept was already the commit point and stays it.
 * 2. **Invalid drops refuse rather than correct.** Overlapping a lecture, leaving the working
 *    window, or landing on a day off just doesn't commit — the same "policy A" `TimeGrid` uses, so
 *    a refused drag reads as never having moved rather than as a silent relocation.
 * 3. **Every drag has a non-drag equivalent** (WCAG 2.5.7), and it is not a lesser path: the
 *    `ProposalInspector` rows the caller renders beside this grid do the same job with a day
 *    `<select>`, a typed start time and a duration field. The grid is the enhancement; that list is
 *    the floor, and it is also what narrow screens get, where seven columns don't fit.
 */

const PX_PER_HOUR = 44;
const SNAP_MINUTES = 15;

export interface WeekGridPlacement {
  dateKey: string;
  startMinutes: number;
  durationMinutes: number;
}

type Gesture = {
  pointerId: number;
  key: string;
  durationMinutes: number;
  /** Minutes between the proposal's own start and where the pointer grabbed it, so a block dragged
   *  by its middle doesn't jump its top edge to the cursor. */
  grabOffsetMinutes: number;
};

type Preview = { key: string; dateKey: string; startMinutes: number; durationMinutes: number; valid: boolean };

function overlaps(startMinutes: number, endMinutes: number, ranges: { startTime: string; endTime: string }[]): boolean {
  // A plain range check rather than `rangeOverlapsSlots` — that helper's `excludeId` compares
  // `slot.id !== excludeId`, which treats every slot as excluded when both are undefined, and the
  // synthetic ranges built here have no ids. Same reason `placeInWindow` avoids it.
  return ranges.some((range) => startMinutes < minutesFromTime(range.endTime) && minutesFromTime(range.startTime) < endMinutes);
}

export function WeekGrid({
  weekDateKeys,
  dayLabels,
  workingWindow,
  offDateKeys,
  fixedSlotsByDate,
  proposals,
  onPlace,
  disabled = false,
  chipFor,
  dayScoreFor,
  announce,
  now
}: {
  weekDateKeys: string[];
  dayLabels: string[];
  workingWindow: WorkingWindow;
  offDateKeys: ReadonlySet<string>;
  /** What the week already genuinely contains — lectures, routine, the weekly-planning anchor,
   *  external calendar events, anything already saved. Drawn locked; never movable here (plan/16
   *  §5.4 / assumption A1: these are fixed reality, and this grid is for placing chosen work). */
  fixedSlotsByDate: Record<string, ScheduleSlot[]>;
  /** Only proposals that currently have a position. A proposal that didn't fit has no place on a
   *  grid; it appears in the caller's inspector list with a day and time to choose instead. */
  proposals: WeekProposal[];
  onPlace: (key: string, placement: WeekGridPlacement) => void;
  /** Deliberately unused by the grid itself: accepting happens through the inspector list's explicit
   *  Accept button. There was a double-click-to-accept shortcut here, removed because `preventDefault`
   *  on pointerdown (which is what stops a drag selecting the block's text) suppresses the
   *  compatibility mouse events that `dblclick` is built on in some browsers — an invisible shortcut
   *  that may or may not fire is worse than no shortcut. Kept in the signature so a deliberate
   *  affordance can be added later without rethreading the callback. */
  onAccept?: (key: string) => void;
  disabled?: boolean;
  /** `describeObjective`-derived chip text — passed in rather than derived here so this component
   *  needs none of the course/paper/checkpoint context (plan/16 §5.2's one-function rule). */
  chipFor?: (proposal: WeekProposal) => string | null;
  /** plan/16 §5.6 — a past day's score, for the per-column readout. Null/absent renders nothing. */
  dayScoreFor?: (dateKey: string) => number | null | undefined;
  announce?: (message: string) => void;
  /** Elapsed time this week: a drop before it is refused, and the day headers don't count it as free. */
  now?: NowFloor;
}) {
  const columnsRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);

  // The grid spans whole hours around the working window, so the hour labels line up with the rows.
  const gridStart = Math.floor(minutesFromTime(workingWindow.startTime) / 60) * 60;
  const gridEnd = Math.ceil(minutesFromTime(workingWindow.endTime) / 60) * 60;
  const windowStart = minutesFromTime(workingWindow.startTime);
  const windowEnd = minutesFromTime(workingWindow.endTime);
  const gridHeight = minutesToPx(gridEnd - gridStart, PX_PER_HOUR);
  const hours = Array.from({ length: Math.max(1, (gridEnd - gridStart) / 60) }, (_, i) => gridStart / 60 + i);

  // plan/16 — the caller hands over exactly what is still being offered. This used to filter by a
  // stored accepted/dismissed flag as well, which double-suppressed: accepted work is already absent
  // because the slot it became is counted, and a dismissal is already absent because its minutes were
  // subtracted from the family's quantity.
  const proposalsByDate = new Map<string, WeekProposal[]>();
  for (const p of proposals) {
    if (!proposalsByDate.has(p.dateKey)) proposalsByDate.set(p.dateKey, []);
    proposalsByDate.get(p.dateKey)!.push(p);
  }

  function durationOf(p: WeekProposal): number {
    return Math.max(SNAP_MINUTES, minutesFromTime(p.endTime) - minutesFromTime(p.startTime));
  }

  /** Everything a proposal may not overlap on `dateKey`: the locked layer, plus every other
   *  undecided proposal (its own current position excluded — a block may always stay where it is). */
  function blockersFor(dateKey: string, exceptKey: string): { startTime: string; endTime: string }[] {
    return [
      ...(fixedSlotsByDate[dateKey] ?? []).map((slot) => ({ startTime: slot.startTime, endTime: slot.endTime })),
      ...(proposalsByDate.get(dateKey) ?? []).filter((p) => p.key !== exceptKey).map((p) => ({ startTime: p.startTime, endTime: p.endTime }))
    ];
  }

  function validAt(dateKey: string, startMinutes: number, durationMinutes: number, exceptKey: string): boolean {
    if (offDateKeys.has(dateKey)) return false;
    if (!workingWindow.daysOfWeek.includes(getDay(parseISO(dateKey)))) return false;
    const usable = usableWindow(workingWindow, dateKey, now);
    if (!usable || startMinutes < usable.start || startMinutes + durationMinutes > usable.end) return false;
    return !overlaps(startMinutes, startMinutes + durationMinutes, blockersFor(dateKey, exceptKey));
  }

  /** The pointer's position as a (date, start-minute) pair, snapped and magnetized to the edges of
   *  whatever is already on the day it's over. */
  function hitTest(clientX: number, clientY: number, gesture: Gesture): { dateKey: string; startMinutes: number } | null {
    const el = columnsRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const columnWidth = rect.width / weekDateKeys.length;
    const columnIndex = Math.min(weekDateKeys.length - 1, Math.max(0, Math.floor((clientX - rect.left) / columnWidth)));
    const dateKey = weekDateKeys[columnIndex];
    const rawMinute = gridStart + pxToMinutes(clientY - rect.top, PX_PER_HOUR) - gesture.grabOffsetMinutes;
    const neighbourEdges = blockersFor(dateKey, gesture.key).flatMap((range) => [
      minutesFromTime(range.startTime),
      minutesFromTime(range.endTime),
      // The *end* edge matters too: dragging a block to sit flush above a lecture means matching
      // its own end to that lecture's start, which is this start minus its duration.
      minutesFromTime(range.startTime) - gesture.durationMinutes
    ]);
    const startMinutes = Math.max(windowStart, magnetize(rawMinute, [...neighbourEdges, windowStart, windowEnd - gesture.durationMinutes], SNAP_MINUTES));
    return { dateKey, startMinutes: snapMinutes(startMinutes, 1) };
  }

  function beginDrag(event: React.PointerEvent, proposal: WeekProposal) {
    if (disabled) return;
    const el = columnsRef.current;
    if (!el) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    // Without this, the browser's default pointerdown behavior runs and a mouse drag across a block
    // selects its text instead of moving it — the block's title and objective chip end up
    // highlighted and the gesture reads as broken. `preventDefault` here suppresses the compatibility
    // mousedown that starts a selection; `select-none` on the columns below is the other half, since
    // a selection begun outside the grid can otherwise still be extended into it.
    event.preventDefault();
    const duration = durationOf(proposal);
    const pointerMinute = gridStart + pxToMinutes(event.clientY - el.getBoundingClientRect().top, PX_PER_HOUR);
    gestureRef.current = {
      pointerId: event.pointerId,
      key: proposal.key,
      durationMinutes: duration,
      grabOffsetMinutes: Math.max(0, Math.min(duration, pointerMinute - minutesFromTime(proposal.startTime)))
    };
    // Capture on the *columns container*, never on the block. The block is an absolutely-positioned
    // child of one column, and a drag into another column re-renders it elsewhere in the tree — if
    // capture lived on that node, losing it would end the gesture mid-drag: no further pointermove,
    // no pointerup, so the drop never commits and the block appears to freeze halfway. Dragging
    // within one day would have worked, dragging to another day — the entire point — would not.
    el.setPointerCapture(event.pointerId);
    setPreview({ key: proposal.key, dateKey: proposal.dateKey, startMinutes: minutesFromTime(proposal.startTime), durationMinutes: duration, valid: true });
  }

  function handleMove(event: React.PointerEvent) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const hit = hitTest(event.clientX, event.clientY, gesture);
    if (!hit) return;
    setPreview({
      key: gesture.key,
      dateKey: hit.dateKey,
      startMinutes: hit.startMinutes,
      durationMinutes: gesture.durationMinutes,
      valid: validAt(hit.dateKey, hit.startMinutes, gesture.durationMinutes, gesture.key)
    });
  }

  function handleEnd(event: React.PointerEvent) {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const hit = hitTest(event.clientX, event.clientY, gesture);
    setPreview(null);
    if (!hit) return;
    // A click with no real movement is a click, not a move. Without this, pointerdown-pointerup on a
    // block would commit a "placement" at whatever the snap and magnetism resolved to — nudging a
    // block by a few minutes for merely being touched.
    const proposal = proposals.find((p) => p.key === gesture.key);
    if (proposal && hit.dateKey === proposal.dateKey && hit.startMinutes === minutesFromTime(proposal.startTime)) return;
    if (!validAt(hit.dateKey, hit.startMinutes, gesture.durationMinutes, gesture.key)) {
      announce?.(`Can't move there — ${offDateKeys.has(hit.dateKey) ? "that day is marked off" : "something is already in that space"}.`);
      return;
    }
    onPlace(gesture.key, { dateKey: hit.dateKey, startMinutes: hit.startMinutes, durationMinutes: gesture.durationMinutes });
    announce?.(`Moved to ${hit.dateKey} at ${minutesToTime(hit.startMinutes)}.`);
  }

  /** What a day's header says: why nothing can go there, or the free minutes left after the locked
   *  layer and every proposal on it. The same `freeMinutesOnDay` the page's meter sums — overlaps
   *  merged, non-working and past days zero — so the two can only differ by the proposals added here.
   *  Recomputed every render, so it follows a drag live (§5.3). */
  function dayReadout(dateKey: string): string {
    if (offDateKeys.has(dateKey)) return "Day off";
    if (!workingWindow.daysOfWeek.includes(getDay(parseISO(dateKey)))) return "Not a working day";
    if (!usableWindow(workingWindow, dateKey, now)) return now && dateKey < now.dateKey ? "Past" : "Window over";
    const free = freeMinutesOnDay(workingWindow, dateKey, [...(fixedSlotsByDate[dateKey] ?? []), ...(proposalsByDate.get(dateKey) ?? [])], { offDateKeys, now });
    return `${Math.round(free / 6) / 10}h left`;
  }

  return (
    <div className="overflow-x-auto">
      <div className="flex min-w-[52rem] gap-1">
        <div className="w-10 shrink-0 pt-12">
          {hours.map((hour) => (
            <div key={hour} className="relative text-right text-[10px] tabular-nums text-ink-400" style={{ height: PX_PER_HOUR }}>
              <span className="absolute -top-1.5 right-1">{String(hour).padStart(2, "0")}</span>
            </div>
          ))}
        </div>

        <div className="flex-1">
          <div className="flex gap-1">
            {weekDateKeys.map((dateKey, index) => {
              const score = dayScoreFor?.(dateKey);
              return (
                <div key={dateKey} className="min-w-0 flex-1 pb-1 text-center">
                  <p className={clsx("text-xs font-medium", offDateKeys.has(dateKey) && "text-ink-400 line-through")}>
                    {dayLabels[index]} {dateKey.slice(5)}
                  </p>
                  <p className="text-[10px] tabular-nums text-ink-400">
                    {dayReadout(dateKey)}
                    {typeof score === "number" ? ` · ${score}` : ""}
                  </p>
                </div>
              );
            })}
          </div>

          <div
            ref={columnsRef}
            className="relative flex select-none gap-1"
            style={{ height: gridHeight }}
            onPointerMove={handleMove}
            onPointerUp={handleEnd}
            onPointerCancel={() => {
              gestureRef.current = null;
              setPreview(null);
            }}
            // Belt to pointercancel's braces: capture can be lost without a cancel event (the node
            // being re-parented, the browser reclaiming the pointer), and a gesture left armed would
            // make the *next* pointermove anywhere on the grid move the last-dragged block.
            onLostPointerCapture={() => {
              gestureRef.current = null;
              setPreview(null);
            }}
          >
            {weekDateKeys.map((dateKey) => {
              const isOff = offDateKeys.has(dateKey);
              const isWorkingDay = workingWindow.daysOfWeek.includes(getDay(parseISO(dateKey)));
              return (
                <div
                  key={dateKey}
                  className={clsx(
                    "relative min-w-0 flex-1 rounded-md border",
                    isOff || !isWorkingDay ? "border-ink-200 bg-ink-100/60 dark:border-ink-800 dark:bg-ink-900/60" : "border-ink-200 dark:border-ink-800"
                  )}
                >
                  {hours.slice(1).map((hour) => (
                    <div
                      key={hour}
                      className="absolute inset-x-0 border-t border-ink-100 dark:border-ink-800/60"
                      style={{ top: minutesToPx(hour * 60 - gridStart, PX_PER_HOUR) }}
                    />
                  ))}

                  {/* The locked layer: what the week genuinely already contains. */}
                  {(fixedSlotsByDate[dateKey] ?? [])
                    .filter((slot) => minutesFromTime(slot.endTime) > gridStart && minutesFromTime(slot.startTime) < gridEnd)
                    .map((slot) => {
                      const start = Math.max(gridStart, minutesFromTime(slot.startTime));
                      const end = Math.min(gridEnd, minutesFromTime(slot.endTime));
                      return (
                        <div
                          key={slot.id}
                          className="absolute inset-x-0.5 overflow-hidden rounded bg-ink-200/70 px-1 py-0.5 text-[10px] leading-tight text-ink-600 dark:bg-ink-800/80 dark:text-ink-300"
                          style={{ top: minutesToPx(start - gridStart, PX_PER_HOUR), height: Math.max(8, minutesToPx(end - start, PX_PER_HOUR)) }}
                          title={`${slot.title} · ${slot.startTime}–${slot.endTime}`}
                        >
                          <span className="flex items-center gap-0.5 truncate">
                            <Lock className="h-2.5 w-2.5 shrink-0" />
                            {slot.title}
                          </span>
                        </div>
                      );
                    })}

                  {/* The movable layer. */}
                  {(proposalsByDate.get(dateKey) ?? []).map((proposal) => {
                    // The dragged block is never moved or unmounted during the gesture: it stays at
                    // its current position, dimmed, and the dashed shadow below shows where it would
                    // land. Beyond keeping pointer capture alive, this is the clearer reading — you
                    // can see where the block is *and* where it's going, and a refused drop needs no
                    // animation back because nothing ever left.
                    const dragging = preview?.key === proposal.key;
                    const start = minutesFromTime(proposal.startTime);
                    const duration = durationOf(proposal);
                    const chip = chipFor?.(proposal);
                    return (
                      <div
                        key={proposal.key}
                        role="button"
                        tabIndex={-1}
                        aria-label={`${proposal.title}, ${proposal.startTime} to ${proposal.endTime}. Drag to move, or use the list below.`}
                        onPointerDown={(event) => beginDrag(event, proposal)}
                        className={clsx(
                          "absolute inset-x-0.5 touch-none overflow-hidden rounded border px-1 py-0.5 text-[10px] leading-tight",
                          slotTypeStyles[proposal.type],
                          dragging && "opacity-40",
                          disabled ? "cursor-default" : "cursor-grab active:cursor-grabbing"
                        )}
                        style={{ top: minutesToPx(start - gridStart, PX_PER_HOUR), height: Math.max(10, minutesToPx(duration, PX_PER_HOUR)) }}
                        title={`${proposal.title} · ${chip ?? ""}`}
                      >
                        <span className="block truncate font-medium">{proposal.title}</span>
                        {chip && duration >= 30 ? <span className="block truncate opacity-75">{chip}</span> : null}
                      </div>
                    );
                  })}

                  {/* The drop shadow: where the block would land, in whichever column the pointer is
                      over — including the one it already sits in, since the block itself no longer
                      moves during the gesture. */}
                  {preview && preview.dateKey === dateKey ? (
                    <div
                      className={clsx(
                        "pointer-events-none absolute inset-x-0.5 rounded border-2 border-dashed",
                        preview.valid ? "border-moss-500 bg-moss-500/10" : "border-red-500 bg-red-500/10"
                      )}
                      style={{
                        top: minutesToPx(preview.startMinutes - gridStart, PX_PER_HOUR),
                        height: Math.max(10, minutesToPx(preview.durationMinutes, PX_PER_HOUR))
                      }}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * plan/16 §5.3 — the mandatory non-drag equivalent, and the narrow-screen floor.
 *
 * Every move the grid above supports by pointer is completable here by keyboard alone: Tab to the
 * row, pick a day, type a start time, set a duration, Accept. This is the same standard
 * `components/plan/plan-tray.tsx` already holds itself to (WCAG 2.5.7) — there, every draggable
 * thing has a button doing the same job — and it is deliberately the *primary* rendering rather
 * than a hidden fallback, because it is also the only way to place a proposal the placement search
 * couldn't fit anywhere: such a proposal has no position, so it cannot appear on a grid at all,
 * and before this it could only be dismissed.
 */
export function ProposalInspector({
  proposal,
  weekDateKeys,
  dayLabels,
  offDateKeys,
  decision,
  onPlace,
  onAccept,
  onDismiss,
  disabled = false,
  chip,
  notice,
  invalidReason,
  suggestStart,
  maxMinutes,
  pinOptions,
  pinValue,
  onPin,
  hideAccept = false
}: {
  proposal: WeekProposal;
  weekDateKeys: string[];
  dayLabels: string[];
  offDateKeys: ReadonlySet<string>;
  decision?: ProposalDecision;
  onPlace: (key: string, placement: WeekGridPlacement) => void;
  onAccept: (key: string) => void;
  onDismiss: (key: string) => void;
  disabled?: boolean;
  chip?: string | null;
  /** A start minute that would actually work on `dateKey` — the caller knows what that day already
   *  contains, so it decides. Used when a proposal has no position yet: such a proposal carries
   *  `startTime: "00:00"`, so picking a day without this would place it at midnight and greet the
   *  user with "outside your working window" on the one path that exists for placing work the
   *  search refused. */
  suggestStart?: (dateKey: string, durationMinutes: number) => number;
  /** The sitting cap, so the number input's own spinner can't offer a value the caller will clamp. */
  maxMinutes?: number;
  /** plan/16 — what the caller changed about a requested placement, and why: a duration clamped to
   *  the sitting cap, or trimmed to the room actually free after the start. Information, not an
   *  error — a field that comes back smaller than what was typed has to explain itself, or it reads
   *  as the control being broken. */
  notice?: string;
  /** Why this proposal can't be accepted where it currently sits, if it can't — the caller knows
   *  about the locked layer and the other proposals, so it decides; this only renders the sentence. */
  invalidReason?: string | null;
  /** plan/17 §6.3 — a reading sitting can be pinned to a paper or left open (picked at start).
   *  `""` is "Open"; any other value is a paper id. Absent = not a reading sitting. */
  pinOptions?: { value: string; label: string }[];
  pinValue?: string;
  onPin?: (key: string, paperId: string | null) => void;
  /** plan/17 §7.4 — in Replan mode sittings are accepted together ("Accept replan"), not one by one. */
  hideAccept?: boolean;
}) {
  // An unplaced sitting carries 00:00–00:00; its length is still `durationMinutes`, not the 5-minute floor.
  const span = minutesFromTime(proposal.endTime) - minutesFromTime(proposal.startTime);
  const duration = Math.max(5, span > 0 ? span : proposal.durationMinutes);
  const placed = proposal.fits || Boolean(proposal.startTime && proposal.startTime !== "00:00");

  return (
    // plan/22 W1 — always two lines: what it is, then where it goes. As one wrapping row the controls
    // broke wherever the title's length put them, so day/time/minutes sat on different lines from
    // one row to the next and a column of rows couldn't be scanned.
    <div className="rounded-md bg-ink-50 px-3 py-2 text-xs dark:bg-ink-800">
      <p className="truncate" title={chip ? `${proposal.title} · ${chip}` : proposal.title}>
        {proposal.title}
        {chip ? <span className="ml-1 text-ink-500">· {chip}</span> : null}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
      {pinOptions && onPin ? (
        <select
          className="input w-full py-1 text-xs sm:w-44"
          aria-label={`Paper for ${proposal.title}`}
          value={pinValue ?? ""}
          disabled={disabled}
          onChange={(event) => onPin(proposal.key, event.target.value || null)}
        >
          <option value="">Open — pick at start</option>
          {pinOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : null}
      <select
        className="input w-28 min-w-0 py-1 text-xs"
        aria-label={`Day for ${proposal.title}`}
        value={placed ? proposal.dateKey : ""}
        disabled={disabled}
        onChange={(event) =>
          onPlace(proposal.key, {
            dateKey: event.target.value,
            startMinutes: placed ? minutesFromTime(proposal.startTime) : suggestStart?.(event.target.value, duration) ?? minutesFromTime(proposal.startTime),
            durationMinutes: duration
          })
        }
      >
        {!placed ? <option value="">Pick a day</option> : null}
        {weekDateKeys.map((dateKey, index) => (
          <option key={dateKey} value={dateKey} disabled={offDateKeys.has(dateKey)}>
            {dayLabels[index]} {dateKey.slice(5)}
            {offDateKeys.has(dateKey) ? " (off)" : ""}
          </option>
        ))}
      </select>
      <TypedTimeInput
        className="input w-16 py-1 text-xs sm:w-20"
        value={placed ? proposal.startTime : ""}
        disabled={disabled || !placed}
        onChange={(time) => onPlace(proposal.key, { dateKey: proposal.dateKey, startMinutes: minutesFromTime(time), durationMinutes: duration })}
      />
      <label className="flex items-center gap-1">
        <input
          className="input w-14 py-1 text-xs sm:w-16"
          type="number"
          min={5}
          step={5}
          max={maxMinutes}
          aria-label={`Minutes for ${proposal.title}`}
          value={duration}
          disabled={disabled}
          onChange={(event) =>
            onPlace(proposal.key, {
              dateKey: proposal.dateKey,
              startMinutes: minutesFromTime(proposal.startTime),
              durationMinutes: Math.max(5, Number(event.target.value))
            })
          }
        />
        <span className="text-ink-500">min</span>
      </label>
      {decision ? (
        <span className="text-ink-500">{decision}</span>
      ) : (
        // Kept together, so on a phone they wrap as a pair rather than leaving Dismiss on a row of its own.
        <span className="ml-auto flex shrink-0 gap-2">
          {!hideAccept ? (
            <button
              className="btn-secondary px-2 py-1"
              onClick={() => onAccept(proposal.key)}
              disabled={disabled || !placed || Boolean(invalidReason)}
              title={invalidReason ?? undefined}
            >
              Accept
            </button>
          ) : null}
          <button className="btn-secondary px-2 py-1" onClick={() => onDismiss(proposal.key)} disabled={disabled}>
            Dismiss
          </button>
        </span>
      )}
      </div>
      {invalidReason ? <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">{invalidReason}</p> : null}
      {notice && !invalidReason ? <p className="mt-1 text-[11px] text-ink-500">{notice}</p> : null}
    </div>
  );
}
