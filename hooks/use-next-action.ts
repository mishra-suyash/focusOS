"use client";

import { limit, orderBy } from "firebase/firestore";
import { useMemo } from "react";
import { useFocusSession } from "@/components/focus-session-provider";
import { useReadingPicker } from "@/components/reading-picker";
import { useCourseCheckpoints } from "@/hooks/use-course-checkpoints";
import { useDay } from "@/hooks/use-day";
import { useEarlyStart } from "@/hooks/use-early-start";
import { useFeatures } from "@/hooks/use-features";
import { useLiveLoadIndex } from "@/hooks/use-live-load-index";
import { useRevisionCounts } from "@/hooks/use-revision-counts";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useUserSettings } from "@/hooks/use-user-settings";
import { plannableTasks } from "@/lib/courses";
import { scheduleDayKey, sessionSlotDayKey, weekDates, weekStartKey } from "@/lib/dates";
import { pickNextAction, type NextAction } from "@/lib/next-action";
import { describeObjective, sittingStartArgs, type SittingStartArgs } from "@/lib/objectives";
import { defaultVariant } from "@/lib/early-start";
import { currentMinute, getActiveSlot, getNextSlot, minutesFromTime, REST_SLOT_TYPES, sortedSlots } from "@/lib/schedule";
import { dayShapeWindows } from "@/lib/weekplan";
import type { Course, DailySchedule, Goal, Paper, PomodoroSession, ScheduleSlot, Task } from "@/types";

/** Exactly `startFocus`'s parameter shape (components/focus-session-provider.tsx). */
export type FocusStartArgs = SittingStartArgs;

/**
 * plan/16 §5.7 — "what to do next", and the correctly-sized, correctly-attributed session that
 * starts it, computed once for every surface that shows it.
 *
 * The dashboard's Up next card and the floating widget's new `nextAction` card must agree, and the
 * only way two surfaces agree is by not computing the same thing twice — the same reasoning that
 * produced `useLiveLoadIndex`. The PiP window is a React portal into the parent document's tree, so
 * this hook works there unchanged.
 *
 * `startArgs` is the §5.5 half: a session started from a block arms what is *left* of that sitting
 * (its planned minutes minus real logged coverage), and carries the block's course, bucket, paper
 * and pass — `describeObjective`'s `attribution` is deliberately shaped as `startFocus`'s argument
 * object, so there is no per-objective branching here.
 */
export function useNextAction(todayKey: string): {
  action: NextAction | null;
  startArgs: FocusStartArgs | null;
  /** The block active *now* (never the next one — `startArgs` above can be either), and how to start
   *  it: the focus timer's Start and the floating widget's Play arm this, so they do exactly what the
   *  Now card's "Start focus" does. Null for no active block or a class. */
  active: { slot: ScheduleSlot; startArgs: FocusStartArgs } | null;
  /** Starts a sitting on a block the way the Now card does: a reading block goes through the reading
   *  picker (pass bookkeeping, the reader), anything else arms `startFocus` directly. */
  startSitting: (slot: ScheduleSlot, startArgs: FocusStartArgs) => void;
} {
  const { startFocus } = useFocusSession();
  const { startReadingSlot } = useReadingPicker();
  const { enabledModules } = useFeatures();
  const { settings } = useUserSettings();
  const { items: tasks } = useUserCollection<Task>("tasks", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: sessions } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [orderBy("completedAt", "desc"), limit(200)], []));
  const { items: dailySchedules } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [orderBy("updatedAt", "desc")], []));
  const { items: courses } = useUserCollection<Course>("courses", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: papers } = useUserCollection<Paper>("papers", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: goals } = useUserCollection<Goal>("goals", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { allCheckpoints } = useCourseCheckpoints(courses);
  const { dueCount } = useRevisionCounts(todayKey);
  const loadIndex = useLiveLoadIndex(todayKey);
  const earlyStart = useEarlyStart();

  const clockDay = scheduleDayKey();
  const { day: clockDayRecord } = useDay(clockDay);
  const slots = sortedSlots(dailySchedules.find((item) => item.dateKey === clockDay)?.slots ?? []);
  const minute = currentMinute();
  const action = pickNextAction({
    checkpoints: allCheckpoints,
    dueRevisionCount: dueCount,
    // plan/16 — never recommend work from a course the user has dropped. `pickNextAction` itself
    // stays unaware of courses: it is a pure cascade over whatever it is handed, and filtering here
    // keeps that true rather than threading course status into it.
    tasks: plannableTasks(tasks, courses),
    loadIndexValue: loadIndex.value,
    todayKey,
    weekEndKey: weekDates(weekStartKey())[6],
    enabledModules,
    activeSlot: getActiveSlot(slots, minute),
    nextSlot: getNextSlot(slots, minute),
    minute,
    isDayOff: Boolean(clockDayRecord?.dayOff),
    // Only a day shape limits Up next: without one, the working window was never meant as a hard cutoff.
    workWindows: dayShapeWindows(settings.dayShape) ?? undefined
  });

  const todaysSessions = sessions.filter((session) => sessionSlotDayKey(session) === clockDay);
  const ctx = { courses, papers, checkpoints: allCheckpoints, tasks, goals };
  const argsFor = (slot: ScheduleSlot) => sittingStartArgs(slot, describeObjective(slot, ctx), todaysSessions);

  const activeSlot = getActiveSlot(slots, minute);
  const active = activeSlot && activeSlot.type !== "class" && !REST_SLOT_TYPES.has(activeSlot.type) ? { slot: activeSlot, startArgs: argsFor(activeSlot) } : null;

  function startSitting(slot: ScheduleSlot, startArgs: FocusStartArgs) {
    // A block whose time hasn't come yet (Up next's "starts in 10 minutes") is moved to start now
    // first, the same move the Now card and the early-finish prompt make, so the sitting isn't logged
    // against a block the timeline still shows as upcoming. Extend when it fits the sitting cap.
    const offer = earlyStart.offer;
    if (minutesFromTime(slot.startTime) > currentMinute() && offer?.next.id === slot.id) {
      void earlyStart.start(defaultVariant(offer));
      return;
    }
    if (slot.type === "reading") {
      void startReadingSlot(slot, { papers, sessions: todaysSessions, minutes: startArgs.minutes });
      return;
    }
    startFocus(startArgs);
  }

  const slot = action?.slot;
  let startArgs = slot && slot.type !== "class" && !REST_SLOT_TYPES.has(slot.type) ? argsFor(slot) : null;
  // An upcoming block starts by being moved to now (`startSitting` above), so its Start label names
  // the length it will actually run, not the length it has before the move.
  const early = earlyStart.offer;
  if (startArgs && slot && early?.next.id === slot.id && minutesFromTime(slot.startTime) > minute) {
    const shape = defaultVariant(early) === "extend" && early.extend ? early.extend : early.sameLength;
    startArgs = { ...startArgs, minutes: shape.minutes };
  }
  return { action, startArgs, active, startSitting };
}
