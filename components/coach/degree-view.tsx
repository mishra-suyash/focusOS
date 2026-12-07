"use client";

import { clsx } from "clsx";
import { orderBy } from "firebase/firestore";
import { useMemo, useState } from "react";
import { PlaceBlockDialog, type PlaceBlockRequest } from "@/components/plan/place-block-dialog";
import { useCoachData } from "@/hooks/use-coach-data";
import { useCourseCheckpoints } from "@/hooks/use-course-checkpoints";
import { useDegreeWork } from "@/hooks/use-work-data";
import { useUserCollection } from "@/hooks/use-user-collection";
import { adminItems, degreeItems, type DegreeItem } from "@/lib/degree";
import { computeMetrics, formatMetricValue } from "@/lib/metrics";
import { mondayOf, weekProgress } from "@/lib/coach";
import { degreeCourseIds } from "@/lib/terms";
import type { Course, Term } from "@/types";

/** plan/23 §7.2/§7.3 — degree deadlines in the next 21 days, minutes this week, sittings still needed, "at risk"; and admin and personal tasks due. */
export function CoachDegree() {
  const { inputs } = useCoachData();
  const { tasks, slotInputs, today } = useDegreeWork();
  const { items: courses } = useUserCollection<Course>("courses", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: terms } = useUserCollection<Term>("terms", useMemo(() => [orderBy("startDate", "desc")], []));
  const [placing, setPlacing] = useState<PlaceBlockRequest | null>(null);
  const degreeIds = useMemo(() => degreeCourseIds(courses, terms), [courses, terms]);
  const degreeCourses = useMemo(() => courses.filter((course) => degreeIds.has(course.id)), [courses, degreeIds]);
  const { allCheckpoints: checkpoints } = useCourseCheckpoints(degreeCourses);

  const items = useMemo(() => degreeItems({ courses, terms, checkpoints, tasks, slotRefInputs: slotInputs, today, horizonDays: 21 }), [courses, terms, checkpoints, tasks, slotInputs, today]);
  const admin = useMemo(() => adminItems({ tasks, today, horizonDays: 21 }), [tasks, today]);
  const start = mondayOf(today);
  const minutes = computeMetrics(inputs, start, weekProgress(start, today).elapsedThrough < start ? start : weekProgress(start, today).elapsedThrough, ["degreeMinutes"]).degreeMinutes?.value ?? 0;
  const degreeTerms = terms.filter((term) => term.kind === "degree");

  function schedule(item: DegreeItem) {
    setPlacing({ heading: `Schedule work on ${item.title}`, title: item.title, type: "admin", objective: item.kind === "task" ? { kind: "lifeTask", id: item.id } : undefined, taskIds: item.kind === "task" ? [item.id] : undefined, track: "degree", minutes: 50 });
  }

  return (
    <div className="space-y-6">
      <section className="card p-4" aria-label="Online degree">
        <div className="mb-2 flex flex-wrap items-baseline gap-3">
          <h2 className="text-lg font-semibold">Online degree</h2>
          <span className="text-sm text-ink-500">{formatMetricValue(minutes, "min")} this week</span>
        </div>
        {degreeTerms.length === 0 ? <p className="text-sm text-ink-500">No degree term yet. Add one in Settings → Terms (kind: Online degree), put the degree courses in it, and their sessions count as degree work, apart from PhD focus and out of Workload.</p> : null}
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={`${item.kind}-${item.id}`} className={clsx("flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm", item.atRisk ? "border-red-400/60" : "border-ink-200 dark:border-ink-700")}>
              <span className="min-w-0 flex-1">
                {item.title} {item.courseName ? <span className="text-xs text-ink-500">· {item.courseName}</span> : null}
              </span>
              <span className="text-xs text-ink-500">due {item.dueDate} ({item.daysLeft <= 0 ? (item.daysLeft === 0 ? "today" : `${-item.daysLeft}d late`) : `${item.daysLeft}d`})</span>
              {item.sittingsLeft !== null ? <span className="text-xs">{item.sittingsLeft} sitting{item.sittingsLeft === 1 ? "" : "s"} left · {item.blocksPlanned} planned</span> : null}
              {item.atRisk ? <span className="rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-medium text-red-700 dark:bg-red-900/30 dark:text-red-300">At risk</span> : null}
              <button className="btn-secondary px-2 py-0.5 text-xs" onClick={() => schedule(item)}>Schedule</button>
            </li>
          ))}
          {items.length === 0 && degreeTerms.length > 0 ? <li className="text-sm text-ink-500">Nothing due in the next 21 days.</li> : null}
        </ul>
      </section>
      <section className="card p-4" aria-label="Admin and personal">
        <h2 className="mb-2 text-lg font-semibold">Admin and personal, next 21 days</h2>
        <ul className="space-y-2">
          {admin.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 flex-1">{item.title}</span>
              <span className={clsx("text-xs", item.overdue ? "text-red-600 dark:text-red-400" : "text-ink-500")}>due {item.dueDate}{item.overdue ? " (overdue)" : ""}</span>
              <button className="btn-secondary px-2 py-0.5 text-xs" onClick={() => setPlacing({ heading: `Schedule ${item.title}`, title: item.title, type: "admin", objective: { kind: "lifeTask", id: item.id }, taskIds: [item.id], minutes: 30 })}>Schedule</button>
            </li>
          ))}
          {admin.length === 0 ? <li className="text-sm text-ink-500">No admin or personal tasks due. Give a task the area admin or personal (task form) and it shows here.</li> : null}
        </ul>
      </section>
      {placing ? <PlaceBlockDialog request={placing} onClose={() => setPlacing(null)} /> : null}
    </div>
  );
}
