"use client";

import { useState } from "react";
import { InfoHint } from "@/components/info-hint";
import { loadIndexBandLabels, loadIndexBandStyles } from "@/lib/loadindex";
import { describeStreakSlips, type StreakResult } from "@/lib/streak";
import { paceBandLabels, type WorkloadPace } from "@/lib/workload-pace";
import type { LoadIndexSnapshot } from "@/types";

export function LoadIndexWidget({
  snapshot,
  pace,
  debtHours,
  streak,
  streakThreshold,
  dayOff,
  catchUpClearedOn,
  onClearCatchUp
}: {
  snapshot: LoadIndexSnapshot;
  /** Today's pace (lib/workload-pace.ts). In "pace" mode the card reads against the sittings that
   *  have already ended instead of the whole day; omitted or "final" = the full-day reading. */
  pace?: WorkloadPace;
  /** 14-day rolling shortfall in hours (lib/loadindex.ts's computeDebtHours) — omitted callers just don't show the row. */
  debtHours?: number;
  /** The on-track streak (lib/streak.ts): days that reached the threshold, skipping days off, with a few slips forgiven. */
  streak?: StreakResult;
  /** The Workload value a day needs to count (Settings → Streak), for the label. */
  streakThreshold?: number;
  /** plan/15 §5.5 — today is marked off. `snapshot.requiredMinutes` is already 0 (buildLoadIndexSnapshot),
   *  but this card's usual "Xm done of Ym required" line floors the denominator to 30 for a normal
   *  light day, which would misleadingly print "0m done of 30m required" for a day nobody intended
   *  to work. Swapped for a plain note instead of trying to make the floored math read sensibly. */
  dayOff?: boolean;
  /** When catch-up hours were last cleared (yyyy-MM-dd), shown under a zero so it reads as a choice. */
  catchUpClearedOn?: string;
  /** Clears catch-up hours from today on. Omitted = no Clear control. */
  onClearCatchUp?: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const pacing = !dayOff && pace?.mode === "pace";
  const required = Math.max(snapshot.requiredMinutes, 30);
  const chip = dayOff
    ? { label: "Day off", style: loadIndexBandStyles.on_track }
    : pacing
      ? pace!.band
        ? { label: paceBandLabels[pace!.band], style: loadIndexBandStyles[pace!.band] }
        : { label: "Not started yet", style: "bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300" }
      : { label: loadIndexBandLabels[snapshot.band], style: loadIndexBandStyles[snapshot.band] };
  return (
    <section className="card p-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="flex items-center gap-1 text-base font-semibold">
          Workload
          <InfoHint term="workload" />
        </h2>
        <span className={`rounded px-2 py-0.5 text-xs font-semibold ${chip.style}`}>{chip.label}</span>
      </div>
      {dayOff ? (
        <p className="text-sm text-ink-500">No workload expected today.</p>
      ) : pacing ? (
        <>
          <p className="flex items-baseline gap-2">
            <span className="text-3xl font-semibold leading-none tabular-nums">{pace!.value == null ? "—" : pace!.value.toFixed(2)}</span>
            <span className="text-xs text-ink-500">pace so far</span>
          </p>
          <p className="mt-2 text-xs text-ink-500">
            {pace!.plannedSoFarMinutes > 0
              ? `${snapshot.actualMinutes}m done · ${pace!.plannedSoFarMinutes}m ${pace!.plannedMinutes > 0 ? "planned in sittings that have ended" : "due by now across your working hours"}`
              : `${snapshot.actualMinutes}m done · no sitting has ended yet`}
          </p>
          <DayBar actual={snapshot.actualMinutes} expected={pace!.plannedSoFarMinutes} required={required} />
          <p className="mt-1 text-xs text-ink-500">
            {pace!.plannedMinutes > 0
              ? `Whole day: ${snapshot.actualMinutes} of ${required}m. Doing the rest of the plan ends at ${pace!.forecastValue.toFixed(2)} (${loadIndexBandLabels[pace!.forecastBand]}).`
              : `Whole day: ${snapshot.actualMinutes} of ${required}m, all of it targets (revision, prep, course and goal hours) with no block planned for them yet.`}
          </p>
          {pace!.plannedMinutes > 0 && pace!.unplannedMinutes > 0 ? (
            <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
              {pace!.unplannedMinutes}m of today&apos;s targets (revision, prep, course and goal hours) aren&apos;t in any block yet.
            </p>
          ) : null}
        </>
      ) : (
        <>
          <p className="text-3xl font-semibold leading-none">{snapshot.value.toFixed(2)}</p>
          <p className="mt-2 text-xs text-ink-500">
            {snapshot.actualMinutes}m done of {required}m required today
          </p>
        </>
      )}
      {debtHours !== undefined || streak !== undefined ? (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-ink-100 pt-2 text-xs text-ink-500 dark:border-ink-800">
          {streak !== undefined ? (
            <span className="inline-flex flex-wrap items-center gap-1">
              {streak.days}-day on-track streak{streakThreshold ? ` (≥ ${streakThreshold.toFixed(1)})` : ""}
              <InfoHint term="onTrackStreak" />
              {streak.forgiven > 0 ? (
                <span className="rounded bg-amberline/15 px-1.5 py-0.5 font-medium text-amber-700 dark:text-amber-300" title="A long streak survives an isolated bad day. It adds nothing to the count, and two in a row end the streak.">
                  {describeStreakSlips(streak)}
                </span>
              ) : streak.slipsBanked > 0 ? (
                <span className="text-ink-400">· 1 slip in reserve</span>
              ) : null}
            </span>
          ) : null}
          {debtHours !== undefined ? (
            <span className="inline-flex flex-wrap items-center gap-1">
              {debtHours}h catch-up (14-day)
              <InfoHint term="catchUpHours" />
              {catchUpClearedOn && debtHours === 0 ? <span className="text-ink-400">· cleared {catchUpClearedOn}</span> : null}
              {onClearCatchUp && debtHours > 0 ? (
                confirming ? (
                  <>
                    <button
                      type="button"
                      className="ml-1 font-medium text-red-600 underline dark:text-red-400"
                      onClick={() => {
                        setConfirming(false);
                        onClearCatchUp();
                      }}
                    >
                      Clear {debtHours}h
                    </button>
                    <button type="button" className="underline" onClick={() => setConfirming(false)}>
                      Keep
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="ml-1 underline decoration-dotted"
                    title="Start catch-up hours fresh: shortfall from today and earlier stops counting. Your day records are kept, and you can undo it."
                    onClick={() => setConfirming(true)}
                  >
                    Clear
                  </button>
                )
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** Done against the whole day, with a tick where the plan says you'd be by now. */
function DayBar({ actual, expected, required }: { actual: number; expected: number; required: number }) {
  const pct = (minutes: number) => Math.min(100, (minutes / required) * 100);
  return (
    <div className="relative mt-2 h-2 rounded-full bg-ink-100 dark:bg-ink-800" aria-hidden="true">
      <div className="h-full rounded-full bg-moss-600 transition-all" style={{ width: `${pct(actual)}%` }} />
      {expected > 0 ? <div className="absolute -top-0.5 h-3 w-0.5 rounded bg-ink-600 dark:bg-ink-300" style={{ left: `calc(${pct(expected)}% - 1px)` }} title={`Planned by now: ${expected}m`} /> : null}
    </div>
  );
}
