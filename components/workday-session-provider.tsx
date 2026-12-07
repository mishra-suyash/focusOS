"use client";

import { parseISO } from "date-fns";
import { orderBy, where } from "firebase/firestore";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useDay } from "@/hooks/use-day";
import { useUserSettings } from "@/hooks/use-user-settings";
import { blockStartNotificationsOn, cueEnabled, cueKeys, reminderClaimWindowMs, resolveSounds } from "@/lib/cues";
import { scheduleDayKey, sessionDayKey, sessionSlotDayKey, setDayEnd, todayKey, weekStartKey } from "@/lib/dates";
import { courseSlotsForDate } from "@/lib/courses";
import { deliverCue, notificationsAllowed } from "@/lib/notify";
import { DEFAULT_ROUTINE_BLOCKS, routineSlotsForDate } from "@/lib/routine";
import {
  endWorkdaySession,
  fetchCollection,
  fetchCourseCheckpoints,
  fetchCourseClassLogs,
  recordBreak,
  recordHydration,
  saveDailySchedule,
  saveDayFields,
  snoozeReminder,
  startWorkdaySession,
  subscribeDoc,
  undoEndWorkdaySession
} from "@/lib/firestore";
import { isModuleEnabled } from "@/lib/features";
import { buildLoadIndexSnapshot, loadIndexScope } from "@/lib/loadindex";
import { currentMinute, getActiveSlot, isRestLikeSlot, minutesFromTime, REST_SLOT_TYPES, scheduleFromTemplate, sortedSlots } from "@/lib/schedule";
import { materializeBuiltinDayTemplate, resolvePackBreakDayTemplate, resolvePackWorkdayTemplate } from "@/lib/templates/builtin";
import { isBreakMode, degreeCourseIds } from "@/lib/terms";
import { computeDayScore, isScoredSitting } from "@/lib/gamify";
import { isLoadExcluded } from "@/lib/track";
import { slotAutoStatus } from "@/lib/tracking";
import { finishedWorkNotice, withoutFinishedWork } from "@/lib/plan-release";
import { sittingBounds, splitLongBlocks } from "@/lib/timeline";
import { isPlannerMade, weeklyPlanningSlotForDate } from "@/lib/weekplan";
import { plannedWorkOf } from "@/lib/planned-work";
import type { Course, DailySchedule, DayTemplate, Goal, Paper, PomodoroSession, RevisionItem, ScheduleSlot, Term, WeeklyReview } from "@/types";

function slotsOverlap(a: ScheduleSlot, b: ScheduleSlot) {
  return minutesFromTime(a.startTime) < minutesFromTime(b.endTime) && minutesFromTime(b.startTime) < minutesFromTime(a.endTime);
}


export interface ReminderEvent {
  kind: "hydration" | "break";
  message: string;
  firedAt: number;
}

interface WorkdaySessionContextValue {
  session: { startedAt?: string; endedAt?: string; hydrationCount: number; breaksTaken: number } | null;
  active: boolean;
  starting: boolean;
  start: () => Promise<void>;
  end: () => Promise<void>;
  /** F11 (plan §11.2) — reverses `end()`'s `session.endedAt` write; the caller owns the 10-second undo window/toast. */
  undoEnd: () => Promise<void>;
  reminder: ReminderEvent | null;
  acknowledgeReminder: () => void;
  dismissReminder: () => void;
  /** One-time notice from the day-start flow (F1 built-in fallback used, F3 class-overlap blocks
   *  skipped, or plan/14 §7.3's "no weekly plan" prompt). */
  startDayNotice: string | null;
  /** plan/14 §7.3 S5 — set alongside `startDayNotice` only for the "no weekly plan" prompt, so the
   *  banner can offer a one-click way to fix it rather than just naming the problem. */
  startDayLink: { href: string; label: string } | null;
  dismissStartDayNotice: () => void;
  hydrationMinutes: number;
  breakMinutes: number;
  setHydrationMinutes: (minutes: number) => void;
  setBreakMinutes: (minutes: number) => void;
}

const WorkdaySessionContext = createContext<WorkdaySessionContextValue | null>(null);

export function WorkdaySessionProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const today = todayKey();
  // Reminders follow the blocks on the clock, which past midnight may be a day ahead of `today`.
  const clockDay = scheduleDayKey();
  const { day } = useDay(today);
  const { day: clockDayRecord } = useDay(clockDay);
  const { settings, loaded: settingsLoaded, update: updateSettings } = useUserSettings();
  useEffect(() => {
    if (settingsLoaded) setDayEnd(settings.dayEndsAt);
  }, [settingsLoaded, settings.dayEndsAt]);
  const [starting, setStarting] = useState(false);
  const [schedule, setSchedule] = useState<DailySchedule | null>(null);
  const [reminder, setReminder] = useState<ReminderEvent | null>(null);
  const [startDayNotice, setStartDayNotice] = useState<string | null>(null);
  const [startDayLink, setStartDayLink] = useState<{ href: string; label: string } | null>(null);
  const lastHydrationRef = useRef<number>(0);
  const lastActiveSlotIdRef = useRef<string | null>(null);
  const lastBreakRef = useRef<number>(0);

  const session = day?.session ?? null;

  useEffect(() => {
    if (!user) {
      setSchedule(null);
      return;
    }
    return subscribeDoc<DailySchedule>(user.uid, "dailySchedules", clockDay, setSchedule);
  }, [user, clockDay]);

  useEffect(() => {
    if (!session?.startedAt) return;
    const startedAtMs = new Date(session.startedAt).getTime();
    lastHydrationRef.current = session.lastHydrationAt ? new Date(session.lastHydrationAt).getTime() : startedAtMs;
    lastBreakRef.current = session.lastBreakPromptAt ? new Date(session.lastBreakPromptAt).getTime() : startedAtMs;
  }, [session?.startedAt, session?.lastHydrationAt, session?.lastBreakPromptAt]);

  // plan/18 F2 — "Did it" and "Skip" both write these timestamps (`recordHydration`/`snoozeReminder`),
  // so a reminder answered in another tab is over in this one too, not left on screen to answer twice.
  useEffect(() => {
    if (session?.lastHydrationAt) setReminder((current) => (current?.kind === "hydration" ? null : current));
  }, [session?.lastHydrationAt]);
  useEffect(() => {
    if (session?.lastBreakPromptAt) setReminder((current) => (current?.kind === "break" ? null : current));
  }, [session?.lastBreakPromptAt]);

  const active = Boolean(session?.startedAt && !session?.endedAt);

  // Read by the interval callbacks below, so a settings or day change doesn't restart their 30-second
  // clocks — a restart on every render could postpone a reminder indefinitely.
  const reminderRef = useRef<ReminderEvent | null>(null);
  const cueSettingsRef = useRef({ settings, today, clockDay, dayOff: Boolean(day?.dayOff) });
  useEffect(() => {
    reminderRef.current = reminder;
  }, [reminder]);
  useEffect(() => {
    cueSettingsRef.current = { settings, today, clockDay, dayOff: Boolean(day?.dayOff) };
  }, [settings, today, clockDay, day?.dayOff]);

  const fireReminder = useCallback((kind: ReminderEvent["kind"], message: string) => {
    // plan/18 F1 — once per reminder. The interval below keeps qualifying every 30 seconds until the
    // reminder is answered; this used to raise a fresh OS notification on each of those ticks.
    if (reminderRef.current) return;
    const event: ReminderEvent = { kind, message, firedAt: Date.now() };
    reminderRef.current = event;
    setReminder(event);
    const { settings: current, today: dateKey, dayOff } = cueSettingsRef.current;
    const sounds = resolveSounds(current.sounds);
    const key = cueKeys.reminder(kind, dateKey);
    // plan/18 F2 — every tab reaches the same reminder; one of them speaks for all.
    void deliverCue({
      key,
      windowMs: reminderClaimWindowMs(kind === "hydration" ? current.hydrationMinutes : current.breakMinutes),
      sound: cueEnabled(sounds, "reminder", { dayOff }) ? { cue: "reminder", volume: sounds.volume } : undefined,
      notification: { body: message, tag: key }
    });
  }, []);

  useEffect(() => {
    if (!active) return;
    // Seed with whatever's active right now — otherwise the ref's initial `null` would make the
    // very first tick treat an already-in-progress block as "just starting" and fire a spurious
    // notification for it.
    lastActiveSlotIdRef.current = schedule ? (getActiveSlot(sortedSlots(schedule.slots))?.id ?? null) : null;
    const id = window.setInterval(() => {
      const now = Date.now();

      // plan/14 §7.3 — block transitions: when the active block changes, fire a notification for
      // the new one. Deliberately just the notification here, not a live re-run of §6.5's
      // `slotAutoStatus` on the block that just ended — that already runs at two points
      // (`FocusSessionProvider`'s finalize, and `end()` below), and the day wrap-up's "Blocks that
      // timed out" card (components/uncovered-blocks-review.tsx) catches anything still uncovered.
      if (schedule) {
        const currentActive = getActiveSlot(sortedSlots(schedule.slots));
        // plan/18 F3 — behind its own setting (absent = on, as before), and never for the blocks the
        // reminders already treat as rest: "Sleep starting." is not something anyone asked to hear.
        if (
          currentActive &&
          currentActive.id !== lastActiveSlotIdRef.current &&
          blockStartNotificationsOn(cueSettingsRef.current.settings) &&
          !REST_SLOT_TYPES.has(currentActive.type)
        ) {
          const key = cueKeys.blockStart(cueSettingsRef.current.clockDay, currentActive.id);
          void deliverCue({ key, notification: { body: `${currentActive.title} starting.`, tag: key } });
        }
        lastActiveSlotIdRef.current = currentActive?.id ?? null;
      }

      if (now - lastHydrationRef.current >= settings.hydrationMinutes * 60 * 1000) {
        fireReminder("hydration", "Time for a water break. Stay hydrated.");
        return;
      }
      const inRestSlot = schedule ? isRestLikeSlot(getActiveSlot(sortedSlots(schedule.slots)) ?? { type: "custom" }) : false;
      if (inRestSlot) {
        lastBreakRef.current = now;
        return;
      }
      if (now - lastBreakRef.current >= settings.breakMinutes * 60 * 1000) {
        fireReminder("break", "You have been heads-down a while. Take a short break.");
      }
    }, 30_000);
    return () => window.clearInterval(id);
  }, [active, settings.hydrationMinutes, settings.breakMinutes, schedule, fireReminder]);

  /**
   * plan/16 §5.7 / §6 Phase 6 — OS-level notifications at a sitting's boundaries.
   *
   * Opt-in and default off (`UserSettings.sittingNotifications`), and fired from **this** provider,
   * which lives in the main document — never from the Picture-in-Picture window. That is the whole
   * reason they live here: the PiP is a separate `Window` with its own document, it is Chromium-only,
   * and it may be closed. Firing from the main document means exactly one notification arrives
   * whether the PiP is open or not, which is what acceptance criterion #23 asks.
   *
   * Exactly two triggers, per the plan: a sitting starting within `leadMinutes`, and a sitting's end
   * time passing. Both dedupe on `${dateKey}:${slotId}:${edge}` — the date is part of the key
   * because a recurring class or routine slot reuses the same id on every date it materializes on
   * (the trap `slotCoverageMinutes` documents), so a key without it would silently suppress
   * tomorrow's notification for today's block.
   *
   * The live `Notification.permission` is always the authority; the stored `granted` flag is display
   * only, because a permission revoked in browser settings never tells the app.
   *
   * This does not collide with plan/14 §7.3's existing block-transition notification: that one fires
   * *at* a block's start and is not gated by this setting, while the lead notification fires some
   * minutes *before*. Different moments, different sentences.
   */
  const notifiedSittingsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    notifiedSittingsRef.current = new Set();
  }, [clockDay]);

  const sittingNotifications = settings.sittingNotifications;
  // plan/18 S3 — the heads-up sound rides on the lead notification's trigger, so it needs the same
  // opt-in; it plays even where the browser blocks notifications.
  const sounds = resolveSounds(settings.sounds);
  const headsUpVolume = cueEnabled(sounds, "headsUp", { dayOff: Boolean(clockDayRecord?.dayOff) }) ? sounds.volume : 0;
  useEffect(() => {
    if (!sittingNotifications?.enabled || clockDayRecord?.dayOff) return;

    function check() {
      // Re-read the live permission every tick rather than trusting the stored `granted` flag:
      // permission can be revoked in browser settings without the app ever hearing about it.
      const canNotify = notificationsAllowed();
      if ((!canNotify && headsUpVolume === 0) || !schedule) return;
      const leadMinutes = Math.max(0, sittingNotifications!.leadMinutes);
      const minute = currentMinute();
      for (const slot of schedule.slots) {
        if (!isScoredSitting(slot)) continue;
        const start = minutesFromTime(slot.startTime);
        const end = minutesFromTime(slot.endTime);
        const leadKey = cueKeys.sittingLead(clockDay, slot.id);
        const endKey = cueKeys.sittingEnd(clockDay, slot.id);
        if (minute >= start - leadMinutes && minute < start && !notifiedSittingsRef.current.has(leadKey)) {
          notifiedSittingsRef.current.add(leadKey);
          // plan/18 F2 — `deliverCue` claims the key across tabs, so a sound plays once, not once per tab.
          void deliverCue({
            key: leadKey,
            notification: { body: `${slot.title} starts in ${Math.max(1, start - minute)} min.`, tag: leadKey },
            sound: headsUpVolume > 0 ? { cue: "headsUp", volume: headsUpVolume } : undefined
          });
        }
        // Bounded to the minute the block ends rather than "any time after", so opening the app in
        // the evening doesn't fire a notification for every block the day already finished.
        if (minute >= end && minute < end + 2 && !notifiedSittingsRef.current.has(endKey)) {
          notifiedSittingsRef.current.add(endKey);
          // plan/16 §5.5 — the end notification *reports the outcome*, it doesn't just announce the
          // clock. Read off `slot.status` rather than by calling `sittingOutcome` directly: this
          // provider has no session subscription, and the status was already set by
          // `syncSlotAutoStatus` from that same 60%-coverage rule when the last focus session
          // finalized. One rule, one implementation — a notification can't contradict the block
          // strip beside it. Stated plainly and without judgement either way: an unfinished sitting
          // is a fact about a block, not a verdict on the person (§5.6).
          const closed = slot.status === "completed";
          if (canNotify) {
            void deliverCue({
              key: endKey,
              notification: { body: closed ? `${slot.title} — done.` : `${slot.title} ended, not logged as finished.`, tag: endKey }
            });
          }
        }
      }
    }

    check();
    const id = window.setInterval(check, 30_000);
    return () => window.clearInterval(id);
  }, [sittingNotifications?.enabled, sittingNotifications?.leadMinutes, schedule, clockDay, clockDayRecord?.dayOff, sittingNotifications, headsUpVolume]);

  const start = useCallback(async () => {
    if (!user || starting) return;
    setStarting(true);
    try {
      // L1 (plan/14 §2.4) — this used to be `await`ed as the first statement, so a permission
      // dialog the user never answers (dismissed by clicking away, or suppressed by the browser)
      // left the promise unsettled forever and Start day stuck on "Starting…" with no schedule
      // written. Reminders already degrade gracefully without permission (`fireReminder` only
      // calls `new Notification` when `Notification.permission === "granted"`), so there is nothing
      // downstream in this function that actually needs the prompt to have resolved — fire it and
      // move on immediately instead of gating the day on it.
      if (typeof Notification !== "undefined" && Notification.permission === "default") {
        void Notification.requestPermission();
      }
      const existingSchedule = await fetchCollection<DailySchedule>(user.uid, "dailySchedules", [orderBy("updatedAt", "desc")]);
      const todaySchedule = existingSchedule.find((item) => item.dateKey === today);
      // plan/15 §5.1 — a day marked off skips the fallback generation below entirely: there's no
      // point building a full template-derived day for a day nobody intends to work. `startDayNotice`
      // says so plainly instead of silently doing nothing, matching every other Start day notice.
      if (day?.dayOff) {
        setStartDayNotice(day.dayOff.reason ? `Marked as a day off: ${day.dayOff.reason}` : "Marked as a day off.");
      } else if (!todaySchedule) {
        const [templates, courses, terms] = await Promise.all([
          fetchCollection<DayTemplate>(user.uid, "dayTemplates", [orderBy("createdAt", "desc")]),
          fetchCollection<Course>(user.uid, "courses", [orderBy("createdAt", "desc")]),
          fetchCollection<Term>(user.uid, "terms", [orderBy("startDate", "desc")])
        ]);
        const onBreak = isBreakMode(terms, today);
        const chosenTemplate = onBreak
          ? templates.find((template) => template.id === settings.breakTemplateId) ?? templates.find((template) => template.isDefault)
          : templates.find((template) => template.isDefault);

        // F1: with no default template, fall back to the pack's built-in default in memory
        // instead of leaving Start day producing nothing (plan §6.1).
        let baseSlots: ScheduleSlot[];
        let usedFallbackName: string | null = null;
        if (chosenTemplate) {
          baseSlots = scheduleFromTemplate(chosenTemplate, today).slots;
        } else {
          const builtin = (onBreak && resolvePackBreakDayTemplate(settings.packId)) || resolvePackWorkdayTemplate(settings.packId);
          baseSlots = materializeBuiltinDayTemplate(builtin).slots.map((slot) => ({ ...slot, id: crypto.randomUUID() }));
          usedFallbackName = builtin.name;
        }
        const { slots: liveSlots, skipped: finishedTitles } = await withoutFinishedWork(user.uid, baseSlots);
        baseSlots = splitLongBlocks(liveSlots, sittingBounds(settings));

        const classSlots = onBreak || !isModuleEnabled(settings, "courses") ? [] : courseSlotsForDate(courses, today);
        // Routine-Blocks-and-AI-Templates spec §2.4 — routine blocks (Sleep, meals, Gym, or a
        // custom one) get the same "always win over the template" treatment class blocks already
        // have (F3), just one rung below classes: a lecture is a fixed external commitment, a
        // personal routine anchor isn't, so classes get first pick of the day and routine takes
        // whatever's left after that.
        const routineSlots = routineSlotsForDate(settings.routineBlocks ?? DEFAULT_ROUTINE_BLOCKS, today).filter(
          (slot) => !classSlots.some((classSlot) => slotsOverlap(slot, classSlot))
        );
        // plan/14 §5.6 — the fixed weekly-planning anchor, merged in the same "always present"
        // way as the class and routine layers above.
        const weeklyPlanningSlot = weeklyPlanningSlotForDate(settings.weeklyPlanning, today);
        const lockedSlots = weeklyPlanningSlot ? [...classSlots, ...routineSlots, weeklyPlanningSlot] : [...classSlots, ...routineSlots];
        // F3: class/routine blocks always win — skip any template block that overlaps one, rather
        // than silently colliding (Plan/Save day would reject the overlap outright otherwise).
        const nonOverlapping = baseSlots.filter((slot) => !lockedSlots.some((lockedSlot) => slotsOverlap(slot, lockedSlot)));
        const skippedTitles = baseSlots.filter((slot) => !nonOverlapping.includes(slot)).map((slot) => slot.title);
        const slots = sortedSlots([...nonOverlapping, ...lockedSlots]);
        if (slots.length > 0) {
          await saveDailySchedule(user.uid, { dateKey: today, templateId: chosenTemplate?.id, slots });
        }

        const notices: string[] = [];
        if (usedFallbackName) notices.push(`Used the ${usedFallbackName} template. Change it in Plan → Templates.`);
        if (finishedTitles.length > 0) notices.push(finishedWorkNotice(finishedTitles));
        if (skippedTitles.length > 0) notices.push(`Skipped ${skippedTitles.length} template block${skippedTitles.length > 1 ? "s" : ""} that overlapped a class or routine block: ${skippedTitles.map((title) => `“${title}”`).join(", ")}.`);

        // plan/14 §7.3 S5 — "No plan for today" is honest about *why* today fell back to a
        // template: the weekly planning session for the current week was never committed. Checked
        // only in this no-schedule branch, since a day that already has a saved schedule didn't
        // run the fallback logic above in the first place.
        const reviews = await fetchCollection<WeeklyReview>(user.uid, "weeklyReviews", [orderBy("weekStart", "desc")]);
        const currentWeekPlanned = reviews.find((review) => review.weekStart === weekStartKey())?.plan?.completedAt;
        // Accepted sittings are the planning session's result even before Commit, and on a Sunday
        // night they sit in next week.
        const savedDays = await fetchCollection<DailySchedule>(user.uid, "dailySchedules");
        const sittingsAccepted = savedDays.some(
          (day) => day.dateKey >= weekStartKey() && day.slots.some((slot) => isPlannerMade(slot, weekStartKey(parseISO(day.dateKey))))
        );
        if (!currentWeekPlanned && !sittingsAccepted) {
          const lastPlanned = reviews.find((review) => review.plan?.completedAt)?.plan?.completedAt;
          const daysSince = lastPlanned ? Math.round((Date.now() - new Date(lastPlanned).getTime()) / 86_400_000) : null;
          notices.push(daysSince == null ? "You haven't run a weekly planning session yet." : `This week isn't planned yet. Your last weekly planning session was ${daysSince} day${daysSince === 1 ? "" : "s"} ago.`);
          setStartDayLink({ href: "/plan/week", label: "Plan this week" });
        }
        if (notices.length > 0) setStartDayNotice(notices.join(" "));
      }
      await startWorkdaySession(user.uid, today);
      lastHydrationRef.current = Date.now();
      lastBreakRef.current = Date.now();
    } finally {
      setStarting(false);
    }
  }, [user, starting, today, settings.breakTemplateId, settings.packId, settings.weeklyPlanning, day]);

  const end = useCallback(async () => {
    if (!user) return;
    try {
      const [courses, dueItems, reviewedToday, sessions, schedules, goals, terms, papers] = await Promise.all([
        fetchCollection<Course>(user.uid, "courses"),
        fetchCollection<RevisionItem>(user.uid, "revisionItems", [
          where("suspended", "==", false),
          where("dueDate", "<=", today),
          orderBy("dueDate", "asc")
        ]),
        fetchCollection<RevisionItem>(user.uid, "revisionItems", [where("lastReviewedAt", ">=", `${today}T00:00:00.000Z`)]),
        fetchCollection<PomodoroSession>(user.uid, "pomodoroSessions"),
        fetchCollection<DailySchedule>(user.uid, "dailySchedules"),
        fetchCollection<Goal>(user.uid, "goals"),
        fetchCollection<Term>(user.uid, "terms"),
        fetchCollection<Paper>(user.uid, "papers")
      ]);
      const checkpoints = (await Promise.all(courses.map((course) => fetchCourseCheckpoints(user.uid, course.id)))).flat();
      const todaySchedule = schedules.find((item) => item.dateKey === today);

      // §6.5 — before computing the Workload snapshot, flip every uncovered-by-the-clock-alone
      // block that real work has actually covered: a deep-work/reading/admin block once sessions
      // logged against its slotId cover at least 60% of it, a class block once today's attendance
      // log says attended/self-studied. This is what makes `completedDeepWork` below (and every
      // other reader of today's schedule) non-zero on a day where planned deep work happened —
      // never from the clock alone (13.FocusOS-v2-UI-Coherence-Audit.md A9's own fix stays intact).
      let todaySlots = todaySchedule?.slots ?? [];
      if (todaySchedule) {
        const classLogsByCourse = await Promise.all(courses.map((course) => fetchCourseClassLogs(user.uid, course.id)));
        const attendedCourseIds = new Set(
          courses
            .filter((course, index) => {
              const log = classLogsByCourse[index].find((item) => item.date === today);
              return log && (log.attendance === "attended" || log.attendance === "self_study");
            })
            .map((course) => course.id)
        );
        // Recurring class/routine slots reuse the same id on every date they materialize on
        // (`course-${courseId}-${sessionId}`, `routineSlotsForDate`'s own ids) — coverage must only
        // ever look at today's own sessions, or a session logged against last Thursday's identical
        // slot id would silently count toward today's.
        const todaySessions = sessions.filter((session) => sessionSlotDayKey(session) === today);
        let changed = false;
        todaySlots = todaySchedule.slots.map((slot) => {
          if (slot.status === "completed") return slot;
          const classAttended = slot.type === "class" && slot.courseId ? attendedCourseIds.has(slot.courseId) : false;
          if (slotAutoStatus(slot, todaySessions, classAttended) !== "completed") return slot;
          changed = true;
          return { ...slot, status: "completed" as const };
        });
        if (changed) {
          await saveDailySchedule(user.uid, { dateKey: today, templateId: todaySchedule.templateId, slots: todaySlots });
        }
      }

      const focusedMinutes = sessions
        .filter((item) => item.mode === "work" && sessionDayKey(item) === today && !isLoadExcluded(item))
        .reduce((sum, item) => sum + item.minutes, 0);
      const snapshot = buildLoadIndexSnapshot({
        planned: plannedWorkOf(todaySlots, papers, degreeCourseIds(courses, terms)),
        revisionDueCount: dueItems.length,
        revisionsCompletedCount: reviewedToday.length,
        checkpoints,
        courses,
        goals,
        terms,
        focusedMinutes,
        todayKey: today,
        isDayOff: Boolean(day?.dayOff),
        ...loadIndexScope(settings)
      });
      // plan/16 §5.6 — the day's score snapshot, written at exactly the same moment and for the same
      // reason as the Load Index one: a historical record that must not silently change when a later
      // edit changes what "today" would compute to. Every field is derived from data already stored
      // elsewhere, so a missing snapshot is simply recomputed for display.
      const todaySessions = sessions.filter((session) => sessionSlotDayKey(session) === today);
      const game = computeDayScore({
        slots: todaySlots,
        sessions: todaySessions,
        loadIndex: snapshot,
        isDayOff: Boolean(day?.dayOff)
      });
      await saveDayFields(user.uid, today, { loadIndex: snapshot, game: { ...game, computedAt: new Date().toISOString() } });
    } catch {
      // Best-effort snapshot only — never block ending the day if this fails.
    }
    await endWorkdaySession(user.uid, today);
    setReminder(null);
  }, [user, today, day]);

  const undoEnd = useCallback(async () => {
    if (!user) return;
    await undoEndWorkdaySession(user.uid, today);
  }, [user, today]);

  const acknowledgeReminder = useCallback(() => {
    if (!user || !reminder) return;
    const now = Date.now();
    if (reminder.kind === "hydration") {
      lastHydrationRef.current = now;
      recordHydration(user.uid, today, (session?.hydrationCount ?? 0) + 1);
    } else {
      lastBreakRef.current = now;
      recordBreak(user.uid, today, (session?.breaksTaken ?? 0) + 1);
    }
    setReminder(null);
  }, [user, reminder, session, today]);

  const dismissReminder = useCallback(() => {
    const now = Date.now();
    if (reminder?.kind === "hydration") lastHydrationRef.current = now;
    if (reminder?.kind === "break") lastBreakRef.current = now;
    // plan/18 §6 D2 — written, not just local, so every other open tab clears and restarts it too.
    if (user && reminder) void snoozeReminder(user.uid, today, reminder.kind);
    setReminder(null);
  }, [reminder, user, today]);

  const setHydrationMinutes = useCallback((minutes: number) => updateSettings({ hydrationMinutes: minutes }), [updateSettings]);
  const setBreakMinutes = useCallback((minutes: number) => updateSettings({ breakMinutes: minutes }), [updateSettings]);
  const dismissStartDayNotice = useCallback(() => {
    setStartDayNotice(null);
    setStartDayLink(null);
  }, []);

  const value = useMemo<WorkdaySessionContextValue>(
    () => ({
      session,
      active,
      starting,
      start,
      end,
      undoEnd,
      reminder,
      acknowledgeReminder,
      dismissReminder,
      startDayNotice,
      startDayLink,
      dismissStartDayNotice,
      hydrationMinutes: settings.hydrationMinutes,
      breakMinutes: settings.breakMinutes,
      setHydrationMinutes,
      setBreakMinutes
    }),
    [
      session,
      active,
      starting,
      start,
      end,
      undoEnd,
      reminder,
      acknowledgeReminder,
      dismissReminder,
      startDayNotice,
      startDayLink,
      dismissStartDayNotice,
      settings.hydrationMinutes,
      settings.breakMinutes,
      setHydrationMinutes,
      setBreakMinutes
    ]
  );

  return <WorkdaySessionContext.Provider value={value}>{children}</WorkdaySessionContext.Provider>;
}

export function useWorkdaySession() {
  const context = useContext(WorkdaySessionContext);
  if (!context) throw new Error("useWorkdaySession must be used inside WorkdaySessionProvider");
  return context;
}
