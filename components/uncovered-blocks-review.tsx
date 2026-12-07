"use client";

import { orderBy } from "firebase/firestore";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useDay } from "@/hooks/use-day";
import { useUserCollection } from "@/hooks/use-user-collection";
import { scheduleDayKey, sessionSlotDayKey } from "@/lib/dates";
import { isScoredSitting } from "@/lib/gamify";
import { saveDailySchedule, subscribeDoc } from "@/lib/firestore";
import { MISS_REASONS, type MissReasonId } from "@/lib/miss-reasons";
import { currentMinute, isLockedSlot, minutesFromTime, sortedSlots } from "@/lib/schedule";
import { MINUTES_PER_DAY } from "@/lib/timeline";
import { pastBlockOutcome, sittingPlannedMinutes, slotCoverageMinutes } from "@/lib/tracking";
import type { DailySchedule, PomodoroSession, ScheduleSlot } from "@/types";

/**
 * plan/14 §6.5 — the honest half of block auto-completion. `slotAutoStatus` (lib/tracking.ts,
 * run from `FocusSessionProvider` and `WorkdaySessionProvider.end()`) already flips a block to
 * `completed` when logged sessions or class attendance cover it. What it deliberately never does
 * is mark a block completed just because its end time passed (plan/13 A9 — that read a day where
 * nothing happened as "100% complete"). So a block whose time passed without enough coverage stays
 * `past` forever unless something asks. This is that ask: one row per uncovered past block,
 * Done/Skipped, one tap each.
 *
 * Locked slots (`isLockedSlot`) are excluded — class blocks are asked about through the class-log
 * flow instead (S3), and routine/external blocks aren't something the user "did or skipped."
 *
 * Shared by both wrap-up surfaces (`/reviews/daily` and `DayWrapupSheet`) so a user routed to
 * either one still gets asked, rather than only whichever page happened to build this first.
 * Renders nothing for a date with no schedule, or once nothing is left uncovered.
 */
export function UncoveredBlocksReview({
  date,
  embedded
}: {
  date: string;
  /** True inside `DayWrapupSheet`, which already provides its own card chrome around a fixed-width
   *  modal — the standalone `card mt-6 max-w-3xl` wrapper used on `/reviews/daily` would nest a
   *  wider card inside a narrower one there, so `embedded` renders just the heading and rows. */
  embedded?: boolean;
}) {
  const { user } = useAuth();
  const [schedule, setSchedule] = useState<DailySchedule | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const { day } = useDay(date);
  const { items: sessions } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [orderBy("completedAt", "desc")], []));

  useEffect(() => {
    if (!user) {
      setSchedule(null);
      return;
    }
    return subscribeDoc<DailySchedule>(user.uid, "dailySchedules", date, setSchedule);
  }, [user, date]);

  if (!schedule) return null;
  // plan/15 §5.5 — a day marked off has no blocks that meaningfully "timed out": nobody intended
  // to work it, so there's nothing to ask about.
  if (day?.dayOff) return null;

  // A date the clock has passed is over, however early it is now: a wrap-up at 00:38 still reviews all of it.
  const minute = date < scheduleDayKey() ? MINUTES_PER_DAY : currentMinute();
  // plan/21 F8 — Butler's blocks get their own question (done / partly / not done) instead, so the
  // answer is the person's own, not inferred from focus minutes; it also settles the block's status.
  const butlerAsks = sortedSlots(schedule.slots).filter(
    (slot) => slot.source === "butler" && !slot.selfReport && !slot.rescheduledTo && !isLockedSlot(slot) && minutesFromTime(slot.endTime) <= minute
  );
  const uncovered = sortedSlots(schedule.slots).filter(
    (slot) => slot.source !== "butler" && slot.status !== "completed" && slot.status !== "skipped" && !isLockedSlot(slot) && slot.type !== "class" && minutesFromTime(slot.endTime) <= minute
  );

  if (uncovered.length === 0 && butlerAsks.length === 0) return null;
  // Coverage is read against this date's own sessions: recurring slots reuse ids across dates.
  const daySessions = sessions.filter((session) => sessionSlotDayKey(session) === date);
  const outcomeLabel = (slot: ScheduleSlot) => {
    if (!isScoredSitting(slot)) return null;
    const outcome = pastBlockOutcome(slot, daySessions);
    if (outcome === "missed") return { text: "Missed · no focus logged", tone: "text-rose-600 dark:text-rose-400" };
    if (outcome === "partial") return { text: `Partial · ${slotCoverageMinutes(slot, daySessions)} of ${sittingPlannedMinutes(slot)} min`, tone: "text-amber-700 dark:text-amber-400" };
    return null;
  };

  async function report(slotId: string, outcome: NonNullable<ScheduleSlot["selfReport"]>["outcome"]) {
    if (!user || !schedule) return;
    setSaving(slotId);
    try {
      const at = new Date().toISOString();
      // Done closes it and Not done skips it, as the timed-out row's buttons would; Partly leaves the
      // status to its focus time (a partial sitting).
      const status = (slot: ScheduleSlot): ScheduleSlot["status"] => (outcome === "done" ? "completed" : outcome === "not_done" ? "skipped" : slot.status);
      const slots = schedule.slots.map((slot) => (slot.id === slotId ? { ...slot, selfReport: { outcome, at }, status: status(slot) } : slot));
      await saveDailySchedule(user.uid, { dateKey: schedule.dateKey, templateId: schedule.templateId, slots });
    } finally {
      setSaving(null);
    }
  }

  async function setStatus(slotId: string, status: ScheduleSlot["status"]) {
    if (!user || !schedule) return;
    setSaving(slotId);
    try {
      const slots = schedule.slots.map((slot) => (slot.id === slotId ? { ...slot, status } : slot));
      await saveDailySchedule(user.uid, { dateKey: schedule.dateKey, templateId: schedule.templateId, slots });
    } finally {
      setSaving(null);
    }
  }

  /** plan/23 §10 (A1) — why it didn't happen, kept on the block as soon as it is picked (a skip afterwards keeps it). */
  async function setMissReason(slotId: string, reason: MissReasonId | "") {
    if (!user || !schedule) return;
    setSaving(slotId);
    try {
      const slots = schedule.slots.map((slot) => {
        if (slot.id !== slotId) return slot;
        const { missReason: _previous, ...rest } = slot;
        return reason ? { ...rest, missReason: { reason, at: new Date().toISOString() } } : rest;
      });
      await saveDailySchedule(user.uid, { dateKey: schedule.dateKey, templateId: schedule.templateId, slots });
    } finally {
      setSaving(null);
    }
  }

  const butlerBody =
    butlerAsks.length > 0 ? (
      <div className="mb-4">
        <p className="label mb-1">Butler&apos;s suggestions</p>
        <p className="mb-3 text-xs text-ink-500 dark:text-ink-400">Did their work get done? Your answer is what Butler reads, not the focus minutes.</p>
        <div className="space-y-2">
          {butlerAsks.map((slot) => (
            <div key={slot.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-violet-500/5 px-3 py-2 text-sm">
              <span>
                {slot.title} <span className="text-xs text-ink-500 dark:text-ink-400">{slot.startTime}–{slot.endTime}</span>
              </span>
              <div className="flex gap-2">
                {(
                  [
                    ["done", "Done"],
                    ["partly", "Partly"],
                    ["not_done", "Not done"]
                  ] as const
                ).map(([outcome, label]) => (
                  <button key={outcome} className="btn-secondary py-1 text-xs" disabled={saving === slot.id} onClick={() => report(slot.id, outcome)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    ) : null;

  const body = uncovered.length === 0 ? butlerBody : (
    <>
      {butlerBody}
      <p className="label mb-1">Blocks that timed out</p>
      <p className="mb-3 text-xs text-ink-500 dark:text-ink-400">
        Their time passed without enough logged work to mark them done automatically. Done or skipped? Missed ones had no focus time at all.
      </p>
      <div className="space-y-2">
        {uncovered.map((slot) => (
          <div key={slot.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-ink-50 px-3 py-2 text-sm dark:bg-ink-800">
            <span>
              {slot.title} <span className="text-xs text-ink-500 dark:text-ink-400">{slot.startTime}–{slot.endTime}</span>
              {(() => {
                const label = outcomeLabel(slot);
                return label ? <span className={`ml-2 text-xs ${label.tone}`}>{label.text}</span> : null;
              })()}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <select className="input w-auto py-1 text-xs" aria-label={`Why wasn't ${slot.title} done?`} value={slot.missReason?.reason ?? ""} disabled={saving === slot.id} onChange={(event) => void setMissReason(slot.id, event.target.value as MissReasonId | "")}>
                <option value="">Why?</option>
                {MISS_REASONS.map((reason) => <option key={reason.id} value={reason.id}>{reason.label}</option>)}
              </select>
              <button
                className="btn-secondary py-1 text-xs"
                disabled={saving === slot.id}
                onClick={() => setStatus(slot.id, "completed")}
              >
                Done
              </button>
              <button
                className="btn-secondary py-1 text-xs"
                disabled={saving === slot.id}
                onClick={() => setStatus(slot.id, "skipped")}
              >
                Skipped
              </button>
            </div>
          </div>
        ))}
      </div>
    </>
  );

  return embedded ? <div className="mb-4">{body}</div> : <section className="card mt-6 max-w-3xl p-5">{body}</section>;
}
