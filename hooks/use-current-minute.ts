"use client";

import { useEffect, useState } from "react";
import { currentMinute } from "@/lib/schedule";

/**
 * Re-renders as each minute turns so "now" markers (DayStrip, TimeGrid — plan/05.FocusOS-v2-Plan-Day-Timeline.md
 * §4.1/§4.2) and the Now card stay accurate without a full page refresh. Ticks on the minute boundary,
 * not every 60s from mount: a free-running interval left every surface up to a minute behind the
 * clock, so a block moved to start "now" (lib/early-start.ts, which reads the clock when it saves)
 * still showed as upcoming for most of a minute.
 */
export function useCurrentMinute(): number {
  const [minute, setMinute] = useState(() => currentMinute());
  useEffect(() => {
    let id: number;
    const scheduleNext = () => {
      const now = new Date();
      const untilNextMinute = 60_000 - (now.getSeconds() * 1000 + now.getMilliseconds());
      id = window.setTimeout(() => {
        setMinute(currentMinute());
        scheduleNext();
      }, untilNextMinute + 50);
    };
    setMinute(currentMinute());
    scheduleNext();
    return () => window.clearTimeout(id);
  }, []);
  return minute;
}
