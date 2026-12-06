"use client";

import { useUserSettings } from "@/hooks/use-user-settings";
import { DAYS_PER_FORGIVEN_SLIP, STREAK_THRESHOLDS, streakThresholdOf } from "@/lib/streak";

/** What a day's Workload has to reach to count toward the on-track streak (lib/streak.ts). */
export function StreakSettings() {
  const { settings, update } = useUserSettings();
  const threshold = streakThresholdOf(settings);
  return (
    <section className="card p-5">
      <h2 className="mb-1 text-lg font-semibold">On-track streak</h2>
      <p className="mb-3 text-xs text-ink-500">
        A day counts toward the streak when its Workload reaches this. Days off, and non-working days with nothing planned, are skipped:
        they neither add to the streak nor break it.
      </p>
      <div className="flex gap-2" role="radiogroup" aria-label="Streak threshold">
        {STREAK_THRESHOLDS.map((value) => (
          <button
            key={value}
            role="radio"
            aria-checked={threshold === value}
            className={threshold === value ? "btn-primary py-1.5 text-xs" : "btn-secondary py-1.5 text-xs"}
            onClick={() => update({ streakThreshold: value })}
          >
            {value.toFixed(1)}
          </button>
        ))}
      </div>
      <p className="mt-3 text-xs text-ink-500">
        A long streak survives an off day: every {DAYS_PER_FORGIVEN_SLIP} counted days earns one forgiven slip, spent on a day that falls short. It adds nothing to the count, two in a row are not forgiven, and you&apos;ll see it on the dashboard when it happens.
      </p>
    </section>
  );
}
