"use client";

import { X } from "lucide-react";
import { orderBy } from "firebase/firestore";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useDayLayerSources } from "@/hooks/use-day-layer-sources";
import { triggerGoogleCalendarPush } from "@/hooks/use-day-autosave";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useUserSettings } from "@/hooks/use-user-settings";
import { scheduleDayKey } from "@/lib/dates";
import { openedDaySlots } from "@/lib/day-layers";
import { placeSlotOnDay } from "@/lib/firestore";
import { freeGaps } from "@/lib/proposals";
import { createSlot, currentMinute, minutesFromTime, minutesToTime } from "@/lib/schedule";
import { sittingBounds } from "@/lib/timeline";
import { workWindowsOf } from "@/lib/weekplan";
import type { DailySchedule, ScheduleSlot, ScheduleSlotType, SlotObjectiveRef, Track } from "@/types";

export interface PlaceBlockRequest {
  heading: string;
  title: string;
  type: ScheduleSlotType;
  objective?: SlotObjectiveRef;
  taskIds?: string[];
  track?: Track;
  meeting?: ScheduleSlot["meeting"];
  minutes: number;
  /** Minutes the person can pick between (a sitting is bounded by their sitting settings; a meeting is not). */
  range?: { min: number; max: number };
  /** Hold the time softly (a meeting whose time isn't confirmed). */
  tentative?: boolean;
  /** Runs once the block is saved, with the placed block and its date (e.g. to link a meeting document to it). */
  onPlaced?: (placed: { dateKey: string; slot: ScheduleSlot }) => void | Promise<void>;
}

/**
 * plan/23 §1.2 — "Schedule" from any entity (a feedback item, a code module, a workout, a task) opens
 * this with the objective already filled in: pick a date, a start and a length, and the block lands on
 * that day exactly as a block from the planner does, linked to what it is for. It proposes the first free
 * gap on the chosen day inside the person's working windows; the person can type any other time.
 */
export function PlaceBlockDialog({ request, onClose }: { request: PlaceBlockRequest; onClose: () => void }) {
  const { user } = useAuth();
  const { sources, loaded } = useDayLayerSources();
  const { settings } = useUserSettings();
  const { items: schedules } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [orderBy("updatedAt", "desc")], []));
  const today = scheduleDayKey();
  const [date, setDate] = useState(today);
  const [title, setTitle] = useState(request.title);
  const [minutes, setMinutes] = useState(request.minutes);
  const [start, setStart] = useState("");
  const [picked, setPicked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const saved = schedules.find((schedule) => (schedule.dateKey ?? schedule.id) === date)?.slots ?? [];
  const daySlots = useMemo(() => openedDaySlots(date, saved, sources), [date, saved, sources]);
  const bounds = sittingBounds(settings);
  const suggestion = useMemo(() => {
    if (!loaded) return null;
    const windows = request.type === "meeting" || request.type === "gym" ? [{ start: 6 * 60, end: 22 * 60 }] : workWindowsOf(settings);
    const gaps = freeGaps({ slots: daySlots, windows, floor: date === today ? Math.ceil(currentMinute() / 15) * 15 : 0, minMinutes: minutes, bounds: { minChunkMinutes: Math.min(minutes, bounds.minChunkMinutes), maxChunkMinutes: Math.max(minutes, bounds.maxChunkMinutes) } });
    return gaps[0]?.startTime ?? null;
  }, [loaded, request.type, daySlots, date, today, minutes, settings, bounds.minChunkMinutes, bounds.maxChunkMinutes]);

  useEffect(() => {
    if (!picked) setStart(suggestion ?? "");
  }, [suggestion, picked]);

  async function place() {
    if (!user) return;
    setError(null);
    if (!/^\d{2}:\d{2}$/.test(start)) return setError("Pick a start time.");
    const startMin = minutesFromTime(start);
    if (startMin + minutes > 24 * 60) return setError("A block can't cross midnight.");
    if (date === today && startMin < currentMinute()) return setError("That time has already passed today.");
    const slot = createSlot({
      title: title.trim() || request.title,
      type: request.type,
      startTime: start,
      endTime: minutesToTime(startMin + minutes),
      objectiveRef: request.objective,
      assignedTaskIds: request.taskIds ?? [],
      meeting: request.meeting,
      tentative: request.tentative,
      plannedMinutes: minutes,
      ...(request.track ? { track: request.track, trackSource: "user" as const } : {})
    });
    if (request.objective) slot.placedByUser = true;
    setSaving(true);
    try {
      await placeSlotOnDay(user.uid, date, slot, openedDaySlots(date, [], sources));
      await request.onPlaced?.({ dateKey: date, slot });
      triggerGoogleCalendarPush();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't place the block.");
    } finally {
      setSaving(false);
    }
  }

  const range = request.range ?? { min: bounds.minChunkMinutes, max: bounds.maxChunkMinutes };
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-10 sm:pt-16" onClick={onClose}>
      <div className="card w-full max-w-md p-5" onClick={(event) => event.stopPropagation()} role="dialog" aria-label={request.heading}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <h2 className="text-lg font-semibold">{request.heading}</h2>
          <button className="btn-secondary px-2 py-1.5" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <label className="mb-3 block text-sm">
          <span className="label mb-1 block">Title</span>
          <input className="input" value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <div className="mb-3 grid grid-cols-3 gap-3 text-sm">
          <label>
            <span className="label mb-1 block">Date</span>
            <input className="input" type="date" min={today} value={date} onChange={(event) => { setDate(event.target.value); setPicked(false); }} />
          </label>
          <label>
            <span className="label mb-1 block">Start</span>
            <input className="input" type="time" value={start} onChange={(event) => { setStart(event.target.value); setPicked(true); }} />
          </label>
          <label>
            <span className="label mb-1 block">Minutes</span>
            <input className="input" type="number" min={range.min} max={range.max} step={5} value={minutes} onChange={(event) => { setMinutes(Math.max(range.min, Math.min(range.max, Number(event.target.value) || range.min))); setPicked(false); }} />
          </label>
        </div>
        <p className="mb-3 text-xs text-ink-500">
          {suggestion ? `First free time on ${date === today ? "today" : date}: ${suggestion}.` : loaded ? `No free gap of ${minutes} minutes on ${date}; type a time or pick another day.` : "Loading the day…"}
        </p>
        {error ? <p className="mb-3 text-sm text-red-600 dark:text-red-400">{error}</p> : null}
        <button className="btn-primary w-full" onClick={place} disabled={saving || !loaded}>{saving ? "Placing…" : "Place the block"}</button>
      </div>
    </div>
  );
}
