"use client";

import { Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useGuideCore } from "@/hooks/use-guide-data";
import { scheduleDayKey } from "@/lib/dates";
import { createFeedbackItem, createTask, subscribeDoc, updateMeeting } from "@/lib/firestore";
import { actionItemsFromTexts, FEEDBACK_KIND_LABELS, FEEDBACK_KINDS } from "@/lib/guide";
import { currentMinute, minutesFromTime } from "@/lib/schedule";
import type { DailySchedule, FeedbackKind } from "@/types";

const dismissKey = (id: string, day: string) => `guide-capture-dismissed:${id}:${day}`;

/**
 * plan/23 §4.2 — "How did the meeting with NGS go?", shown on Today once a guide meeting block has ended
 * and again in the evening wrap-up if it was skipped. Notes, one row per point of feedback (text + kind),
 * action items that become tasks, then Held / Cancelled. Only exists while the Guide meetings module is on.
 */
export function MeetingCaptureCard({ inWrapup = false }: { inWrapup?: boolean }) {
  const { user } = useAuth();
  const { enabled, meetings, guideName } = useGuideCore();
  const day = scheduleDayKey();
  const minute = currentMinute();
  const [notes, setNotes] = useState("");
  const [points, setPoints] = useState<{ text: string; kind: FeedbackKind }[]>([{ text: "", kind: "direction" }]);
  const [actions, setActions] = useState<string[]>([""]);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  // A scheduled guide meeting on or before today is the only candidate; its block's end time (one day document) says whether it is over.
  const candidate = useMemo(() => meetings.find((meeting) => meeting.with === "guide" && meeting.status === "scheduled" && meeting.date && meeting.slotId && meeting.date <= day), [meetings, day]);
  const [candidateDay, setCandidateDay] = useState<DailySchedule | null>(null);
  const candidateDate = candidate?.date ?? null;
  useEffect(() => {
    if (!user || !candidateDate) {
      setCandidateDay(null);
      return;
    }
    return subscribeDoc<DailySchedule>(user.uid, "dailySchedules", candidateDate, setCandidateDay);
  }, [user, candidateDate]);
  const due = useMemo(() => {
    if (!candidate || !candidate.date) return undefined;
    const slot = candidateDay?.slots?.find((item) => item.id === candidate.slotId);
    if (!slot) return candidate.date < day ? candidate : undefined;
    return candidate.date < day || minutesFromTime(slot.endTime) <= minute ? candidate : undefined;
  }, [candidate, candidateDay, day, minute]);
  const skipped = due && typeof window !== "undefined" ? window.localStorage.getItem(dismissKey(due.id, day)) === "1" : false;
  if (!enabled || !due || !user || hidden.has(due.id) || (skipped && !inWrapup)) return null;

  async function finish(status: "held" | "cancelled") {
    if (!user || !due) return;
    setBusy(true);
    try {
      const actionTexts = actions.map((text) => text.trim()).filter(Boolean);
      const items = actionItemsFromTexts([...due.actionItems.map((entry) => entry.text), ...actionTexts], due.actionItems);
      if (status === "held") {
        for (const point of points.filter((entry) => entry.text.trim())) await createFeedbackItem(user.uid, { meetingId: due.id, text: point.text.trim(), kind: point.kind });
        for (const entry of items) {
          if (entry.taskId) continue;
          entry.taskId = await createTask(user.uid, { title: entry.text, description: `From ${due.title}${due.date ? ` (${due.date})` : ""}`, status: "todo", priority: "medium", category: "research" });
        }
      }
      await updateMeeting(user.uid, due, { status, ...(status === "held" ? { heldAt: new Date().toISOString(), actionItems: items } : {}), ...(notes.trim() ? { notes: [due.notes, notes.trim()].filter(Boolean).join("\n") } : {}), nextMeetingAsked: asked || due.nextMeetingAsked });
      setHidden((current) => new Set(current).add(due.id));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card space-y-3 border-moss-600/40 p-4" aria-label={`How did the meeting with ${guideName} go?`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="label">Meeting capture</p>
          <h2 className="text-base font-semibold">How did the meeting with {guideName} go?</h2>
        </div>
        {!inWrapup ? (
          <button className="btn-secondary px-2 py-1" aria-label="Not now" title="Not now: the evening wrap-up asks again" onClick={() => { window.localStorage.setItem(dismissKey(due.id, day), "1"); setHidden((current) => new Set(current).add(due.id)); }}>
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      <textarea className="input min-h-16 text-sm" placeholder="Notes" value={notes} onChange={(event) => setNotes(event.target.value)} />
      <div>
        <p className="label mb-1">Feedback given</p>
        <ul className="space-y-1.5">
          {points.map((point, index) => (
            <li key={index} className="flex gap-2">
              <input className="input py-1 text-sm" placeholder="In your own words" value={point.text} onChange={(event) => setPoints((current) => current.map((entry, i) => (i === index ? { ...entry, text: event.target.value } : entry)))} />
              <select className="input w-auto py-1 text-xs" value={point.kind} aria-label="Kind" onChange={(event) => setPoints((current) => current.map((entry, i) => (i === index ? { ...entry, kind: event.target.value as FeedbackKind } : entry)))}>
                {FEEDBACK_KINDS.map((kind) => <option key={kind} value={kind}>{FEEDBACK_KIND_LABELS[kind]}</option>)}
              </select>
            </li>
          ))}
        </ul>
        <button className="mt-1 inline-flex items-center gap-1 text-xs text-moss-700 dark:text-moss-300" onClick={() => setPoints((current) => [...current, { text: "", kind: "direction" }])}><Plus className="h-3 w-3" />Add feedback</button>
      </div>
      <div>
        <p className="label mb-1">Action items (each becomes a task)</p>
        <ul className="space-y-1.5">
          {actions.map((text, index) => (
            <li key={index}><input className="input py-1 text-sm" placeholder="What was agreed" value={text} onChange={(event) => setActions((current) => current.map((entry, i) => (i === index ? event.target.value : entry)))} /></li>
          ))}
        </ul>
        <button className="mt-1 inline-flex items-center gap-1 text-xs text-moss-700 dark:text-moss-300" onClick={() => setActions((current) => [...current, ""])}><Plus className="h-3 w-3" />Add action item</button>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={asked} onChange={(event) => setAsked(event.target.checked)} />I&apos;ve asked for the next slot</label>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={busy} onClick={() => void finish("held")}>Held</button>
        <button className="btn-secondary" disabled={busy} onClick={() => void finish("cancelled")}>Cancelled</button>
      </div>
    </section>
  );
}
