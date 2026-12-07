"use client";

import { limit, orderBy } from "firebase/firestore";
import { Settings2, Star } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { clsx } from "clsx";
import { DeadlineBanner } from "@/components/deadline-banner";
import { useToast } from "@/components/toast-host";
import { unplannedHardDeadlines } from "@/lib/deadlines";
import { goalWeekPace } from "@/lib/goals";
import { dayShapeWindows, energyOf, windowsForEnergy, workWindowsOf } from "@/lib/weekplan";
import { plannableTasks } from "@/lib/courses";
import { AlertsBanner } from "@/components/alerts-banner";
import { NudgeBanner } from "@/components/nudge-banner";
import { DashboardCustomizeDialog } from "@/components/dashboard-customize";
import { useFocusSession } from "@/components/focus-session-provider";
import { useReadingPicker } from "@/components/reading-picker";
import { GettingStartedChecklist } from "@/components/getting-started-checklist";
import { LoadIndexWidget } from "@/components/load-index-widget";
import { DayScoreLine } from "@/components/day-score-line";
import { ModuleGate } from "@/components/module-gate";
import { MorningBriefCard } from "@/components/morning-brief-card";
import { NextActionCard } from "@/components/next-action-card";
import { NowCard } from "@/components/now-card";
import { PomodoroTimer } from "@/components/pomodoro-timer";
import { ReadingNowCard } from "@/components/reading-now-card";
import { useAuth } from "@/components/auth-provider";
import { useCourseCheckpoints } from "@/hooks/use-course-checkpoints";
import { useDay } from "@/hooks/use-day";
import { useWorkloadPace } from "@/hooks/use-live-load-index";
import { useNextAction } from "@/hooks/use-next-action";
import { useRevisionCounts } from "@/hooks/use-revision-counts";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useUserSettings } from "@/hooks/use-user-settings";
import { friendlyDate, scheduleDayKey, sessionDayKey, sessionSlotDayKey, todayKey, weekDates, weekStartKey } from "@/lib/dates";
import { resolveDashboardWidgets } from "@/lib/dashboard-widgets";
import { saveDailySchedule, saveDayFields, updateTask } from "@/lib/firestore";
import { categoryLabels } from "@/lib/options";
import { useReleaseSittings } from "@/hooks/use-release-sittings";
import { computeStatusPatch } from "@/lib/tasks";
import { todayMetrics } from "@/lib/analytics";
import { buildLoadIndexSnapshot, computeDebtHours, daysSinceCatchUpClear, loadIndexScope } from "@/lib/loadindex";
import { computeOnTrackStreak, streakDaysOf, streakThresholdOf } from "@/lib/streak";
import { downloadDailyFramePdf } from "@/lib/pdf";
import { plannedWorkOf } from "@/lib/planned-work";
import { createSlot, currentMinute, minutesToTime, sortedSlots } from "@/lib/schedule";
import { describeObjective } from "@/lib/objectives";
import { createTaskBlock, nearestFreeGap, slotTypeForCategory, taskChunkPlan } from "@/lib/timeline";
import { sittingRemainingMinutes } from "@/lib/tracking";
import { isBreakMode, degreeCourseIds } from "@/lib/terms";
import type { Course, DailySchedule, Day, Goal, Paper, PomodoroSession, ScheduleSlotType, Task, Term } from "@/types";
import { isOpenTask } from "@/lib/tasks";
import { BlockProposalsCard } from "@/components/block-proposals-card";
import { DayBriefCard } from "@/components/day-brief-card";
import { CheckinCard } from "@/components/checkin-card";
import { GuideChip } from "@/components/guide/guide-chip";
import { MeetingCaptureCard } from "@/components/guide/meeting-capture-card";

export default function DashboardPage() {
  return (
    <Suspense fallback={null}>
      <DashboardContent />
    </Suspense>
  );
}

/** Day records the dashboard reads: the streak can outlive a month now that it forgives slips; catch-up hours only read the last 14. */
const STREAK_HISTORY_DAYS = 120;

function DashboardContent() {
  const { user } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { settings, update: updateSettings } = useUserSettings();
  const toast = useToast();
  const widgets = resolveDashboardWidgets(settings);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [showAllTasks, setShowAllTasks] = useState(false);
  const today = todayKey();
  const releaseSittings = useReleaseSittings();
  const { day } = useDay(today);
  const { items: tasks } = useUserCollection<Task>("tasks", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: sessions } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [orderBy("completedAt", "desc")], []));
  const { items: dailySchedules, loading: dailySchedulesLoading } = useUserCollection<DailySchedule>(
    "dailySchedules",
    useMemo(() => [orderBy("updatedAt", "desc")], [])
  );
  const { items: terms } = useUserCollection<Term>("terms", useMemo(() => [orderBy("startDate", "desc")], []));
  const { items: papers, loading: papersLoading } = useUserCollection<Paper>("papers", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: courses } = useUserCollection<Course>("courses", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: goals } = useUserCollection<Goal>("goals", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: recentDays } = useUserCollection<Day>("days", useMemo(() => [orderBy("date", "desc"), limit(STREAK_HISTORY_DAYS)], []));
  const { allCheckpoints } = useCourseCheckpoints(courses);
  const { dueCount, reviewedTodayCount } = useRevisionCounts(today);
  const dailySchedule = dailySchedules.find((item) => item.dateKey === today);
  // The Now card, starting a block and placing one "now" all read the clock, so they go by the date
  // the clock is on: past midnight that's a day ahead of `today` until the day ends.
  const clockDay = scheduleDayKey();
  const clockSchedule = dailySchedules.find((item) => item.dateKey === clockDay);
  const { day: clockDayRecord } = useDay(clockDay);
  // Focus sessions only — every use below (history, sitting coverage, the Now card) is about work,
  // and break docs logged before the timer stopped writing them must not read as work.
  const todaysSessions = sessions.filter((session) => session.mode === "work" && sessionDayKey(session) === today);
  // Recurring slots reuse one id on every date, so a block's coverage comes from sessions on its own date.
  const clockSessions = sessions.filter((session) => session.mode === "work" && sessionSlotDayKey(session) === clockDay);
  const metrics = todayMetrics(tasks, sessions);
  const [note, setNote] = useState(day?.scratchpad ?? "");

  const loadIndex = buildLoadIndexSnapshot({
    planned: plannedWorkOf(dailySchedule?.slots ?? [], papers, degreeCourseIds(courses, terms)),
    revisionDueCount: dueCount,
    revisionsCompletedCount: reviewedTodayCount,
    checkpoints: allCheckpoints,
    courses,
    goals,
    terms,
    focusedMinutes: metrics.workloadMinutes,
    todayKey: today,
    isDayOff: Boolean(day?.dayOff),
    ...loadIndexScope(settings)
  });
  // Same pace the floating widget shows (useLiveWorkload): against the sittings that have ended.
  const workloadPace = useWorkloadPace(today, loadIndex, dailySchedule?.slots ?? [], Boolean(day?.dayOff));
  const chronologicalLI = [...recentDays].filter((d) => d.loadIndex).sort((a, b) => (a.date < b.date ? -1 : 1));
  // Catch-up counts only days after the last clear; the streak still reads every day.
  const debtHours = computeDebtHours(daysSinceCatchUpClear(chronologicalLI, settings.catchUpClearedOn).map((d) => d.loadIndex!));
  const liStreak = computeOnTrackStreak(streakDaysOf(chronologicalLI), {
    threshold: streakThresholdOf(settings),
    workingDaysOfWeek: loadIndexScope(settings).workingDaysOfWeek,
    todayKey: today
  });
  // plan/16 §5.7 — the same hook the floating widget's "Next" card uses, so the two surfaces can't
  // disagree about what's next or about what a session started from it should arm and attribute
  // (acceptance criteria #21/#22). It was inline `pickNextAction` here before the PiP needed it too.
  const { action: nextAction, active: activeSitting, startSitting } = useNextAction(today);

  const { startFocus } = useFocusSession();
  const { startReadingSlot } = useReadingPicker();

  // DP5 S4 "Start focus session from a block" — `BlockInspector` links here with
  // `?startFocus=1&label=...&category=...&slotId=...`. `FocusSessionProvider` now owns the timer
  // (it survives navigation, so `PomodoroTimer` no longer needs a "consume once" prop dance) —
  // this effect just starts the session and clears the query string when the URL carries the param.
  useEffect(() => {
    if (searchParams.get("startFocus") !== "1") return;
    // `dailySchedules` starts empty and loads asynchronously — on a cold mount (the actual path
    // from BlockInspector's Play link, not a rare race) this effect would otherwise run once with
    // `dailySchedule` still undefined, find no linked task, then never get a second chance once the
    // real snapshot arrives (the `startFocus=1` param is already gone by then). Wait for the load
    // instead of consuming the param against incomplete data (plan/13 A7).
    if (dailySchedulesLoading) return;
    const label = searchParams.get("label");
    const category = searchParams.get("category") as Task["category"] | null;
    if (!label || !category) return;
    const slotId = searchParams.get("slotId") ?? undefined;
    // A block linked to exactly one task should credit that task's focus-session count — a block
    // with zero or several linked tasks is ambiguous, so it's left uncredited as before.
    const linkedTaskIds = slotId ? clockSchedule?.slots.find((slot) => slot.id === slotId)?.assignedTaskIds ?? [] : [];
    const courseId = searchParams.get("courseId") ?? undefined;
    const bucket = (searchParams.get("bucket") as Task["bucket"] | null) ?? undefined;
    // plan/16 §5.5 — the sitting's own length and its paper context are read off the real slot we
    // just looked up, not passed through the URL: the slot is already in hand here, and a link
    // carrying a duration would go stale the moment the block was resized.
    const linkedSlot = slotId ? clockSchedule?.slots.find((slot) => slot.id === slotId) : undefined;
    const objective = linkedSlot ? describeObjective(linkedSlot, { courses, papers, checkpoints: allCheckpoints, tasks, goals }) : null;
    const sittingLeft = linkedSlot ? sittingRemainingMinutes(linkedSlot, clockSessions) : 0;
    // plan/17 §5.4 — a reading block from /plan/day starts reading the way the Now card does.
    if (linkedSlot?.type === "reading") {
      // Wait for the papers too: a pinned sitting starts its paper, which has to be loaded to be found.
      if (papersLoading) return;
      router.replace("/dashboard", { scroll: false });
      void startReadingSlot(linkedSlot, { papers, sessions: clockSessions, minutes: sittingLeft > 0 ? sittingLeft : undefined });
      return;
    }
    startFocus({
      label,
      category,
      slotId,
      taskId: linkedTaskIds.length === 1 ? linkedTaskIds[0] : undefined,
      courseId,
      bucket,
      paperId: objective?.attribution.paperId,
      passNo: objective?.attribution.passNo,
      minutes: sittingLeft > 0 ? sittingLeft : undefined
    });
    router.replace("/dashboard", { scroll: false });
  }, [searchParams, clockSchedule, dailySchedulesLoading, papersLoading]);

  /** A hard deadline's first sitting, in today's next free gap (the deadline banner). False when nothing fits today. */
  async function scheduleTaskToday(taskId: string): Promise<boolean> {
    const task = tasks.find((item) => item.id === taskId);
    if (!user || !task) return false;
    const currentSlots = clockSchedule?.slots ?? [];
    const workMinutes = settings.workMinutes ?? 25;
    const chunkSettings = { maxChunkMinutes: settings.maxChunkMinutes, minChunkMinutes: settings.minChunkMinutes };
    const plan = taskChunkPlan(task, workMinutes, chunkSettings);
    // Only inside today's remaining work windows (the day shape, else the working window): a hard
    // deadline still doesn't get planned after the evening cutoff. Nothing fits = plan the week instead.
    const now = currentMinute();
    const energy = energyOf({ type: slotTypeForCategory(task.category) });
    const windows = windowsForEnergy(dayShapeWindows(settings.dayShape), energy) ?? workWindowsOf(settings);
    let gapStart: number | null = null;
    for (const window of windows) {
      if (window.end <= now) continue;
      const found = nearestFreeGap(currentSlots, Math.max(now, window.start), plan.firstMinutes);
      if (found !== null && found >= Math.max(now, window.start) && found + plan.firstMinutes <= window.end) {
        gapStart = found;
        break;
      }
    }
    if (gapStart === null) return false;
    const block = createTaskBlock(task, workMinutes, gapStart, chunkSettings);
    await saveDailySchedule(user.uid, { dateKey: clockDay, templateId: clockSchedule?.templateId, slots: sortedSlots([...currentSlots, block]) });
    router.push(`/plan/day?date=${clockDay}`);
    return true;
  }

  /** S5 "Schedule it" on the Up next card — places it in the next free gap after now and opens Plan — Day. */
  async function scheduleAction() {
    if (!user || !nextAction || nextAction.kind === "rest") return;
    const currentSlots = clockSchedule?.slots ?? [];
    const workMinutes = settings.workMinutes ?? 25;
    let block;
    if (nextAction.kind === "task" && nextAction.taskId) {
      const task = tasks.find((item) => item.id === nextAction.taskId);
      if (!task) return;
      // plan/16 §5.1 — schedule the task's *first sitting*, not the whole estimate. A 14-pomodoro
      // task used to produce one 350-minute block here, which `nearestFreeGap` could essentially
      // never place; it now places a single sitting and says how many are left to plan, so dropping
      // work larger than one sitting is explicit rather than silent.
      const chunkSettings = { maxChunkMinutes: settings.maxChunkMinutes, minChunkMinutes: settings.minChunkMinutes };
      const plan = taskChunkPlan(task, workMinutes, chunkSettings);
      // The created block is titled "(1 of n)" by `createTaskBlock`, so the split is visible on the
      // timeline we navigate to rather than needing a toast the redirect would immediately discard.
      const gapStart = nearestFreeGap(currentSlots, currentMinute(), plan.firstMinutes);
      if (gapStart === null) return;
      block = createTaskBlock(task, workMinutes, gapStart, chunkSettings);
    } else {
      const duration = 45;
      const type: ScheduleSlotType = nextAction.kind === "revision" ? "reading" : "admin";
      const gapStart = nearestFreeGap(currentSlots, currentMinute(), duration);
      if (gapStart === null) return;
      block = createSlot({ title: nextAction.title, type, startTime: minutesToTime(gapStart), endTime: minutesToTime(gapStart + duration) });
    }
    await saveDailySchedule(user.uid, { dateKey: clockDay, templateId: clockSchedule?.templateId, slots: sortedSlots([...currentSlots, block]) });
    router.push(`/plan/day?date=${clockDay}`);
  }

  const pinnedIds = day?.pinnedTaskIds ?? [];
  const pinnedTasks = pinnedIds.map((id) => tasks.find((task) => task.id === id)).filter((task): task is Task => Boolean(task));

  // Today's tasks (plan §9.4/F4) — pinned tasks (the old separate "Top priorities" card) merge
  // in here as a ★, sorted first; due-today/in-progress plus anything pinned regardless of date.
  // plan/21 F2 — a dismissed or expired task isn't today's work, even if it was due today.
  const todaysTaskIds = new Set(tasks.filter((task) => (task.dueDate === today || task.status === "in_progress") && (task.status === "done" || isOpenTask(task, today))).map((task) => task.id));
  for (const id of pinnedIds) todaysTaskIds.add(id);
  const allTodaysTasks = tasks
    .filter((task) => todaysTaskIds.has(task.id))
    .sort((a, b) => Number(pinnedIds.includes(b.id)) - Number(pinnedIds.includes(a.id)));
  // Pins are always visible in full (that's the point of pinning); the 5-cap applies only to
  // the unpinned remainder, so up to 3 pins never crowd out today's actual due tasks.
  const unpinnedTodaysTasks = allTodaysTasks.filter((task) => !pinnedIds.includes(task.id));
  const visibleUnpinnedCount = showAllTasks ? unpinnedTodaysTasks.length : Math.max(0, 5 - pinnedTasks.length);
  const visibleTasks = [
    ...allTodaysTasks.filter((task) => pinnedIds.includes(task.id)),
    ...unpinnedTodaysTasks.slice(0, visibleUnpinnedCount)
  ];

  useEffect(() => {
    setNote(day?.scratchpad ?? "");
  }, [day?.scratchpad]);

  function pinTask(id: string) {
    if (!user || pinnedIds.length >= 3 || !id) return;
    saveDayFields(user.uid, today, { pinnedTaskIds: [...pinnedIds, id] });
  }

  function unpinTask(id: string) {
    if (!user) return;
    saveDayFields(
      user.uid,
      today,
      { pinnedTaskIds: pinnedIds.filter((existing) => existing !== id) }
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="label mb-1">{friendlyDate(today)}</p>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-950 dark:text-ink-50">Today</h1>
          <div className="mt-1"><GuideChip /></div>
        </div>
        <div className="flex gap-2">
          <button className="btn-secondary px-2" onClick={() => setCustomizeOpen(true)} aria-label="Customize dashboard">
            <Settings2 className="h-4 w-4" />
          </button>
          <button
            className="btn-secondary w-fit py-1.5"
            onClick={() =>
              downloadDailyFramePdf({
                date: today,
                priorities: pinnedTasks.map((task) => task.title),
                slots: dailySchedule?.slots ?? [],
                tasks: allTodaysTasks
              })
            }
          >
            Download PDF
          </button>
          <Link href="/plan/day" className="btn-secondary w-fit py-1.5">
            Open day planner
          </Link>
        </div>
      </div>
      <AlertsBanner />
      {/* plan/21 F7/F1 — the day's written brief, then any suggested blocks waiting for an answer. Both
          belong to the calendar date the clock is on (after midnight, before the day ends, that's the
          new date Butler wrote them for). */}
      <DayBriefCard brief={clockDayRecord?.dayBrief ?? day?.dayBrief} />
      <BlockProposalsCard dateKey={clockDay} daySaved={Boolean(clockSchedule)} />
      <CheckinCard />
      <MeetingCaptureCard />
      <DeadlineBanner deadlines={unplannedHardDeadlines({ tasks: plannableTasks(tasks, courses), schedules: dailySchedules, todayKey: today })} onSchedule={scheduleTaskToday} />
      {(() => {
        // Mid-week goal pace: a goal with weekly hours that nothing has been planned or logged toward.
        const behind = goalWeekPace({ goals, schedules: dailySchedules, sessions, weekDateKeys: weekDates(weekStartKey()), todayKey: clockDay, nowMinutes: currentMinute(), papers }).filter((goal) => goal.warning);
        return behind.length > 0 ? (
          <section className="card p-4 text-sm" aria-label="Goals behind this week">
            <p className="label mb-1">Goal pace this week</p>
            <ul className="space-y-1">
              {behind.map((goal) => (
                <li key={goal.goalId} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-amber-700 dark:text-amber-400">{goal.warning}</span>
                  <Link href="/plan/week" className="btn-secondary py-1 text-xs">
                    Plan it
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null;
      })()}
      <NudgeBanner data={{ tasks, sessions, papers, courses, goals, recentDays }} />
      <GettingStartedChecklist data={{ tasks, sessions, papers, courses, goals, recentDays }} />
      {widgets.has("morningOverview") ? <MorningBriefCard brief={day?.brief} schedule={dailySchedule} /> : null}
      <NextActionCard action={nextAction} onScheduleIt={scheduleAction} />
      {/* plan/16 §5.6 — one line, gated only by its own module. Deliberately not a dashboard
          *widget*: a widget would need `dashboardWidgetsAfterModuleToggle`'s dual-flag treatment
          (plan/13 C1, where a module toggle that changes nothing visible is the bug), and there is
          no reason to take that on for a single line of derived text. */}
      <ModuleGate moduleId="dayScore" silent>
        <DayScoreLine dateKey={today} streak={liStreak} />
      </ModuleGate>
      {widgets.has("metricsStrip") ? (
        <section className="card p-3">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {[
              ["Focus sessions", metrics.pomodoros],
              ["Focus min", metrics.focusedMinutes],
              ["Tasks done", metrics.tasksCompleted],
              ["Active-day streak", `${metrics.streak}d`]
            ].map(([label, value]) => (
              <div key={label} className="rounded-md bg-ink-50 px-3 py-2 dark:bg-ink-800">
                <p className="label">{label}</p>
                <p className="mt-1 text-2xl font-semibold leading-none">{value}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/*
        Three themed columns rather than one big "everything on the right"
        stack: left is what you're actively executing, middle is today's plan,
        right is status/reflection. No fixed viewport height or overflow-hidden
        here any more — the dashboard scrolls like every other page once
        there's more content than one screen holds (Phase 6 added enough
        cards that the old fixed-height layout started silently clipping the
        bottom of the right column instead of scrolling to it).
      */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[340px_minmax(0,1fr)_340px]">
        <div className="space-y-4">
          <PomodoroTimer sessions={todaysSessions} tasks={tasks} activeSitting={activeSitting} onStartSitting={startSitting} compact />
          <section className="card p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">Today&apos;s tasks</h2>
              <Link href="/tasks" className="text-xs font-medium text-moss-700 dark:text-moss-400">Manage</Link>
            </div>
            <div className="space-y-2">
              {visibleTasks.map((task) => {
                const pinned = pinnedIds.includes(task.id);
                const taskCourse = task.courseId ? courses.find((item) => item.id === task.courseId) : undefined;
                return (
                  <div key={task.id} className="flex items-start gap-2 rounded-md border border-ink-200 p-2 text-sm dark:border-ink-800">
                    <input
                      className="mt-1"
                      type="checkbox"
                      checked={task.status === "done"}
                      onChange={async (event) => {
                        const done = event.target.checked;
                        await updateTask(user!.uid, task.id, computeStatusPatch(task, done ? "done" : "todo"));
                        if (done) await releaseSittings({ kind: "task", id: task.id }, task.title);
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <span className={clsx(task.status === "done" && "text-ink-400 line-through")}>{task.title}</span>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span
                          className={clsx(
                            "rounded px-1.5 py-0.5 font-semibold uppercase",
                            task.priority === "high" && "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-200",
                            task.priority === "medium" && "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
                            task.priority === "low" && "bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300"
                          )}
                        >
                          {task.priority}
                        </span>
                        <span className="rounded bg-moss-600/10 px-1.5 py-0.5 font-medium text-moss-700 dark:text-moss-500">
                          {categoryLabels[task.category]}
                        </span>
                        {taskCourse ? (
                          <span className="rounded bg-ink-100 px-1.5 py-0.5 font-medium text-ink-600 dark:bg-ink-800 dark:text-ink-300">
                            {taskCourse.code || taskCourse.name}
                          </span>
                        ) : null}
                        {task.dueDate ? <span className="text-ink-500">Due {task.dueDate}</span> : null}
                        {task.kind === "external" ? (
                          <span className="rounded bg-sky-100 px-1.5 py-0.5 font-semibold uppercase text-sky-700 dark:bg-sky-950 dark:text-sky-300">
                            Hard deadline
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <button
                      className={clsx("shrink-0", pinned ? "text-amberline" : "text-ink-300 hover:text-ink-500 dark:text-ink-600")}
                      onClick={() => (pinned ? unpinTask(task.id) : pinTask(task.id))}
                      disabled={!pinned && pinnedIds.length >= 3}
                      aria-label={pinned ? "Unpin task" : "Pin as a top priority"}
                      title={pinned ? "Unpin" : pinnedIds.length >= 3 ? "Up to 3 pinned at once" : "Pin as a top priority"}
                    >
                      <Star className="h-4 w-4" fill={pinned ? "currentColor" : "none"} />
                    </button>
                  </div>
                );
              })}
              {allTodaysTasks.length === 0 ? <p className="rounded-md border border-dashed border-ink-300 p-3 text-sm text-ink-500 dark:border-ink-700">No active tasks for today.</p> : null}
            </div>
            {allTodaysTasks.length > 5 ? (
              <button className="btn-secondary mt-3 w-full py-1.5 text-xs" onClick={() => setShowAllTasks((current) => !current)}>
                {showAllTasks ? "Show fewer" : `Show all (${allTodaysTasks.length})`}
              </button>
            ) : null}
          </section>
        </div>

        <div className="space-y-4">
          <NowCard
            date={clockDay}
            schedule={clockSchedule}
            tasks={tasks}
            courses={courses}
            dayOff={clockDayRecord?.dayOff}
            sessions={clockSessions}
            papers={papers}
            checkpoints={allCheckpoints}
            goals={goals}
          />
        </div>

        <div className="space-y-4">
          {widgets.has("workload") ? (
            <LoadIndexWidget
              snapshot={loadIndex}
              pace={workloadPace}
              debtHours={widgets.has("catchUpHours") ? debtHours : undefined}
              streak={liStreak}
              streakThreshold={streakThresholdOf(settings)}
              dayOff={Boolean(day?.dayOff)}
              catchUpClearedOn={settings.catchUpClearedOn}
              onClearCatchUp={() => {
                const before = settings.catchUpClearedOn;
                updateSettings({ catchUpClearedOn: today });
                toast({ message: `Catch-up hours cleared (${debtHours}h). Days from tomorrow count again.`, ms: 10000, action: { label: "Undo", onClick: () => updateSettings({ catchUpClearedOn: before }) } });
              }}
            />
          ) : null}
          <ReadingNowCard papers={papers} sessions={sessions} onBreak={isBreakMode(terms, today)} />
          {widgets.has("scratchpad") ? (
            <section className="card p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold">Scratchpad</h2>
                <button className="btn-secondary py-1.5 text-xs" onClick={() => user && saveDayFields(user.uid, today, { scratchpad: note })}>Save</button>
              </div>
              <textarea
                className="input h-28 resize-none"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Loose notes, equations, or tomorrow's first move."
              />
            </section>
          ) : null}
        </div>
      </div>
      {customizeOpen ? (
        <DashboardCustomizeDialog
          settings={settings}
          onChange={(widgetIds) => updateSettings({ dashboardWidgets: widgetIds })}
          onClose={() => setCustomizeOpen(false)}
        />
      ) : null}
    </div>
  );
}
