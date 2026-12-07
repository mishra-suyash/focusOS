"use client";

import { clsx } from "clsx";
import Link from "next/link";
import { useGuideCore } from "@/hooks/use-guide-data";

/** plan/23 §10 — the Today header chip "NGS: 12 days · 3 open". Only while Guide meetings is on. */
export function GuideChip() {
  const { enabled, summary, guideName } = useGuideCore();
  if (!enabled) return null;
  const tone = summary.daysSince === null ? "" : summary.daysSince > 10 ? "text-red-600 dark:text-red-400" : summary.daysSince > 7 ? "text-amber-600 dark:text-amber-400" : "";
  return (
    <Link href="/guide" className="inline-flex w-fit items-center gap-1.5 rounded-full border border-ink-200 px-3 py-1 text-xs dark:border-ink-700" aria-label={`${guideName}: ${summary.daysSince ?? "no"} days since the last meeting, ${summary.feedbackOpen} open`}>
      <span className="font-medium">{guideName}:</span>
      <span className={clsx(tone)}>{summary.daysSince === null ? "no meeting yet" : `${summary.daysSince} day${summary.daysSince === 1 ? "" : "s"}`}</span>
      <span aria-hidden>·</span>
      <span>{summary.feedbackOpen} open</span>
    </Link>
  );
}
