"use client";

import { clsx } from "clsx";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { CoachBody } from "@/components/coach/body-view";
import { CoachCode } from "@/components/coach/code-view";
import { CoachDegree } from "@/components/coach/degree-view";
import { CoachEnergy } from "@/components/coach/energy-view";
import { CoachHeader } from "@/components/coach/coach-header";
import { CoachWeek } from "@/components/coach/week-view";
import { ModuleGate } from "@/components/module-gate";
import { SectionHeader } from "@/components/section-header";

const TABS = [
  { id: "week", label: "Week" },
  { id: "code", label: "Code" },
  { id: "body", label: "Body" },
  { id: "energy", label: "Energy" },
  { id: "admin", label: "Degree & admin" }
] as const;

function CoachTabs() {
  const params = useSearchParams();
  const tab = TABS.find((item) => item.id === params.get("tab"))?.id ?? "week";
  return (
    <>
      <CoachHeader />
      <nav className="mb-5 flex flex-wrap gap-1 border-b border-ink-200 dark:border-ink-800" aria-label="Coach sections">
        {TABS.map((item) => (
          <Link key={item.id} href={item.id === "week" ? "/coach" : `/coach?tab=${item.id}`} className={clsx("-mb-px border-b-2 px-3 py-2 text-sm font-medium", tab === item.id ? "border-moss-600 text-moss-700 dark:text-moss-300" : "border-transparent text-ink-500 hover:text-ink-800 dark:hover:text-ink-200")} aria-current={tab === item.id ? "page" : undefined}>
            {item.label}
          </Link>
        ))}
      </nav>
      {tab === "week" ? <CoachWeek /> : null}
      {tab === "code" ? <CoachCode /> : null}
      {tab === "body" ? <CoachBody /> : null}
      {tab === "energy" ? <CoachEnergy /> : null}
      {tab === "admin" ? <CoachDegree /> : null}
    </>
  );
}

/** plan/23 — the Coach tab: Week · Code · Body · Energy · Degree & admin. Each sub-tab appears with its phase. */
export default function CoachPage() {
  return (
    <ModuleGate moduleId="coach">
      <SectionHeader title="Coach" eyebrow="Targets against what you actually did" />
      <Suspense fallback={null}>
        <CoachTabs />
      </Suspense>
    </ModuleGate>
  );
}
