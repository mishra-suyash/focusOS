"use client";

import { useEffect } from "react";
import { useAuth } from "@/components/auth-provider";
import { useFocusSession, type EarlyFinish } from "@/components/focus-session-provider";
import { useEarlyStart } from "@/hooks/use-early-start";
import { scheduleDayKey } from "@/lib/dates";
import type { EarlyStartOffer, EarlyStartVariant } from "@/lib/early-start";
import { formatMinutes, minutesFromTime } from "@/lib/schedule";

/** A sitting cut by less than this isn't "finished early", it's finished. */
const MIN_MINUTES_EARLY = 5;

/**
 * The start-now buttons, shared by the popup and the Now card so both offer the same two shapes:
 * extend (start now, keep its end, so the block grows) when that stays within the sitting cap, and
 * same length (start now, keep its length).
 */
export function EarlyStartChoices({
  offer,
  busy,
  onStart,
  maxChunkMinutes
}: {
  offer: EarlyStartOffer;
  busy: boolean;
  onStart: (variant: EarlyStartVariant) => void;
  maxChunkMinutes: number;
}) {
  const { extend, sameLength, startTime, next } = offer;
  const overCap = minutesFromTime(next.endTime) - minutesFromTime(startTime);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-2">
        {extend ? (
          <button className="btn-primary py-1.5 text-xs" disabled={busy} onClick={() => onStart("extend")}>
            Start now · {startTime}–{extend.endTime} ({formatMinutes(extend.minutes)})
          </button>
        ) : null}
        <button className={extend ? "btn-secondary py-1.5 text-xs" : "btn-primary py-1.5 text-xs"} disabled={busy} onClick={() => onStart("sameLength")}>
          {extend ? `Keep ${formatMinutes(sameLength.minutes)} · ${startTime}–${sameLength.endTime}` : `Start now · ${startTime}–${sameLength.endTime} (${formatMinutes(sameLength.minutes)})`}
        </button>
      </div>
      {!extend ? (
        <p className="text-xs text-ink-500">
          Stretching it to {next.endTime} would make it {formatMinutes(overCap)}
          , over your {formatMinutes(maxChunkMinutes)} sitting limit, so it keeps its length.
        </p>
      ) : null}
    </div>
  );
}

/** What starting early does to the block running now, in words. */
export function earlyStartLead(offer: EarlyStartOffer): string {
  const { current, next } = offer;
  if (!current) return `“${next.title}” is planned for ${next.startTime}. Start it now?`;
  const ending = current.markDone ? `End “${current.slot.title}” now as done` : `End “${current.slot.title}” now`;
  return `${ending} and start “${next.title}” (planned ${next.startTime}) now?`;
}

/**
 * Mounted once, under every provider (app/layout.tsx), so it appears wherever the sitting ended:
 * the dashboard, the reader, any page. Waits for the end-of-session survey, which blocks clicks
 * beneath it. The prompt itself subscribes to the day only while it is up.
 */
export function EarlyStartPromptGate() {
  const { user } = useAuth();
  const { earlyFinish, surveyPending } = useFocusSession();
  if (!user || !earlyFinish || surveyPending) return null;
  return <EarlyStartPrompt finish={earlyFinish} />;
}

function EarlyStartPrompt({ finish }: { finish: EarlyFinish }) {
  const { clearEarlyFinish } = useFocusSession();
  const { offer, loaded, busy, start, maxChunkMinutes, savedSlots, todaysSessions } = useEarlyStart();
  // Only for the block that sitting was on, still running, and cut by enough to call it early. A
  // sitting that ran to its block's end leaves the planned break alone; the Now card still offers it.
  const relevant =
    offer && finish.dateKey === scheduleDayKey() && offer.current?.slot.id === finish.slotId && offer.current.minutesCut >= MIN_MINUTES_EARLY ? offer : null;

  // Decide only once this tab has caught up with the sitting that raised it: the tab that logged it
  // is often another one, and until its session reaches this tab's snapshot a worked block looks
  // untouched (no offer). Clearing then would take the prompt away in every tab. A block that is gone
  // or already finished needs no session to decide on.
  const block = savedSlots.find((slot) => slot.id === finish.slotId);
  const caughtUp =
    !block || block.status !== "upcoming" || todaysSessions.some((session) => session.mode === "work" && session.slotId === finish.slotId);
  useEffect(() => {
    if (loaded && caughtUp && !relevant) clearEarlyFinish();
  }, [loaded, caughtUp, relevant, clearEarlyFinish]);

  if (!relevant) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="early-start-title">
      <div className="card w-full max-w-md p-5">
        <h2 id="early-start-title" className="text-lg font-semibold">
          Finished {formatMinutes(relevant.current!.minutesCut)} early
        </h2>
        <p className="mt-2 text-sm text-ink-600 dark:text-ink-300">{earlyStartLead(relevant)}</p>
        <div className="mt-4">
          <EarlyStartChoices
            offer={relevant}
            busy={busy}
            maxChunkMinutes={maxChunkMinutes}
            onStart={(variant) => {
              void start(variant).then((started) => {
                if (started) clearEarlyFinish();
              });
            }}
          />
        </div>
        <div className="mt-4 flex justify-end">
          <button className="btn-secondary py-1.5 text-xs" disabled={busy} onClick={clearEarlyFinish}>
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}
