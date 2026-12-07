"use client";

import Link from "next/link";
import { Lock, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MoreOptions } from "@/components/more-options";
import { TypedTimeInput } from "@/components/plan/typed-time-input";
import { describeObjective, objectiveChipText } from "@/lib/objectives";
import { isActivePaper, nextReadingPass, PASS_LABELS, readingOrder } from "@/lib/papers";
import { taskBucketLabels, taskBuckets } from "@/lib/options";
import { resolveSlotTrack, TRACK_LABELS, TRACKS } from "@/lib/track";
import { isLockedSlot, minutesFromTime, minutesToTime, isRestLikeSlot, REST_SLOT_TYPES, withFocus, slotTypeLabels, userSelectableSlotTypes } from "@/lib/schedule";
import { categoryForSlotType, MINUTES_PER_DAY, newOverlap } from "@/lib/timeline";
import type { Checkpoint, Course, Goal, Paper, ScheduleSlot, ScheduleSlotType, Task, Track } from "@/types";
import { isOpenTask } from "@/lib/tasks";
import { todayKey } from "@/lib/dates";

/**
 * plan/05.FocusOS-v2-Plan-Day-Timeline.md §4.3 — opens for whichever block is selected in TimeGrid.
 * Deliberately "reusing current field components" per DP1's own scope line: the same fields the
 * old stacked SlotEditor had (type select, note, status, tasks), not yet the chip-row /
 * collapsed-note / auto-status redesign §4.3's "New" column describes for a later phase once the
 * inspector's visuals are the thing being worked on.
 *
 * DP2 adds §6's inline validation ("end after start, no overlap") to the two time fields — the
 * only fields that can violate an invariant the rest of the app depends on — and D2's lock: a
 * locked block's (class, or a materialized routine block — `isLockedSlot`, lib/schedule.ts) times
 * aren't editable here either (matching TimeGrid's drag lock), and it can't be deleted here either
 * (Routine-Blocks spec D5) — a link takes you to edit the course/routine settings instead.
 */
export function BlockInspector({
  slot,
  allSlots,
  tasks,
  courses,
  papers = [],
  checkpoints = [],
  goals = [],
  onChange,
  onDelete,
  autoFocusTitle = false
}: {
  slot: ScheduleSlot;
  /** Every block on this day, including `slot` itself — needed to check "no overlap" on a typed time edit. */
  allSlots: ScheduleSlot[];
  tasks: Task[];
  /** Phase 1 (plan/14 §11) — gates the course/bucket picker below: only rendered when the user has
   *  courses at all, the same conditional `TaskForm`'s course select already uses. */
  courses: Course[];
  /** plan/16 §5.2 — context for the objective chip. All optional: `describeObjective` still returns
   *  the objective's *label* without them ("Paper reading", "Prep"), it just can't name the specific
   *  paper or checkpoint, so a caller that doesn't load them degrades to the label rather than
   *  showing nothing. */
  papers?: Paper[];
  checkpoints?: Checkpoint[];
  goals?: Goal[];
  onChange: (slot: ScheduleSlot) => void;
  onDelete: () => void;
  /** Create → type → done (§4.3) — the parent should give this component `key={slot.id}` so a fresh selection remounts it and this one-time mount effect fires again. */
  autoFocusTitle?: boolean;
}) {
  const selectedTaskIds = new Set(slot.assignedTaskIds ?? []);
  const openTasks = tasks.filter((task) => isOpenTask(task, todayKey()));
  const titleRef = useRef<HTMLInputElement>(null);
  const [timeError, setTimeError] = useState<string | null>(null);
  const isLocked = isLockedSlot(slot);
  const isClass = slot.type === "class";
  // plan/16 §5.2 — what this block is for, and its "3 of 7" when it is one sitting of a split.
  const objective = describeObjective(slot, { courses, papers, checkpoints, tasks, goals });
  const chip = objectiveChipText(slot, objective);

  useEffect(() => {
    if (autoFocusTitle) titleRef.current?.focus();
  }, []);

  /**
   * A new start moves the block and keeps its length; a new end resizes it. Changing the start used to
   * resize too, so moving 10:00–11:00 to 14:00 meant passing through "End must be after start" or a
   * 10:00–15:00 that overlapped everything in between, and the block couldn't get there at all.
   */
  function commitTime(field: "startTime" | "endTime", value: string): boolean {
    const length = minutesFromTime(slot.endTime) - minutesFromTime(slot.startTime);
    const start = field === "startTime" ? minutesFromTime(value) : minutesFromTime(slot.startTime);
    const end = field === "startTime" ? start + length : minutesFromTime(value);
    if (end <= start) {
      setTimeError("End must be after start.");
      return false;
    }
    if (end > MINUTES_PER_DAY) {
      setTimeError("That runs past midnight.");
      return false;
    }
    const hit = newOverlap(allSlots, slot.id, start, end);
    if (hit) {
      setTimeError(`That overlaps ${hit.title} (${hit.startTime}–${hit.endTime}).`);
      return false;
    }
    setTimeError(null);
    onChange({ ...slot, startTime: minutesToTime(start), endTime: minutesToTime(end) });
    return true;
  }

  return (
    <div className="space-y-3">
      {isLocked ? (
        <div className="flex items-center gap-2 rounded-md border border-fuchsia-500/40 bg-fuchsia-500/10 px-2.5 py-2 text-xs text-fuchsia-800 dark:text-fuchsia-200">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">{isClass ? "Class block — locked here." : "Routine block — locked here."}</span>
          <Link href={isClass ? "/courses" : "/settings/routine"} className="font-medium underline">
            {isClass ? "Edit course schedule" : "Edit in Settings"}
          </Link>
        </div>
      ) : null}
      <input
        ref={titleRef}
        className="input"
        value={slot.title}
        onChange={(event) => onChange({ ...slot, title: event.target.value })}
        placeholder="Block title"
      />
      {chip ? (
        <p className="-mt-1 text-xs font-medium text-moss-700 dark:text-moss-400">
          {objective?.href ? (
            <Link href={objective.href} className="underline decoration-dotted">
              {chip}
            </Link>
          ) : (
            chip
          )}
        </p>
      ) : null}
      {slot.type === "reading" && !isLocked ? (
        // plan/17 §9 — pin this sitting to a paper, or leave it open (picked when it starts).
        <label className="block text-xs text-ink-500">
          Paper
          <select
            className="input mt-1"
            value={slot.objectiveRef?.kind === "paper" ? slot.objectiveRef.id : ""}
            onChange={(event) => {
              const paper = papers.find((item) => item.id === event.target.value);
              if (!paper) {
                onChange({ ...slot, objectiveRef: { kind: "readingHabit" }, title: slot.objectiveRef?.kind === "paper" ? "Reading" : slot.title });
                return;
              }
              const passNo = nextReadingPass(paper) ?? undefined;
              onChange({
                ...slot,
                objectiveRef: { kind: "paper", id: paper.id, ...(passNo ? { passNo } : {}) },
                title: passNo ? `${PASS_LABELS[passNo]}: ${paper.title}` : `Reading: ${paper.title}`
              });
            }}
          >
            <option value="">Open — pick at start</option>
            {papers
              .filter((paper) => isActivePaper(paper) || (slot.objectiveRef?.kind === "paper" && slot.objectiveRef.id === paper.id))
              .sort(readingOrder)
              .map((paper) => (
                <option key={paper.id} value={paper.id}>
                  {paper.title}
                </option>
              ))}
          </select>
        </label>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <TypedTimeInput value={slot.startTime} onChange={(startTime) => commitTime("startTime", startTime)} disabled={isLocked} />
        <TypedTimeInput value={slot.endTime} onChange={(endTime) => commitTime("endTime", endTime)} disabled={isLocked} />
      </div>
      {timeError ? <p className="text-xs text-red-600 dark:text-red-400">{timeError}</p> : null}
      <select
        className="input"
        value={slot.type}
        disabled={isLocked}
        onChange={(event) => onChange({ ...slot, type: event.target.value as ScheduleSlotType })}
      >
        {userSelectableSlotTypes.map((type) => (
          <option key={type} value={type}>
            {slotTypeLabels[type]}
          </option>
        ))}
      </select>
      {!isLocked ? (
        <label className="flex items-center gap-2 text-xs text-ink-500" title="Held time that isn't certain yet. Other blocks may go on top of it, and planning can still use it.">
          <input type="checkbox" checked={Boolean(slot.tentative)} onChange={(event) => onChange({ ...slot, tentative: event.target.checked || undefined })} />
          Tentative (time not confirmed; other blocks can still go here)
        </label>
      ) : null}
      {!isLocked && !isClass && !REST_SLOT_TYPES.has(slot.type) && slot.type !== "meeting" ? (
        <label className="flex items-start gap-2 text-xs text-ink-500" title="Cognitive work that produces output needs focus. An errand like a haircut doesn't: with this off there's no focus timer, and the block stays out of Workload, the day score and the streak.">
          <input className="mt-0.5" type="checkbox" checked={!slot.noFocus} onChange={(event) => onChange(withFocus(slot, event.target.checked))} />
          <span>
            Needs focus
            <span className="block text-ink-400">Off for errands (a haircut): no timer, not counted in Workload or the streak.</span>
          </span>
        </label>
      ) : null}
      {!isLocked && !isClass ? (
        <label className="flex items-center gap-2 text-xs text-ink-500" title="What kind of work this is. Focus sessions in the block take it. Degree, fitness, personal and tooling work stays out of Workload.">
          <span className="shrink-0">Track</span>
          <select
            className="input py-1 text-xs"
            value={slot.track ?? ""}
            aria-label="Track"
            onChange={(event) => {
              const track = event.target.value as Track | "";
              const { track: _drop, trackSource: _dropSource, ...rest } = slot;
              onChange(track ? { ...rest, track, trackSource: "user" } : rest);
            }}
          >
            <option value="">{`Automatic${resolveSlotTrack(slot).track ? ` (${TRACK_LABELS[resolveSlotTrack(slot).track!]})` : " (unclassified)"}`}</option>
            {TRACKS.map((track) => (
              <option key={track} value={track}>{TRACK_LABELS[track]}</option>
            ))}
          </select>
        </label>
      ) : null}
      {slot.type === "meeting" ? (
        <input
          className="input"
          value={slot.meeting?.attendees?.join(", ") ?? ""}
          onChange={(event) => {
            const attendees = event.target.value.split(",").map((name) => name.trimStart());
            onChange({ ...slot, meeting: { ...slot.meeting, attendees: attendees.some((name) => name.trim()) ? attendees : undefined } });
          }}
          placeholder="With (comma-separated)"
          aria-label="Meeting attendees"
        />
      ) : null}
      <MoreOptions>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-[1fr_180px]">
          <textarea
            className="input min-h-20"
            value={slot.note ?? ""}
            onChange={(event) => onChange({ ...slot, note: event.target.value })}
            placeholder="Optional note"
          />
          <select
            className="input"
            value={slot.status}
            onChange={(event) => {
              const status = event.target.value as ScheduleSlot["status"];
              // A rescheduled original set back to Upcoming or Completed counts again (plan/20 §3).
              onChange({ ...slot, status, ...(status !== "skipped" ? { rescheduledTo: undefined } : {}) });
            }}
          >
            <option value="upcoming">Upcoming</option>
            <option value="completed">Completed</option>
            <option value="skipped">Skipped</option>
          </select>
        </div>
        {courses.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-ink-500">
              Course
              <select
                className="input mt-1"
                value={slot.courseId ?? ""}
                onChange={(event) => {
                  const courseId = event.target.value || undefined;
                  // plan/14 §6.1 — a hand-made block tagged with a course/bucket attributes itself
                  // for the rest of the week the same way a weekly-planner-proposed block does; no
                  // course selected means no bucket either.
                  onChange({ ...slot, courseId, bucket: courseId ? slot.bucket : undefined });
                }}
              >
                <option value="">No course</option>
                {courses.map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.code ? `${course.code} · ${course.name}` : course.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-ink-500">
              Bucket
              <select
                className="input mt-1"
                value={slot.bucket ?? ""}
                disabled={!slot.courseId}
                onChange={(event) => onChange({ ...slot, bucket: (event.target.value || undefined) as ScheduleSlot["bucket"] })}
              >
                <option value="">No bucket</option>
                {taskBuckets.map((bucket) => (
                  <option key={bucket} value={bucket}>
                    {taskBucketLabels[bucket]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
        <div>
          <p className="label mb-2">Assigned tasks</p>
          <div className="grid max-h-44 gap-2 overflow-auto rounded-md bg-ink-50 p-3 dark:bg-ink-800 sm:grid-cols-2">
            {openTasks.map((task) => (
              <label key={task.id} className="flex items-start gap-2 text-sm">
                <input
                  className="mt-1"
                  type="checkbox"
                  checked={selectedTaskIds.has(task.id)}
                  onChange={(event) => {
                    const next = new Set(selectedTaskIds);
                    if (event.target.checked) next.add(task.id);
                    else next.delete(task.id);
                    onChange({ ...slot, assignedTaskIds: Array.from(next) });
                  }}
                />
                <span>{task.title}</span>
              </label>
            ))}
            {openTasks.length === 0 ? <p className="text-sm text-ink-500">No open tasks to assign.</p> : null}
          </div>
        </div>
      </MoreOptions>
      {/* Not for sleep, meals, breaks or free time — same rule as the Now card. */}
      {!isRestLikeSlot(slot) ? (
        <Link
          href={`/dashboard?${new URLSearchParams({
            startFocus: "1",
            label: slot.title,
            category: categoryForSlotType(slot.type),
            slotId: slot.id,
            ...(slot.courseId ? { courseId: slot.courseId } : {}),
            ...(slot.bucket ? { bucket: slot.bucket } : {})
          }).toString()}`}
          className="btn-secondary w-full py-1.5 text-xs"
        >
          <Play className="h-3.5 w-3.5" />
          Start focus session
        </Link>
      ) : null}
      {!isLocked ? (
        <button className="btn-secondary w-full py-1.5 text-xs text-red-600" onClick={onDelete}>
          Delete block
        </button>
      ) : null}
    </div>
  );
}
