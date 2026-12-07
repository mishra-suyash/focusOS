"use client";

import { useMemo } from "react";
import { useBodyData } from "@/hooks/use-body-data";
import { useCoachData } from "@/hooks/use-coach-data";
import { sleepHoursOf, wakeWithinAnchor } from "@/lib/body";
import { addDaysToKey } from "@/lib/dates";
import { computeMetrics, formatClock } from "@/lib/metrics";
import { minutesFromTime } from "@/lib/schedule";

/** plan/23 §7.1 — the last 14 days: wake time against the anchor (± 30 min), sleep hours, energy morning/evening, first start overlaid. */
export function CoachEnergy() {
  const body = useBodyData();
  const { inputs, coach } = useCoachData();
  const days = useMemo(() => Array.from({ length: 14 }, (_, i) => addDaysToKey(body.today, i - 13)), [body.today]);
  const rows = days.map((date) => {
    const day = body.days.find((item) => (item.date ?? item.id) === date);
    const first = computeMetrics(inputs, date, date, ["firstStart"]).firstStart?.value ?? null;
    return { date, wake: day?.checkin?.wakeTime, sleep: sleepHoursOf(day?.checkin), am: day?.checkin?.energyAM, pm: day?.review?.energyRating, first, within: wakeWithinAnchor(day?.checkin?.wakeTime, coach.wakeAnchor) };
  });
  const anchor = minutesFromTime(coach.wakeAnchor);
  const lo = anchor - 120;
  const hi = anchor + 180;
  const w = 560;
  const h = 150;
  const x = (i: number) => 24 + (i / 13) * (w - 48);
  const y = (minute: number) => 10 + (1 - (Math.min(hi, Math.max(lo, minute)) - lo) / (hi - lo)) * (h - 20);
  const logged = rows.filter((r) => r.wake).length;

  return (
    <div className="space-y-6">
      <section className="card p-4" aria-label="Wake time">
        <h2 className="mb-1 text-lg font-semibold">Wake time against {coach.wakeAnchor}</h2>
        <p className="mb-2 text-xs text-ink-500">{logged} of 14 days logged · {rows.filter((r) => r.within).length} within 30 minutes of the anchor. Dots: wake time. Hollow squares: when focus first started that day.</p>
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label="Wake time and first start over 14 days">
          <rect x={24} width={w - 48} y={y(anchor + 30)} height={y(anchor - 30) - y(anchor + 30)} className="fill-moss-500/15" />
          <line x1={24} x2={w - 24} y1={y(anchor)} y2={y(anchor)} stroke="currentColor" strokeDasharray="3 3" className="text-ink-400" />
          {rows.map((r, i) => (
            <g key={r.date}>
              {r.first !== null ? <rect x={x(i) - 3} y={y(r.first) - 3} width={6} height={6} fill="none" stroke="currentColor" className="text-amberline" /> : null}
              {r.wake ? <circle cx={x(i)} cy={y(minutesFromTime(r.wake))} r={3.5} className={r.within ? "fill-moss-600" : "fill-red-500"} /> : null}
            </g>
          ))}
          <text x={2} y={y(lo) } className="fill-current text-[10px] text-ink-500">{formatClock(lo)}</text>
          <text x={2} y={y(hi) + 8} className="fill-current text-[10px] text-ink-500">{formatClock(hi)}</text>
        </svg>
      </section>
      <section className="card overflow-x-auto p-4" aria-label="Sleep and energy">
        <h2 className="mb-2 text-lg font-semibold">Sleep and energy</h2>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-ink-500"><th className="py-1 pr-3">Day</th><th className="pr-3">Wake</th><th className="pr-3">Sleep</th><th className="pr-3">Energy AM</th><th className="pr-3">Energy PM</th><th>First start</th></tr>
          </thead>
          <tbody>
            {rows.slice().reverse().map((r) => (
              <tr key={r.date} className="border-t border-ink-100 dark:border-ink-800">
                <td className="py-1 pr-3">{r.date.slice(5)}</td>
                <td className="pr-3">{r.wake ?? "—"}</td>
                <td className="pr-3">{r.sleep === null ? "—" : `${Math.round(r.sleep * 10) / 10} h`}</td>
                <td className="pr-3">{r.am ?? "—"}</td>
                <td className="pr-3">{r.pm ?? "—"}</td>
                <td>{r.first === null ? "—" : formatClock(r.first)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
