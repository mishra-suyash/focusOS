"use client";

import { clsx } from "clsx";
import { orderBy } from "firebase/firestore";
import { Plus, Sparkles, Star, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { CheckpointForm, checkpointTypeLabels } from "@/components/checkpoint-form";
import { ClassLogForm } from "@/components/class-log-form";
import { CourseForm } from "@/components/course-form";
import { CourseSessionsEditor } from "@/components/course-sessions-editor";
import { EmptyState, focusSection } from "@/components/empty-state";
import { InfoHint } from "@/components/info-hint";
import { ModuleGate } from "@/components/module-gate";
import { SectionHeader } from "@/components/section-header";
import { isOpenTask } from "@/lib/tasks";
import { useAuth } from "@/components/auth-provider";
import { useReleaseSittings } from "@/hooks/use-release-sittings";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useCourseCheckpoints } from "@/hooks/use-course-checkpoints";
import { useUserSettings } from "@/hooks/use-user-settings";
import { callAiTask } from "@/lib/ai/client";
import type { PrepPlanOutput } from "@/lib/ai/schemas";
import { saveClassLogEntry } from "@/lib/classlog";
import {
  bucketWeeklyTarget,
  completedMinutesThisWeek,
  coursesByTerm,
  courseSlotsForDate,
  currentWeekDateKeys,
  plannedMinutesThisWeek,
  dayOfWeekLabels,
  effectiveCourseStatus,
  scheduledMinutesThisWeek
} from "@/lib/courses";
import { resyncFutureClassSlots, syncRevisionTemplate } from "@/lib/courses-sync";
import { classMinutesForWeek } from "@/lib/tracking";
import { scheduleDayKey, todayKey } from "@/lib/dates";
import { computeCourseCoverage, loadIndexBand, loadIndexBandLabels, loadIndexBandStyles } from "@/lib/loadindex";
import { taskBucketLabels, taskBuckets } from "@/lib/options";
import { formatTermDate, getActiveTerm, isBreakMode } from "@/lib/terms";
import {
  createCheckpoint,
  createCourse,
  deleteCheckpoint,
  deleteCourse,
  subscribeCourseClassLogs,
  subscribeCourseTopics,
  updateCheckpoint,
  updateCourse,
  updateRecurringTaskTemplate,
  updateTopic
} from "@/lib/firestore";
import type {
  Checkpoint,
  CheckpointStatus,
  ClassLog,
  Course,
  CourseSession,
  DailySchedule,
  Goal,
  NewCourse,
  Paper,
  PomodoroSession,
  RecurringTaskTemplate,
  RevisionItem,
  Task,
  Term,
  Topic
} from "@/types";

const CHECKPOINT_STATUSES: CheckpointStatus[] = ["upcoming", "prepping", "submitted", "done", "missed"];

function CoursesPageContent() {
  const { user } = useAuth();
  const today = todayKey();
  const { settings } = useUserSettings();
  const workMinutes = settings.workMinutes ?? 25;
  const { items: terms } = useUserCollection<Term>("terms", useMemo(() => [orderBy("startDate", "desc")], []));
  const { items: courses, loading: coursesLoading } = useUserCollection<Course>("courses", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: revisionItems } = useUserCollection<RevisionItem>("revisionItems", useMemo(() => [], []));
  const { checkpointsByCourse } = useCourseCheckpoints(courses);
  // Fetched in full and grouped client-side, same as every other collection on this page (and
  // everywhere else in the app — there's no where()-filtered client subscription anywhere in this
  // codebase) rather than one filtered subscription per course card.
  const { items: recurringTemplates } = useUserCollection<RecurringTaskTemplate>("recurringTaskTemplates", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: papers } = useUserCollection<Paper>("papers", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: tasks } = useUserCollection<Task>("tasks", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: goals } = useUserCollection<Goal>("goals", useMemo(() => [orderBy("createdAt", "desc")], []));
  // plan/14 §6.4 — completedMinutesThisWeek now measures real session minutes instead of a
  // pomodoro-count estimate, so it needs every session, not just this course's tasks.
  const { items: sessions } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [orderBy("completedAt", "desc")], []));
  // plan/16 §5.4 — a revision target with no minutes *planned* on a day this week now says so, which
  // is the mitigation the plan pairs with making the auto template opt-in: with nothing generating
  // the work passively, an unplanned target must be visible rather than quietly doing nothing.
  const { items: schedules } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [orderBy("updatedAt", "desc")], []));

  // Active courses by default; finished and dropped ones a click away. Read from the derived status,
  // so a course whose end date has passed moves across on its own.
  const [view, setView] = useState<"active" | "past">("active");
  // plan/22 X4 — the add form sits behind "Add a course" once there are courses, as on Papers: always
  // open, it pushed your courses a screen down on a phone and took an empty 380px column on a wide one.
  // Open when there are none yet, and when a link lands on #course-add.
  const [addOpen, setAddOpen] = useState(false);
  useEffect(() => {
    if (window.location.hash === "#course-add") setAddOpen(true);
  }, []);
  const showAdd = addOpen || (!coursesLoading && courses.length === 0);
  const activeCourses = courses.filter((course) => effectiveCourseStatus(course, today) === "active");
  const pastCourses = courses.filter((course) => effectiveCourseStatus(course, today) !== "active");
  const shown = view === "active" ? activeCourses : pastCourses;
  const groups = coursesByTerm(shown, terms);
  const showGroupHeaders = shown.some((course) => terms.some((term) => term.id === course.termId));
  const currentTerm = getActiveTerm(terms, scheduleDayKey());

  /** A new course's revision hours (if set at creation) get their auto "Revise" template the same
   * turn it's created — `createCourse` returns the new id specifically so this doesn't need a
   * second round-trip to look it up. */
  async function handleCreateCourse(course: NewCourse) {
    const id = await createCourse(user!.uid, course);
    setAddOpen(false);
    if (course.targetMinutesPerWeek) {
      await syncRevisionTemplate(
        user!.uid,
        { id, name: course.name, targetMinutesPerWeek: course.targetMinutesPerWeek, startDate: course.startDate, endDate: course.endDate },
        [],
        workMinutes
      );
    }
  }

  return (
    <>
      <SectionHeader title="Courses" eyebrow="Coursework and class schedule">
        {courses.length > 0 ? (
          <button className="btn-secondary py-1.5 text-xs" onClick={() => setAddOpen((open) => !open)} aria-expanded={showAdd}>
            {addOpen ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {addOpen ? "Close" : "Add a course"}
          </button>
        ) : null}
      </SectionHeader>
      <div className={clsx("grid grid-cols-[minmax(0,1fr)] gap-6", showAdd && "xl:grid-cols-[380px_1fr]")}>
        {showAdd ? (
          <section id="course-add" className="card p-5">
            <h2 className="mb-4 text-lg font-semibold">Add a course</h2>
            <CourseForm terms={terms} onCreate={handleCreateCourse} />
          </section>
        ) : null}
        <section className="space-y-4">
          {courses.length === 0 ? (
            <EmptyState
              sentence="Your classes, assessments, and what each lecture covered."
              primary={{ label: "Add a course", onClick: () => focusSection("course-add") }}
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Which courses to show">
                {(["active", "past"] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={view === key}
                    onClick={() => setView(key)}
                    className={clsx(
                      "rounded-full border px-3 py-1 text-xs font-medium",
                      view === key
                        ? "border-moss-600 bg-moss-600 text-white"
                        : "border-ink-200 text-ink-600 hover:border-moss-500 hover:text-moss-700 dark:border-ink-700 dark:text-ink-300 dark:hover:text-moss-400"
                    )}
                  >
                    {key === "active" ? "Active" : "Past & dropped"} · {key === "active" ? activeCourses.length : pastCourses.length}
                  </button>
                ))}
              </div>
              {shown.length === 0 ? (
                <p className="card p-5 text-sm text-ink-500">
                  {view === "active" ? "No active courses. Finished and dropped ones are under Past & dropped." : "Nothing finished or dropped yet."}
                </p>
              ) : null}
              {groups.map((group) => (
                <div key={group.term?.id ?? "no-term"} className="space-y-4">
                  {showGroupHeaders ? (
                    <h2 className="flex flex-wrap items-baseline gap-x-2 pt-1 text-sm font-semibold">
                      {group.term?.name ?? "No term"}
                      {group.term ? (
                        <span className="text-xs font-normal text-ink-500">
                          {formatTermDate(group.term.startDate)} – {formatTermDate(group.term.endDate)}
                          {group.term.id === currentTerm?.id ? " · current" : ""}
                        </span>
                      ) : null}
                    </h2>
                  ) : null}
                  {group.courses.map((course) => (
                    <CourseCard
                      key={course.id}
                      course={course}
                      terms={terms}
                      today={today}
                      workMinutes={workMinutes}
                      checkpoints={checkpointsByCourse[course.id] ?? []}
                      revisionItems={revisionItems}
                      recurringTemplates={recurringTemplates.filter((item) => item.courseId === course.id)}
                      papers={papers.filter((item) => item.relatedCourseId === course.id)}
                      courseTasks={tasks.filter((item) => item.courseId === course.id)}
                      sessions={sessions}
                      schedules={schedules}
                      openTasks={tasks.filter((item) => item.courseId === course.id && isOpenTask(item, todayKey()))}
                      linkedGoals={goals.filter((item) => item.linked.courseIds.includes(course.id))}
                    />
                  ))}
                </div>
              ))}
            </>
          )}
        </section>
      </div>
    </>
  );
}

function CourseCard({
  course,
  terms,
  today,
  workMinutes,
  checkpoints,
  revisionItems,
  recurringTemplates,
  papers,
  courseTasks,
  openTasks,
  linkedGoals,
  sessions,
  schedules
}: {
  course: Course;
  terms: Term[];
  today: string;
  workMinutes: number;
  checkpoints: Checkpoint[];
  revisionItems: RevisionItem[];
  recurringTemplates: RecurringTaskTemplate[];
  papers: Paper[];
  /** Every task on this course regardless of status — the weekly buckets panel's "scheduled"/"done" totals need done tasks too, unlike `openTasks` below. */
  courseTasks: Task[];
  openTasks: Task[];
  linkedGoals: Goal[];
  /** Every session in the app — `completedMinutesThisWeek` (plan/14 §6.4) filters to this course/bucket itself. */
  sessions: PomodoroSession[];
  /** Every day's saved schedule — `plannedMinutesThisWeek` (plan/16 §5.8) filters to this course/bucket. */
  schedules: DailySchedule[];
}) {
  const { user } = useAuth();
  const [editingSessions, setEditingSessions] = useState(false);
  const [logs, setLogs] = useState<ClassLog[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const status = effectiveCourseStatus(course, today);
  const term = terms.find((item) => item.id === course.termId);
  const coverage = computeCourseCoverage(topics, revisionItems, course.id);
  // L4 (plan/14 §2.4) — "Active" on a course meant only "not dropped/completed," which said
  // nothing about whether its classes will actually materialize on the timeline: with no term
  // covering today, `courseSlotsForDate` is never called for this course at all. `/plan/calendar`
  // and `/plan/day` already warn about this; the course card — the one page where the sessions were
  // configured — showed no warning and actively contradicted them with an ACTIVE badge.
  const classesWontShow = status === "active" && course.sessions.length > 0 && isBreakMode(terms, today);
  // plan/17 §7.2 — the same "placed" the weekly planner uses: worked on days behind you, planned from
  // today on, so a missed revision sitting reads as still to do here too.
  const nowClock = new Date();
  const plannedRevisionMinutes = plannedMinutesThisWeek(schedules, course.id, "revision", currentWeekDateKeys(), {
    todayKey: scheduleDayKey(nowClock),
    nowMinutes: nowClock.getHours() * 60 + nowClock.getMinutes(),
    sessions
  });

  // plan/14 §6.3 — Class time is real course time but not focus time, so it's summed separately
  // from the buckets above rather than folded into `completedMinutesThisWeek`. Gated by
  // `isBreakMode` per date the same way `/plan/day` and `/plan/calendar` gate `courseSlotsForDate`
  // (§6.1's comment on that function), so a course mid-break correctly shows 0 rather than phantom
  // class blocks the day itself will never materialize.
  const weekDateKeys = currentWeekDateKeys();
  const courseSlotsByDate: Record<string, { startTime: string; endTime: string }[]> = {};
  for (const dateKey of weekDateKeys) {
    courseSlotsByDate[dateKey] = isBreakMode(terms, dateKey) ? [] : courseSlotsForDate([course], dateKey);
  }
  const heldDates = weekDateKeys.filter((dateKey) => courseSlotsByDate[dateKey].length > 0);
  const loggedDates = new Set(logs.filter((log) => weekDateKeys.includes(log.date)).map((log) => log.date));
  const classMinutes = classMinutesForWeek(courseSlotsByDate, logs, weekDateKeys);

  useEffect(() => {
    if (!user) return;
    return subscribeCourseClassLogs(user.uid, course.id, setLogs);
  }, [user, course.id]);

  useEffect(() => {
    if (!user) return;
    return subscribeCourseTopics(user.uid, course.id, setTopics);
  }, [user, course.id]);

  const releaseSittings = useReleaseSittings();

  async function saveSessions(sessions: CourseSession[]) {
    if (!user) return;
    await updateCourse(user.uid, course.id, { sessions });
    await resyncFutureClassSlots(user.uid, { ...course, sessions }, scheduleDayKey(), terms);
    setEditingSessions(false);
  }

  /** plan §7's open question, resolved: a course flipped to "dropped" OR "completed" also pauses
   * (not deletes — still reactivatable) every one of its recurring templates in the same write,
   * rather than relying only on each template's own copied-at-creation endDate — a course with no
   * term and no explicit dates has no endDate to copy in the first place, so without this a
   * template on a manually-completed course would otherwise keep generating forever. */
  async function changeStatus(nextStatus: Course["status"]) {
    if (!user) return;
    await updateCourse(user.uid, course.id, { status: nextStatus });
    if (nextStatus === "active") return;
    await Promise.all(
      recurringTemplates.filter((template) => template.active).map((template) => updateRecurringTaskTemplate(user.uid, template.id, { active: false }))
    );
    await releaseSittings({ kind: "course", id: course.id }, course.name);
  }

  return (
    <article className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold">{course.name}</h3>
            <StatusBadge status={status} />
          </div>
          <p className="text-sm text-ink-500 dark:text-ink-400">
            {[course.code, course.instructor, term?.name].filter(Boolean).join(" · ") || "No details"}
          </p>
          {topics.length > 0 ? (
            <p className="mt-1 flex items-center gap-1 text-xs text-ink-500 dark:text-ink-400">
              Topics revised: {Math.round(coverage * 100)}% at least once
              <InfoHint term="topicsRevised" />
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <select className="input py-1.5 text-xs" value={course.status} onChange={(e) => changeStatus(e.target.value as Course["status"])}>
            <option value="active">Active</option>
            <option value="completed">Completed</option>
            <option value="dropped">Dropped</option>
          </select>
          <button className="btn-secondary px-2 py-1.5" onClick={() => user && deleteCourse(user.uid, course.id)} aria-label="Delete course">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {course.sessions.map((session) => (
          <span key={session.id} className="rounded-md bg-ink-50 px-2 py-1 text-xs text-ink-600 dark:bg-ink-800 dark:text-ink-300">
            {dayOfWeekLabels[session.dayOfWeek].slice(0, 3)} {session.startTime}-{session.endTime}
          </span>
        ))}
        <button className="text-xs font-medium text-moss-700 hover:underline dark:text-moss-400" onClick={() => setEditingSessions((current) => !current)}>
          {editingSessions ? "Close" : "Edit sessions"}
        </button>
      </div>
      {editingSessions ? (
        <CourseSessionsEditor initialSessions={course.sessions} onSave={saveSessions} onCancel={() => setEditingSessions(false)} />
      ) : null}
      {classesWontShow ? (
        <p className="mt-2 rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
          &ldquo;Active&rdquo; here means the course isn&apos;t dropped or completed — it doesn&apos;t mean its classes are on the timeline. No term covers today, so these sessions won&apos;t show on Plan → Day or Calendar until one does.{" "}
          <Link href="/settings#term-add" className="font-medium underline">
            Add a term
          </Link>
        </p>
      ) : null}

      <div className="mt-3 space-y-1.5">
        <div className="mb-1 flex items-center justify-between">
          <p className="label">This week&apos;s buckets</p>
          <Link href="/plan/week" className="text-xs font-medium text-moss-700 hover:underline dark:text-moss-400">
            Change in weekly planning
          </Link>
        </div>
        {taskBuckets.map((bucket) => {
          const target = bucketWeeklyTarget(course, bucket, linkedGoals);
          const scheduled = scheduledMinutesThisWeek(courseTasks, course.id, bucket, workMinutes);
          const done = completedMinutesThisWeek(sessions, courseTasks, course.id, bucket);
          if (bucket === "goal") {
            return (
              <BucketRow key={bucket} label={taskBucketLabels[bucket]} infoHint="bucketGoal" target={target} scheduled={scheduled} done={done} linkedGoals={linkedGoals} />
            );
          }
          if (bucket === "revision") {
            const revisionTemplate = recurringTemplates.find((template) => template.generatedFrom === "courseRevisionTarget");
            return (
              <div key={bucket}>
                <BucketRow
                  label={taskBucketLabels[bucket]}
                  infoHint="revisionHoursPerWeek"
                  target={target}
                  scheduled={scheduled}
                  done={done}
                  paused={Boolean(revisionTemplate && !revisionTemplate.active)}
                />
                <AutoRevisionRow course={course} target={target} plannedThisWeek={plannedRevisionMinutes} hasTemplate={Boolean(revisionTemplate)} workMinutes={workMinutes} recurringTemplates={recurringTemplates} />
              </div>
            );
          }
          return <BucketRow key={bucket} label={taskBucketLabels[bucket]} infoHint="bucketAssignmentBacklog" target={target} scheduled={scheduled} done={done} />;
        })}
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-ink-50 px-2 py-1.5 text-xs dark:bg-ink-800">
          <span className="inline-flex w-20 shrink-0 items-center gap-1 font-medium">
            Class time
            <InfoHint term="classTime" />
          </span>
          <span className="ml-auto rounded px-1.5 py-0.5 font-medium text-ink-500">
            {formatHours(classMinutes)} done
            {heldDates.length > 0 ? ` · ${loggedDates.size} of ${heldDates.length} logged` : ""}
          </span>
        </div>
      </div>

      <div className="mt-4">
        <p className="label mb-2 flex items-center gap-1">
          Assessments
          <InfoHint term="assessment" />
        </p>
        <div className="space-y-2">
          {checkpoints.map((checkpoint) => (
            <CheckpointRow key={checkpoint.id} courseId={course.id} checkpoint={checkpoint} topics={topics} />
          ))}
          {checkpoints.length === 0 ? <p className="text-sm text-ink-500">No assessments yet.</p> : null}
        </div>
        <div className="mt-2">
          <CheckpointForm courseId={course.id} onCreate={(checkpoint) => createCheckpoint(user!.uid, course.id, checkpoint)} />
        </div>
      </div>

      <div className="mt-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="label flex items-center gap-1">Recurring commitments</p>
          <Link href="/tasks" className="text-xs font-medium text-moss-700 hover:underline dark:text-moss-400">
            Manage in Tasks
          </Link>
        </div>
        {recurringTemplates.length === 0 ? (
          <p className="text-sm text-ink-500">No recurring commitments yet — add one from Tasks.</p>
        ) : (
          <div className="space-y-1">
            {recurringTemplates.map((template) => (
              <p key={template.id} className={`truncate rounded-md bg-ink-50 px-2 py-1 text-xs dark:bg-ink-800 ${template.active ? "text-ink-600 dark:text-ink-300" : "text-ink-400 line-through"}`}>
                {template.title} · {dayOfWeekLabels[template.daysOfWeek[0]]?.slice(0, 3) ?? ""}
                {template.daysOfWeek.length > 1 ? ` +${template.daysOfWeek.length - 1}` : ""} · {template.cadence === "biweekly" ? "every 2 weeks" : "every week"}
              </p>
            ))}
          </div>
        )}
      </div>

      {papers.length > 0 || openTasks.length > 0 || linkedGoals.length > 0 ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          {papers.length > 0 ? (
            <div>
              <p className="label mb-2">Papers</p>
              <div className="space-y-1">
                {papers.map((paper) => (
                  <Link key={paper.id} href={`/papers/${paper.id}`} className="block truncate rounded-md bg-ink-50 px-2 py-1 text-xs text-ink-600 hover:underline dark:bg-ink-800 dark:text-ink-300">
                    {paper.title}
                  </Link>
                ))}
              </div>
            </div>
          ) : null}
          {openTasks.length > 0 ? (
            <div>
              <p className="label mb-2">Open tasks</p>
              <div className="space-y-1">
                {openTasks.map((task) => (
                  <p key={task.id} className="truncate rounded-md bg-ink-50 px-2 py-1 text-xs text-ink-600 dark:bg-ink-800 dark:text-ink-300">
                    {task.title}
                  </p>
                ))}
              </div>
            </div>
          ) : null}
          {linkedGoals.length > 0 ? (
            <div>
              <p className="label mb-2">Linked goals</p>
              <div className="space-y-1">
                {linkedGoals.map((goal) => (
                  <p key={goal.id} className="truncate rounded-md bg-ink-50 px-2 py-1 text-xs text-ink-600 dark:bg-ink-800 dark:text-ink-300">
                    {goal.title}
                  </p>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div>
          <p className="label mb-2 flex items-center gap-1">
            Log a class
            <InfoHint term="logAClass" />
          </p>
          <ClassLogForm onSave={(input) => saveClassLogEntry(user!.uid, course, input)} />
          {logs.length > 0 ? (
            <div className="mt-2 space-y-1">
              {logs.slice(0, 5).map((log) => (
                <p key={log.id} className="text-xs text-ink-500">
                  {log.date} · {log.attendance} · {log.topicIds.length} topic{log.topicIds.length === 1 ? "" : "s"}
                </p>
              ))}
            </div>
          ) : null}
        </div>
        <div>
          <p className="label mb-2">Topics</p>
          <div className="max-h-48 space-y-1 overflow-auto">
            {topics.map((topic) => (
              <div key={topic.id} className="flex items-center justify-between gap-2 rounded-md bg-ink-50 px-2 py-1 text-xs dark:bg-ink-800">
                <span className={topic.status === "retired" ? "text-ink-400 line-through" : ""}>{topic.title}</span>
                <div className="flex items-center gap-2">
                  <span className="text-ink-500">confidence {topic.confidence}/5</span>
                  <button
                    className="text-ink-400 hover:text-moss-700"
                    onClick={() => user && updateTopic(user.uid, topic.id, { status: topic.status === "active" ? "retired" : "active" })}
                  >
                    {topic.status === "active" ? "Retire" : "Reactivate"}
                  </button>
                </div>
              </div>
            ))}
            {topics.length === 0 ? <p className="text-sm text-ink-500">Topics appear here once you log a class.</p> : null}
          </div>
        </div>
      </div>
    </article>
  );
}

function formatHours(minutes: number): string {
  const hours = minutes / 60;
  return `${hours % 1 === 0 ? hours : hours.toFixed(1)}h`;
}

/**
 * One row of a course's weekly-buckets panel: the target (editable for assignment/backlog/revision,
 * read-only/derived for goal — no `onSave` passed), and `done · scheduled · target` for the current
 * week. The `scheduled` vs `target` ratio reuses `loadIndexBand`/`loadIndexBandStyles`
 * (lib/loadindex.ts) — the same "behind/on track/ahead/overrun" language already used for the
 * daily Load Index — rather than inventing a second color scale for the same idea.
 */
function BucketRow({
  label,
  infoHint,
  target,
  scheduled,
  done,
  linkedGoals,
  paused
}: {
  label: string;
  infoHint?: "revisionHoursPerWeek" | "bucketAssignmentBacklog" | "bucketGoal";
  target: number;
  scheduled: number;
  done: number;
  /** plan/13 B6 — only meaningful for the read-only "goal" row, so the target can link straight to the goal(s) it comes from instead of leaving a user to hunt for it on /goals. */
  linkedGoals?: Goal[];
  /** plan/13 B10 — the Revision row's own auto-generated task can be paused by hand without the hours target changing, which otherwise leaves this row looking like it's still being pursued. */
  paused?: boolean;
}) {
  const band = target > 0 ? loadIndexBand(scheduled / target) : null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md bg-ink-50 px-2 py-1.5 text-xs dark:bg-ink-800">
      <span className="inline-flex w-20 shrink-0 items-center gap-1 font-medium">
        {label}
        {infoHint ? <InfoHint term={infoHint} /> : null}
      </span>
      {paused ? <span className="text-amber-700 dark:text-amber-400">(auto-task paused)</span> : null}
      {linkedGoals && linkedGoals.length > 0 ? (
        <span className="text-ink-500">
          from{" "}
          {linkedGoals.map((goal, index) => (
            <span key={goal.id}>
              {index > 0 ? ", " : ""}
              <Link href={`/goals#goal-${goal.id}`} className="underline hover:text-moss-700 dark:hover:text-moss-400">
                {goal.title}
              </Link>
              {goal.linked.courseIds.length > 1 ? ` (shared with ${goal.linked.courseIds.length - 1} other course${goal.linked.courseIds.length - 1 === 1 ? "" : "s"})` : ""}
            </span>
          ))}
        </span>
      ) : linkedGoals ? (
        <span className="text-ink-500">No linked goals</span>
      ) : null}
      <span className={`ml-auto rounded px-1.5 py-0.5 font-medium ${band ? loadIndexBandStyles[band] : "text-ink-500"}`}>
        {band ? `${loadIndexBandLabels[band]} · ` : ""}
        {formatHours(done)} done · {formatHours(scheduled)} scheduled{target > 0 ? ` · ${formatHours(target)} target` : ""}
      </span>
    </div>
  );
}

function StatusBadge({ status }: { status: Course["status"] }) {
  const styles: Record<Course["status"], string> = {
    active: "bg-moss-600/10 text-moss-700 dark:text-moss-400",
    completed: "bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300",
    dropped: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300"
  };
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase ${styles[status]}`}>{status}</span>;
}

function CheckpointRow({ courseId, checkpoint, topics }: { courseId: string; checkpoint: Checkpoint; topics: Topic[] }) {
  const { user } = useAuth();
  const [score, setScore] = useState("");
  const [max, setMax] = useState("");
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const showResult = checkpoint.status === "done";
  const releaseSittings = useReleaseSittings();

  async function generatePrepPlan() {
    if (!user) return;
    setGenerating(true);
    setError("");
    try {
      const scopedTopics = checkpoint.topicIds.length > 0 ? topics.filter((topic) => checkpoint.topicIds.includes(topic.id)) : topics;
      const { output } = await callAiTask<PrepPlanOutput>(user, "checkpoint.prepPlan", {
        title: checkpoint.title,
        type: checkpoint.type,
        dueAt: checkpoint.dueAt,
        topics: scopedTopics.map((topic) => ({ title: topic.title, confidence: topic.confidence }))
      });
      await updateCheckpoint(user.uid, courseId, checkpoint.id, { prepPlan: output.steps });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate a prep plan.");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="rounded-md border border-ink-200 p-2 text-sm dark:border-ink-800">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="rounded bg-ink-50 px-1.5 py-0.5 text-[11px] font-semibold uppercase text-ink-600 dark:bg-ink-800 dark:text-ink-300">
            {checkpointTypeLabels[checkpoint.type]}
          </span>
          <span>{checkpoint.title}</span>
          {checkpoint.weightPct != null ? <span className="text-xs text-ink-500">({checkpoint.weightPct}%)</span> : null}
          {checkpoint.requiresPrep ? <Star className="h-3 w-3 text-amberline" aria-label="Needs prep" /> : null}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-ink-500">{checkpoint.dueAt}</span>
          <select
            className="input py-1 text-xs"
            value={checkpoint.status}
            onChange={async (e) => {
              if (!user) return;
              const status = e.target.value as CheckpointStatus;
              await updateCheckpoint(user.uid, courseId, checkpoint.id, { status });
              if (status === "submitted" || status === "done" || status === "missed") await releaseSittings({ kind: "checkpoint", id: checkpoint.id }, checkpoint.title);
            }}
          >
            {CHECKPOINT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
          <button className="text-ink-400 hover:text-red-600" onClick={() => user && deleteCheckpoint(user.uid, courseId, checkpoint.id)} aria-label="Delete assessment">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {checkpoint.requiresPrep ? (
        <div className="mt-2">
          <button className="btn-secondary py-1 text-xs" onClick={generatePrepPlan} disabled={generating}>
            <Sparkles className="h-3 w-3" />
            {generating ? "Generating..." : checkpoint.prepPlan?.length ? "Regenerate prep plan" : "Generate prep plan"}
          </button>
          {error ? <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p> : null}
          {checkpoint.prepPlan?.length ? (
            <ol className="mt-2 list-inside list-decimal space-y-0.5 text-xs text-ink-600 dark:text-ink-300">
              {checkpoint.prepPlan.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
      {showResult ? (
        <div className="mt-2 flex items-center gap-2 text-xs">
          <span className="text-ink-500">Result:</span>
          <input className="input w-16 py-1" type="number" placeholder="score" value={checkpoint.result?.score ?? score} onChange={(e) => setScore(e.target.value)} />
          <span>/</span>
          <input className="input w-16 py-1" type="number" placeholder="max" value={checkpoint.result?.max ?? max} onChange={(e) => setMax(e.target.value)} />
          <button
            className="btn-secondary px-2 py-1"
            onClick={() => user && score && max && updateCheckpoint(user.uid, courseId, checkpoint.id, { result: { score: Number(score), max: Number(max) } })}
          >
            Save
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default function CoursesPage() {
  return (
    <ModuleGate moduleId="courses">
      <CoursesPageContent />
    </ModuleGate>
  );
}

/**
 * plan/16 §5.4, settling §8 Q8 — the per-course switch for the auto revision template, plus the one
 * line that has to exist alongside it.
 *
 * With the switch off, a course's `targetMinutesPerWeek` stops silently becoming recurring tasks
 * that land on days nobody picked a time for. The target keeps its real job — it is the weekly
 * planner's revision input — but that makes weekly planning the only route by which it becomes
 * real, so an unplanned target has to be *visible*. Hence the second line: a target with no minutes
 * on any day this week says so, and links to the planner, rather than looking pursued because a
 * number is set.
 *
 * Turning the switch off pauses the template and never deletes it; the tasks it already generated
 * are the user's and are left exactly where they are.
 */
function AutoRevisionRow({
  course,
  target,
  plannedThisWeek,
  hasTemplate,
  workMinutes,
  recurringTemplates
}: {
  course: Course;
  target: number;
  plannedThisWeek: number;
  hasTemplate: boolean;
  workMinutes: number;
  recurringTemplates: RecurringTaskTemplate[];
}) {
  const { user } = useAuth();
  const [saving, setSaving] = useState(false);
  // Absent reads as on for a course that already has a template (nothing regresses) and off for one
  // that doesn't — the same rule `syncRevisionTemplate` applies, kept identical here so the switch
  // never shows a state the sync wouldn't act on.
  const enabled = course.autoRevisionTasks ?? hasTemplate;

  async function toggle(next: boolean) {
    if (!user) return;
    setSaving(true);
    try {
      await updateCourse(user.uid, course.id, { autoRevisionTasks: next });
      await syncRevisionTemplate(
        user.uid,
        { ...course, autoRevisionTasks: next },
        recurringTemplates.filter((template) => template.courseId === course.id),
        workMinutes
      );
    } finally {
      setSaving(false);
    }
  }

  if (target <= 0) return null;
  return (
    <div className="mt-1 space-y-1 pl-2 text-[11px] text-ink-500">
      <label className="flex items-center gap-2">
        <input type="checkbox" className="h-3 w-3" checked={enabled} disabled={saving} onChange={(event) => toggle(event.target.checked)} />
        <span>Generate revision tasks automatically each week</span>
      </label>
      {!enabled && plannedThisWeek === 0 ? (
        <p className="text-amber-700 dark:text-amber-400">
          This target isn&apos;t scheduled yet this week.{" "}
          <Link href="/plan/week" className="underline">
            Plan it
          </Link>
          .
        </p>
      ) : null}
    </div>
  );
}
