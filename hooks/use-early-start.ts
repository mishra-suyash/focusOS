"use client";

import { limit, orderBy } from "firebase/firestore";
import { useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useFocusSession } from "@/components/focus-session-provider";
import { useReadingPicker } from "@/components/reading-picker";
import { useToast } from "@/components/toast-host";
import { useCourseCheckpoints } from "@/hooks/use-course-checkpoints";
import { useCurrentMinute } from "@/hooks/use-current-minute";
import { triggerGoogleCalendarPush } from "@/hooks/use-day-autosave";
import { useDay } from "@/hooks/use-day";
import { useFeatures } from "@/hooks/use-features";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useUserSettings } from "@/hooks/use-user-settings";
import { scheduleDayKey, sessionSlotDayKey } from "@/lib/dates";
import { openedDaySlots, type DayLayerSources } from "@/lib/day-layers";
import { earlyStartOffer, type EarlyStartOffer, type EarlyStartVariant } from "@/lib/early-start";
import { cueKeys } from "@/lib/cues";
import { startBlockEarly } from "@/lib/firestore";
import { claimCue } from "@/lib/notify";
import { describeObjective, sittingStartArgs } from "@/lib/objectives";
import { currentMinute } from "@/lib/schedule";
import { sittingBounds } from "@/lib/timeline";
import type { Course, DailySchedule, Goal, Paper, PomodoroSession, RecurringTaskTemplate, ScheduleSlot, Task, Term } from "@/types";

/**
 * The early-start offer for right now (`lib/early-start.ts`), and the action that takes it: move the
 * next block so it starts now, then start its sitting exactly as the Now card's Start would (a reading
 * block through the reading picker, anything else through `startFocus` with `sittingStartArgs`).
 *
 * Reads the day as the app opens it (`openedDaySlots`), not just the saved doc, so a routine or class
 * block missing from the saved plan still stops a move into it. No offer on a day off, on a closed
 * day, before everything has loaded, or while a focus session is in progress.
 */
export function useEarlyStart(): {
  offer: EarlyStartOffer | null;
  /** Everything the offer depends on has loaded: a null offer then really means "nothing to offer". */
  loaded: boolean;
  busy: boolean;
  maxChunkMinutes: number;
  /** Today's saved blocks and focus sessions, as the offer saw them. */
  savedSlots: ScheduleSlot[];
  todaysSessions: PomodoroSession[];
  /** Moves the block and starts it. Resolves true when it did. */
  start: (variant: EarlyStartVariant) => Promise<boolean>;
} {
  const { user } = useAuth();
  const toast = useToast();
  const { focusInProgress, startFocus } = useFocusSession();
  const { startReadingSlot } = useReadingPicker();
  const { isEnabled } = useFeatures();
  const { settings, loaded: settingsLoaded } = useUserSettings();
  const minute = useCurrentMinute();
  const clockDay = scheduleDayKey();
  const { day, loading: dayLoading } = useDay(clockDay);
  const [busy, setBusy] = useState(false);

  const { items: schedules, loading: schedulesLoading } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [orderBy("updatedAt", "desc")], []));
  const { items: sessions, loading: sessionsLoading } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [orderBy("completedAt", "desc"), limit(200)], []));
  const { items: terms, loading: termsLoading } = useUserCollection<Term>("terms", useMemo(() => [orderBy("startDate", "desc")], []));
  const { items: courses, loading: coursesLoading } = useUserCollection<Course>("courses", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: templates, loading: templatesLoading } = useUserCollection<RecurringTaskTemplate>("recurringTaskTemplates", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: tasks } = useUserCollection<Task>("tasks", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: papers } = useUserCollection<Paper>("papers", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: goals } = useUserCollection<Goal>("goals", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { allCheckpoints } = useCourseCheckpoints(courses);

  const loaded = settingsLoaded && !dayLoading && !schedulesLoading && !sessionsLoading && !termsLoading && !coursesLoading && !templatesLoading;
  const sources: DayLayerSources = { terms, courses, templates, settings, coursesEnabled: isEnabled("courses") };
  const saved = schedules.find((item) => item.dateKey === clockDay)?.slots ?? [];
  const todaysSessions = sessions.filter((session) => sessionSlotDayKey(session) === clockDay);
  const bounds = sittingBounds(settings);
  const closed = Boolean(day?.closedAt || day?.session?.endedAt || day?.dayOff);

  const offer = loaded && user && !closed && !focusInProgress && saved.length > 0 ? earlyStartOffer(openedDaySlots(clockDay, saved, sources), minute, todaysSessions, bounds) : null;

  async function start(variant: EarlyStartVariant): Promise<boolean> {
    if (!user || !offer || busy) return false;
    setBusy(true);
    try {
      const result = await startBlockEarly(
        user.uid,
        clockDay,
        { nextId: offer.next.id, currentId: offer.current?.slot.id, variant },
        { minute: currentMinute(), sessionsOnDate: todaysSessions, bounds, openDay: (slots) => openedDaySlots(clockDay, slots, sources) }
      );
      if ("refusal" in result) {
        toast({ tone: "error", message: `Couldn't start it early: ${result.refusal}` });
        return false;
      }
      triggerGoogleCalendarPush();
      const slot = result.slot;
      // The block now starts this minute, so the workday provider's next tick would announce "<title>
      // starting." for a sitting the person has just started themselves. Claim that notification first.
      void claimCue(`n:${cueKeys.blockStart(clockDay, slot.id)}`);
      // The moved block, not the offer's copy: its new length is what the timer arms.
      const args = sittingStartArgs(slot, describeObjective(slot, { courses, papers, checkpoints: allCheckpoints, tasks, goals }), todaysSessions);
      if (slot.type === "reading") void startReadingSlot(slot, { papers, sessions: todaysSessions, minutes: args.minutes });
      else startFocus(args);
      const ended = offer.current ? ` ${offer.current.slot.title} ended at ${slot.startTime}${offer.current.markDone ? " as done" : ""}.` : "";
      toast({ message: `${slot.title} now ${slot.startTime}–${slot.endTime}.${ended}` });
      return true;
    } catch (error) {
      console.error("[early-start] moving the block failed", error);
      toast({ tone: "error", message: "Couldn't move the block. Nothing changed." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { offer, loaded, busy, start, maxChunkMinutes: bounds.maxChunkMinutes, savedSlots: saved, todaysSessions };
}
