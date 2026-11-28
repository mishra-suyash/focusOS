"use client";

import { where } from "firebase/firestore";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useToast } from "@/components/toast-host";
import { triggerGoogleCalendarPush } from "@/hooks/use-day-autosave";
import { useUserCollection } from "@/hooks/use-user-collection";
import { scheduleDayKey } from "@/lib/dates";
import { acceptBlockProposal, declineBlockProposal } from "@/lib/firestore";
import { pendingProposals } from "@/lib/proposals";
import { currentMinute } from "@/lib/schedule";
import type { BlockProposal, ScheduleSlot } from "@/types";

/**
 * plan/21 F1 — the suggestions waiting on a date (from Butler, or proposed from chat), each with its
 * reason and Accept / Dismiss. They aren't on the plan: nothing counts them until accepted, and one the
 * person never answers simply lapses at its start time. Renders nothing when there are none.
 *
 * `fixedSlots` is the date's classes, commitments and routine, for a date with no saved plan yet:
 * accepting there saves the day as /plan/day shows it. Without it (Today, before Start day) Accept
 * sends the person to /plan/day, so accepting a suggestion never quietly creates a day without its
 * classes and routine.
 */
export function BlockProposalsCard({ dateKey, daySaved, fixedSlots }: { dateKey: string; daySaved: boolean; fixedSlots?: ScheduleSlot[] }) {
  const { user } = useAuth();
  const toast = useToast();
  const { items } = useUserCollection<BlockProposal>("blockProposals", useMemo(() => [where("dateKey", "==", dateKey)], [dateKey]));
  const [busy, setBusy] = useState<string | null>(null);
  // Re-read the clock each minute, so a suggestion whose start passes drops out on its own.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const pending = pendingProposals(items, dateKey, { scheduleDay: scheduleDayKey(), minute: currentMinute() });
  if (!user || pending.length === 0) return null;

  async function accept(proposal: BlockProposal) {
    if (!user) return;
    setBusy(proposal.id);
    try {
      const refusal = await acceptBlockProposal(user.uid, proposal, fixedSlots ?? []);
      if (refusal) toast({ message: `Couldn't accept “${proposal.slot.title}”: ${refusal}` });
      else triggerGoogleCalendarPush();
    } finally {
      setBusy(null);
    }
  }

  async function dismiss(proposal: BlockProposal) {
    if (!user) return;
    setBusy(proposal.id);
    try {
      await declineBlockProposal(user.uid, proposal.id);
    } finally {
      setBusy(null);
    }
  }

  const canAcceptHere = daySaved || fixedSlots !== undefined;
  return (
    <section className="card border-dashed p-4 text-sm" aria-label="Suggested blocks">
      <p className="label mb-1">Suggested for this day</p>
      <p className="mb-3 text-xs text-ink-500 dark:text-ink-400">Not on your plan and not counted anywhere unless you accept. One you leave lapses at its start time.</p>
      <ul className="space-y-2">
        {pending.map((proposal) => (
          <li key={proposal.id} className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-dashed border-violet-400/60 bg-violet-500/5 px-3 py-2">
            <div className="min-w-0">
              <p className="font-medium">
                {proposal.slot.title}{" "}
                <span className="text-xs font-normal text-ink-500 dark:text-ink-400">
                  {proposal.slot.startTime}–{proposal.slot.endTime}
                </span>
                {proposal.source === "butler" ? (
                  <span className="ml-2 rounded bg-violet-100 px-1.5 py-0.5 text-[11px] font-medium text-violet-700 dark:bg-violet-950 dark:text-violet-300">Butler</span>
                ) : null}
              </p>
              <p className="mt-0.5 text-xs text-ink-600 dark:text-ink-300">{proposal.reason}</p>
            </div>
            <div className="flex shrink-0 gap-2">
              {canAcceptHere ? (
                <button className="btn-primary py-1 text-xs" disabled={busy === proposal.id} onClick={() => accept(proposal)}>
                  Accept
                </button>
              ) : (
                <Link className="btn-primary py-1 text-xs" href={`/plan/day?date=${dateKey}`} title="Your day isn't planned yet: accept it from the day plan, so its classes and routine are kept">
                  Accept in Day
                </Link>
              )}
              <button className="btn-secondary py-1 text-xs" disabled={busy === proposal.id} onClick={() => dismiss(proposal)}>
                Dismiss
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
