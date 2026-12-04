"use client";

import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameMonth,
  isToday,
  parseISO,
  startOfMonth,
  startOfWeek,
  subMonths
} from "date-fns";
import { orderBy } from "firebase/firestore";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { SectionHeader } from "@/components/section-header";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useCourseCheckpoints } from "@/hooks/use-course-checkpoints";
import { useUserSettings } from "@/hooks/use-user-settings";
import { isModuleEnabled } from "@/lib/features";
import { courseSlotsForDate } from "@/lib/courses";
import { scheduleDayKey } from "@/lib/dates";
import { getActiveTerm, isBreakMode } from "@/lib/terms";
import { weeklyPlanningSlotForDate } from "@/lib/weekplan";
import type { Course, DailySchedule, Task, Term } from "@/types";

export default function CalendarPage() {
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const { items: courses } = useUserCollection<Course>("courses", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: terms } = useUserCollection<Term>("terms", useMemo(() => [orderBy("startDate", "desc")], []));
  const { items: tasks } = useUserCollection<Task>("tasks", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { allCheckpoints } = useCourseCheckpoints(courses);
  const { items: schedules } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [orderBy("updatedAt", "desc")], []));
  const { settings } = useUserSettings();
  const coursesOn = isModuleEnabled(settings, "courses");

  const days = eachDayOfInterval({
    start: startOfWeek(startOfMonth(month), { weekStartsOn: 1 }),
    end: endOfWeek(endOfMonth(month), { weekStartsOn: 1 })
  });

  const today = scheduleDayKey();
  // plan/22 C1 — on a phone a month cell is ~48px wide, so its chips truncated to "R…"/"C…". There a
  // cell shows coloured dots and a tap picks the day; its full list shows under the grid. From sm up
  // a cell keeps its chips and still opens the day plan.
  const [picked, setPicked] = useState(today);
  /** A new month picks today if it's in that month, otherwise the 1st, so the list under the grid
   *  never describes a day from a month you've moved away from. */
  function changeMonth(next: Date) {
    setMonth(next);
    setPicked(today.startsWith(format(next, "yyyy-MM")) ? today : format(next, "yyyy-MM-dd"));
  }
  function dayContents(dateKey: string) {
    return {
      classes: isBreakMode(terms, dateKey) || !coursesOn ? [] : courseSlotsForDate(courses, dateKey),
      dueTasks: tasks.filter((task) => task.dueDate === dateKey),
      dueCheckpoints: coursesOn ? allCheckpoints.filter((checkpoint) => checkpoint.dueAt === dateKey) : [],
      hasSchedule: schedules.some((schedule) => schedule.dateKey === dateKey && schedule.slots.length > 0),
      weeklyPlanningSlot: weeklyPlanningSlotForDate(settings.weeklyPlanning, dateKey)
    };
  }
  const pickedContents = dayContents(picked);
  const pickedEmpty =
    !pickedContents.weeklyPlanningSlot && pickedContents.classes.length + pickedContents.dueCheckpoints.length + pickedContents.dueTasks.length === 0;
  const needsTerm = coursesOn && courses.length > 0 && !getActiveTerm(terms, today);

  return (
    <>
      <SectionHeader title="Calendar" eyebrow="Classes, assessments, and schedule status">
        <div className="flex items-center gap-2">
          <button className="btn-secondary px-2" onClick={() => changeMonth(subMonths(month, 1))} aria-label="Previous month">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="text-sm font-medium">{format(month, "MMMM yyyy")}</span>
          <button className="btn-secondary px-2" onClick={() => changeMonth(addMonths(month, 1))} aria-label="Next month">
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </SectionHeader>
      {needsTerm ? (
        <div className="card mb-4 flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
          <span>
            You have courses, but no active term — class blocks won&apos;t show on Calendar or Plan/Day until one covers today.
          </span>
          <Link href="/settings#term-add" className="btn-secondary py-1 text-xs">
            Set up a term
          </Link>
        </div>
      ) : null}
      <div className="mb-2 flex flex-wrap gap-3 text-xs text-ink-500">
        {coursesOn ? (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-fuchsia-500/60" />
              Class
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-sky-500/60" />
              Assessment due
            </span>
          </>
        ) : null}
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-amberline/60" />
          Task due
        </span>
      </div>
      <div className="card overflow-hidden p-0">
        <div className="grid grid-cols-7 border-b border-ink-200 text-xs font-semibold uppercase text-ink-500 dark:border-ink-800">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label) => (
            <div key={label} className="px-2 py-2 text-center">
              {label}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {days.map((day) => {
            const dateKey = format(day, "yyyy-MM-dd");
            const { classes, dueTasks, dueCheckpoints, hasSchedule, weeklyPlanningSlot } = dayContents(dateKey);
            const dots = [
              ...(weeklyPlanningSlot ? ["bg-moss-500"] : []),
              ...classes.map(() => "bg-fuchsia-500"),
              ...dueCheckpoints.map(() => "bg-sky-500"),
              ...dueTasks.map(() => "bg-amberline")
            ];
            return (
              <Link
                key={dateKey}
                href={`/plan/day?date=${dateKey}`}
                onClick={(event) => {
                  if (window.matchMedia("(max-width: 639px)").matches) {
                    event.preventDefault();
                    setPicked(dateKey);
                  }
                }}
                aria-current={picked === dateKey ? "date" : undefined}
                className={`min-h-16 border-b border-r border-ink-200 p-1.5 text-left text-xs transition hover:bg-ink-50 dark:border-ink-800 dark:hover:bg-ink-800 sm:min-h-28 sm:p-2 ${
                  isSameMonth(day, month) ? "" : "opacity-40"
                } ${picked === dateKey ? "bg-moss-500/10 sm:bg-transparent" : ""}`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`font-medium ${isToday(day) || dateKey === today ? "rounded-full bg-moss-600 px-1.5 py-0.5 text-white" : ""}`}
                  >
                    {format(day, "d")}
                  </span>
                  {hasSchedule ? <span className="h-1.5 w-1.5 rounded-full bg-moss-500" title="Schedule planned" aria-label="Schedule planned" /> : null}
                </div>
                {dots.length > 0 ? (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1 sm:hidden" aria-label={`${dots.length} item${dots.length === 1 ? "" : "s"}`}>
                    {dots.slice(0, 4).map((color, index) => (
                      <span key={index} className={`h-1.5 w-1.5 rounded-full ${color}`} />
                    ))}
                    {dots.length > 4 ? <span className="text-[10px] leading-none text-ink-500">+{dots.length - 4}</span> : null}
                  </div>
                ) : null}
                <div className="mt-1 hidden space-y-0.5 sm:block">
                  {weeklyPlanningSlot ? (
                    <p className="truncate rounded bg-moss-500/10 px-1 py-0.5 text-moss-700 dark:text-moss-300">Weekly planning</p>
                  ) : null}
                  {classes.slice(0, 2).map((slot) => (
                    <p key={slot.id} className="truncate rounded bg-fuchsia-500/10 px-1 py-0.5 text-fuchsia-700 dark:text-fuchsia-300">
                      {slot.title}
                    </p>
                  ))}
                  {dueCheckpoints.map((checkpoint) => (
                    <p key={checkpoint.id} className="truncate rounded bg-sky-500/10 px-1 py-0.5 text-sky-700 dark:text-sky-300">
                      Due: {checkpoint.title}
                    </p>
                  ))}
                  {dueTasks.slice(0, 2).map((task) => (
                    <p key={task.id} className={`truncate rounded bg-amberline/10 px-1 py-0.5 text-amber-700 dark:text-amber-300 ${task.status === "done" ? "line-through opacity-60" : ""}`}>
                      {task.title}
                    </p>
                  ))}
                  {classes.length > 2 || dueTasks.length > 2 ? (
                    <p className="truncate px-1 text-ink-500">
                      +{Math.max(0, classes.length - 2) + Math.max(0, dueTasks.length - 2)} more
                    </p>
                  ) : null}
                </div>
              </Link>
            );
          })}
        </div>
      </div>
      <section className="card mt-4 p-4 sm:hidden" aria-live="polite">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{format(parseISO(picked), "EEEE, d MMMM")}</h2>
          <Link href={`/plan/day?date=${picked}`} className="text-xs font-medium text-moss-700 hover:underline dark:text-moss-400">
            Open day plan →
          </Link>
        </div>
        {pickedEmpty ? (
          <p className="text-xs text-ink-500">Nothing on this day.{pickedContents.hasSchedule ? " It has a day plan." : ""}</p>
        ) : (
          <ul className="space-y-1 text-xs">
            {pickedContents.weeklyPlanningSlot ? (
              <li className="rounded bg-moss-500/10 px-2 py-1.5 text-moss-700 dark:text-moss-300">Weekly planning</li>
            ) : null}
            {pickedContents.classes.map((slot) => (
              <li key={slot.id} className="rounded bg-fuchsia-500/10 px-2 py-1.5 text-fuchsia-700 dark:text-fuchsia-300">
                {slot.startTime}–{slot.endTime} · {slot.title}
              </li>
            ))}
            {pickedContents.dueCheckpoints.map((checkpoint) => (
              <li key={checkpoint.id} className="rounded bg-sky-500/10 px-2 py-1.5 text-sky-700 dark:text-sky-300">
                Due: {checkpoint.title}
              </li>
            ))}
            {pickedContents.dueTasks.map((task) => (
              <li
                key={task.id}
                className={`rounded bg-amberline/10 px-2 py-1.5 text-amber-700 dark:text-amber-300 ${task.status === "done" ? "line-through opacity-60" : ""}`}
              >
                {task.title}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
