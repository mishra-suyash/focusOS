"use client";

import { clsx } from "clsx";
import Link from "next/link";
import { Check, Plus, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { PlaceBlockDialog, type PlaceBlockRequest } from "@/components/plan/place-block-dialog";
import { useCoachData } from "@/hooks/use-coach-data";
import { useGuideData } from "@/hooks/use-guide-data";
import { mondayOf, targetRowViews, weekProgress } from "@/lib/coach";
import { dateKeyOfIso } from "@/lib/dates";
import { createFeedbackItem, createMeeting, createTask, deleteFeedbackItem, deleteMeeting, updateFeedbackItem, updateMeeting, updateTask } from "@/lib/firestore";
import { computeMetrics } from "@/lib/metrics";
import { actionItemsFromTexts, daysBetween, FEEDBACK_KIND_LABELS, FEEDBACK_KINDS, FEEDBACK_STATUS_LABELS, FEEDBACK_STATUSES, feedbackAgeDays, isOpenFeedback, isStaleFeedback } from "@/lib/guide";
import { refersToFeedback, refersToMeeting, refOutcome, slotRefsWhere, type SlotRef } from "@/lib/slotrefs";
import type { FeedbackItem, FeedbackKind, FeedbackStatus, Meeting, Task } from "@/types";

const STATUS_STYLE: Record<Meeting["status"], string> = {
  requested: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
  scheduled: "bg-moss-600/10 text-moss-700 dark:text-moss-300",
  held: "bg-ink-100 text-ink-700 dark:bg-ink-800 dark:text-ink-200",
  cancelled: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300"
};

const prettyDate = (key?: string | null) => (key ? new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : "No date yet");

function RefChips({ refs }: { refs: SlotRef[] }) {
  if (refs.length === 0) return null;
  return (
    <ul className="mt-1 flex flex-wrap gap-1.5">
      {refs.map((ref) => {
        const outcome = refOutcome(ref);
        return (
          <li key={`${ref.date}-${ref.slotId}`}>
            <Link href={`/plan/day?date=${ref.date}`} className={clsx("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]", outcome === "done" ? "border-moss-600/40 text-moss-700 dark:text-moss-300" : outcome === "missed" ? "border-red-400/50 text-red-700 dark:text-red-300" : "border-ink-300 text-ink-600 dark:border-ink-600 dark:text-ink-300")}>
              <span aria-hidden>{outcome === "done" ? "✓" : outcome === "missed" ? "✗" : "…"}</span>
              {ref.title} · {prettyDate(ref.date)} {ref.startTime}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function GuideView() {
  const { user } = useAuth();
  const { meetings, feedback, tasks, today, guideName, summary, slotInputs, loading } = useGuideData();
  const coach = useCoachData();
  const [placing, setPlacing] = useState<PlaceBlockRequest | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const guideMeetings = useMemo(() => meetings.filter((meeting) => meeting.with === "guide").sort((a, b) => (b.date ?? "9999").localeCompare(a.date ?? "9999")), [meetings]);
  const unconfirmed = feedback.filter((item) => !item.confirmed);
  const confirmed = feedback.filter((item) => item.confirmed);
  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const nextMeeting = summary.next ? meetings.find((meeting) => meeting.id === summary.next!.id) : undefined;
  const weekStart = mondayOf(coach.inputs.today);
  const targetGaps = useMemo(() => {
    const doc = coach.targets.find((target) => target.id === weekStart);
    if (!doc || doc.status === "proposed" || doc.status === "dismissed") return [];
    const progress = weekProgress(weekStart, coach.inputs.today);
    const actuals = computeMetrics(coach.inputs, weekStart, progress.elapsedThrough < weekStart ? weekStart : progress.elapsedThrough);
    return targetRowViews(doc, actuals, coach.coach.finalTargets, progress).filter((row) => row.remaining !== null && row.remaining > 0);
  }, [coach.targets, coach.inputs, coach.coach.finalTargets, weekStart]);

  async function guarded(work: () => Promise<unknown>) {
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That didn't save.");
    }
  }

  async function newMeeting() {
    if (!user) return;
    setNewOpen(false);
    await guarded(async () => {
      const title = `Meeting with ${guideName}`;
      const id = await createMeeting(user.uid, { with: "guide", title, date: null, slotId: null, status: "requested", agenda: [], actionItems: [], createdBy: "user" });
      setPlacing({
        heading: `Place the meeting with ${guideName}`,
        title,
        type: "meeting",
        objective: { kind: "meeting", id },
        minutes: 60,
        range: { min: 15, max: 240 },
        meeting: { agenda: [] },
        onPlaced: async ({ dateKey, slot }) => {
          await updateMeeting(user.uid, { id, with: "guide", title, date: null, slotId: null, status: "requested", agenda: [], actionItems: [], createdBy: "user", createdAt: "", updatedAt: "" }, { date: dateKey, slotId: slot.id, status: "scheduled" });
        }
      });
    });
  }

  function prepBlock(meeting: Meeting) {
    setPlacing({ heading: `Prepare for ${meeting.title}`, title: `Prep: ${meeting.title}`, type: "admin", objective: { kind: "meeting", id: meeting.id }, minutes: 25, range: { min: 10, max: 55 } });
  }

  function scheduleFeedback(item: FeedbackItem) {
    const text = item.text.length > 70 ? `${item.text.slice(0, 67)}…` : item.text;
    setPlacing({ heading: "Schedule work on this feedback", title: `Feedback: ${text}`, type: "deep_work", objective: { kind: "feedback", id: item.id }, minutes: 50, onPlaced: () => (item.status === "open" && user ? updateFeedbackItem(user.uid, item.id, { status: "in_progress" }) : undefined) });
  }

  if (loading) return <p className="text-sm text-ink-500">Loading…</p>;
  const sinceTone = summary.daysSince === null ? "" : summary.daysSince > 10 ? "text-red-600 dark:text-red-400" : summary.daysSince > 7 ? "text-amber-600 dark:text-amber-400" : "";

  return (
    <div className="space-y-6">
      {error ? <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">{error}</p> : null}

      <section className="card grid gap-4 p-4 sm:grid-cols-4" aria-label="Guide meetings summary">
        <div>
          <p className="label">Since {guideName}</p>
          <p className={clsx("text-2xl font-semibold", sinceTone)}>{summary.daysSince === null ? "—" : `${summary.daysSince} day${summary.daysSince === 1 ? "" : "s"}`}</p>
          <p className="text-xs text-ink-500">{summary.lastHeld ? `last met ${prettyDate(summary.lastHeld)}` : "no meeting held yet"}</p>
        </div>
        <div>
          <p className="label">Next meeting</p>
          {summary.next ? (
            <>
              <p className="text-sm font-medium">{summary.next.date ? prettyDate(summary.next.date) : "Time to be confirmed"}</p>
              <p className="text-xs text-ink-500">{summary.next.status === "requested" ? "asked for, not scheduled" : "scheduled"}</p>
            </>
          ) : (
            <label className="mt-1 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={summary.nextAsked}
                disabled={!user || guideMeetings.length === 0}
                onChange={(event) => {
                  const latest = guideMeetings.find((meeting) => meeting.status === "held" || meeting.status === "cancelled");
                  if (user && latest) void guarded(() => updateMeeting(user.uid, latest, { nextMeetingAsked: event.target.checked }));
                }}
              />
              Ask for a slot
            </label>
          )}
        </div>
        <div>
          <p className="label">Open feedback</p>
          <p className="text-2xl font-semibold">{summary.feedbackOpen}</p>
          <p className="text-xs text-ink-500">{summary.oldestOpenDays === null ? "nothing open" : `oldest ${summary.oldestOpenDays} day${summary.oldestOpenDays === 1 ? "" : "s"}`}</p>
        </div>
        <div>
          <p className="label">Agenda</p>
          {summary.agendaSent === null ? (
            <p className="text-sm text-ink-500">No meeting scheduled.</p>
          ) : (
            <label className="mt-1 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={summary.agendaSent} onChange={(event) => user && nextMeeting && void guarded(() => updateMeeting(user.uid, nextMeeting, { agendaSentAt: event.target.checked ? new Date().toISOString() : null }))} />
              Sent to {guideName}
            </label>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-4">
          <button className="btn-primary py-1.5" onClick={() => setNewOpen(true)}>New meeting</button>
          <button className="btn-secondary py-1.5" onClick={() => setPreparing(true)} disabled={!nextMeeting}>Prepare agenda</button>
          {!nextMeeting ? <span className="text-xs text-ink-500">Add a meeting first: the agenda is prepared for the next one.</span> : null}
        </div>
      </section>

      {newOpen ? (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-16" onClick={() => setNewOpen(false)}>
          <div className="card w-full max-w-sm p-5" onClick={(event) => event.stopPropagation()}>
            <h2 className="mb-2 text-lg font-semibold">New meeting with {guideName}</h2>
            <p className="mb-4 text-sm text-ink-500">It is saved as asked-for straight away; the next step places its block, at a time or held softly until the time is confirmed.</p>
            <button className="btn-primary w-full" onClick={() => void newMeeting()}>Continue</button>
          </div>
        </div>
      ) : null}

      {preparing && nextMeeting ? (
        <PrepareAgenda
          meeting={nextMeeting}
          openFeedback={confirmed.filter(isOpenFeedback)}
          gaps={targetGaps.map((row) => `${row.label}: ${Math.round(row.actual ?? 0)} of ${row.target} so far`)}
          carryOver={(guideMeetings.find((meeting) => meeting.status === "held")?.actionItems ?? []).filter((item) => !item.taskId || taskById.get(item.taskId)?.status !== "done").map((item) => `Follow-up: ${item.text}`)}
          onClose={() => setPreparing(false)}
          onSave={async (lines, withBlock) => {
            if (!user) return;
            await guarded(async () => {
              await updateMeeting(user.uid, nextMeeting, { agenda: [...new Set([...nextMeeting.agenda, ...lines])] });
              if (withBlock) prepBlock(nextMeeting);
            });
            setPreparing(false);
          }}
        />
      ) : null}

      {unconfirmed.length > 0 ? (
        <section aria-label="Feedback Butler captured" className="card border-amber-400/60 p-4">
          <p className="label mb-2">Butler captured these. Confirm that they are what {guideName} said.</p>
          <ul className="space-y-2">
            {unconfirmed.map((item) => (
              <UnconfirmedRow key={item.id} item={item} onConfirm={(edits) => user && guarded(() => updateFeedbackItem(user.uid, item.id, { ...edits, confirmed: true }))} onDiscard={() => user && guarded(() => deleteFeedbackItem(user.uid, item.id))} />
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label="Feedback board">
        <h2 className="mb-2 text-lg font-semibold">Feedback from {guideName}</h2>
        <div className="grid gap-3 lg:grid-cols-4">
          {FEEDBACK_STATUSES.map((status) => {
            const items = confirmed.filter((item) => item.status === status);
            return (
              <div key={status} className="rounded-lg bg-ink-50 p-2 dark:bg-ink-900">
                <p className="label mb-2 px-1">{FEEDBACK_STATUS_LABELS[status]} · {items.length}</p>
                <ul className="space-y-2">
                  {items.map((item) => {
                    const refs = slotRefsWhere(slotInputs, refersToFeedback(item.id));
                    const age = feedbackAgeDays(item, meetings, today, dateKeyOfIso);
                    const stale = isOpenFeedback(item) && isStaleFeedback(age, item.linkedTaskIds.length, refs.length);
                    return (
                      <li key={item.id} className="card space-y-1.5 p-3 text-sm">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-ink-100 px-1.5 py-0.5 text-[11px] font-medium dark:bg-ink-800">{FEEDBACK_KIND_LABELS[item.kind]}</span>
                          <span className={clsx("rounded px-1.5 py-0.5 text-[11px]", stale ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300" : "text-ink-500")} title={stale ? "Over a week old with no task or block linked" : undefined}>{age}d</span>
                          {item.dueDate ? <span className="text-[11px] text-ink-500">due {item.dueDate}</span> : null}
                        </div>
                        <p>{item.text}</p>
                        {item.proposedStatus ? (
                          <div className="rounded-md bg-amber-50 p-2 text-xs dark:bg-amber-900/20">
                            <p>Butler suggests: <b>{FEEDBACK_STATUS_LABELS[item.proposedStatus]}</b>{item.evidence.length ? ` (evidence: ${item.evidence.map((e) => e.note || e.ref).join("; ")})` : ""}</p>
                            <div className="mt-1 flex gap-2">
                              <button className="btn-primary py-0.5 text-xs" onClick={() => user && guarded(() => updateFeedbackItem(user.uid, item.id, { status: item.proposedStatus!, proposedStatus: null }))}>Accept</button>
                              <button className="btn-secondary py-0.5 text-xs" onClick={() => user && guarded(() => updateFeedbackItem(user.uid, item.id, { proposedStatus: null }))}>Reject</button>
                            </div>
                          </div>
                        ) : null}
                        {item.linkedTaskIds.length ? <p className="text-xs text-ink-500">Tasks: {item.linkedTaskIds.map((id) => taskById.get(id)?.title ?? "(removed)").join(", ")}</p> : null}
                        {item.evidence.length && !item.proposedStatus ? <p className="text-xs text-ink-500">Evidence: {item.evidence.map((e) => e.note || e.ref).join("; ")}</p> : null}
                        <RefChips refs={refs} />
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <select className="input w-auto py-0.5 text-xs" value={item.status} aria-label="Status" onChange={(event) => user && guarded(() => updateFeedbackItem(user.uid, item.id, { status: event.target.value as FeedbackStatus }))}>
                            {FEEDBACK_STATUSES.map((value) => <option key={value} value={value}>{FEEDBACK_STATUS_LABELS[value]}</option>)}
                          </select>
                          {isOpenFeedback(item) ? <button className="btn-secondary py-0.5 text-xs" onClick={() => scheduleFeedback(item)}>Schedule work</button> : null}
                          <button
                            className="btn-secondary py-0.5 text-xs"
                            onClick={() =>
                              user &&
                              guarded(async () => {
                                const id = await createTask(user.uid, { title: item.text.length > 80 ? `${item.text.slice(0, 77)}…` : item.text, description: `Feedback from ${guideName}`, status: "todo", priority: "medium", category: "research", dueDate: item.dueDate ?? undefined });
                                await updateFeedbackItem(user.uid, item.id, { linkedTaskIds: [...item.linkedTaskIds, id] });
                              })
                            }
                          >
                            Add task
                          </button>
                          <button className="ml-auto text-ink-400 hover:text-red-600" aria-label="Delete this feedback" onClick={() => user && guarded(() => deleteFeedbackItem(user.uid, item.id))}><Trash2 className="h-3.5 w-3.5" /></button>
                        </div>
                      </li>
                    );
                  })}
                  {items.length === 0 ? <li className="px-1 text-xs text-ink-400">Nothing here.</li> : null}
                </ul>
              </div>
            );
          })}
        </div>
      </section>

      <section aria-label="Meetings">
        <h2 className="mb-2 text-lg font-semibold">Meetings</h2>
        {guideMeetings.length === 0 ? <p className="text-sm text-ink-500">No meetings yet. “New meeting” places one; past ones can be backfilled from Settings → Features.</p> : null}
        <ul className="space-y-3">
          {guideMeetings.map((meeting) => (
            <MeetingCard
              key={meeting.id}
              meeting={meeting}
              guideName={guideName}
              tasks={tasks}
              feedback={feedback.filter((item) => item.meetingId === meeting.id)}
              refs={slotRefsWhere(slotInputs, (slot, date) => refersToMeeting(meeting.id)(slot) || (meeting.slotId === slot.id && meeting.date === date))}
              today={today}
              onPrep={() => prepBlock(meeting)}
              guarded={guarded}
            />
          ))}
        </ul>
      </section>

      {placing ? <PlaceBlockDialog request={placing} onClose={() => setPlacing(null)} /> : null}
    </div>
  );
}

function UnconfirmedRow({ item, onConfirm, onDiscard }: { item: FeedbackItem; onConfirm: (edits: Partial<FeedbackItem>) => void; onDiscard: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.text);
  const [kind, setKind] = useState<FeedbackKind>(item.kind);
  return (
    <li className="rounded-md border border-ink-200 p-2 text-sm dark:border-ink-700">
      {editing ? (
        <div className="space-y-2">
          <textarea className="input min-h-16" value={text} onChange={(event) => setText(event.target.value)} />
          <select className="input w-auto py-1 text-xs" value={kind} onChange={(event) => setKind(event.target.value as FeedbackKind)}>
            {FEEDBACK_KINDS.map((value) => <option key={value} value={value}>{FEEDBACK_KIND_LABELS[value]}</option>)}
          </select>
        </div>
      ) : (
        <p>{item.text} <span className="text-xs text-ink-500">({FEEDBACK_KIND_LABELS[item.kind]}{item.capturedFrom ? `, from your ${item.capturedFrom.field} on ${item.capturedFrom.date}` : ""})</span></p>
      )}
      <div className="mt-2 flex gap-2">
        <button className="btn-primary py-0.5 text-xs" onClick={() => onConfirm(editing ? { text: text.trim() || item.text, kind } : {})}>Confirm</button>
        <button className="btn-secondary py-0.5 text-xs" onClick={() => setEditing((value) => !value)}>{editing ? "Cancel edit" : "Edit"}</button>
        <button className="btn-secondary py-0.5 text-xs" onClick={onDiscard}>Discard</button>
      </div>
    </li>
  );
}

function MeetingCard({ meeting, guideName, tasks, feedback, refs, today, onPrep, guarded }: { meeting: Meeting; guideName: string; tasks: Task[]; feedback: FeedbackItem[]; refs: SlotRef[]; today: string; onPrep: () => void; guarded: (work: () => Promise<unknown>) => Promise<void> }) {
  const { user } = useAuth();
  const [agenda, setAgenda] = useState(meeting.agenda.join("\n"));
  const [notes, setNotes] = useState(meeting.notes ?? "");
  const [item, setItem] = useState("");
  const [feedbackText, setFeedbackText] = useState("");
  const [feedbackKind, setFeedbackKind] = useState<FeedbackKind>("direction");
  const open = meeting.status === "scheduled" || meeting.status === "requested";

  return (
    <li className="card space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{meeting.title}</h3>
        <span className={clsx("rounded px-1.5 py-0.5 text-[11px] font-medium capitalize", STATUS_STYLE[meeting.status])}>{meeting.status}</span>
        <span className="text-sm text-ink-500">{prettyDate(meeting.date)}{meeting.date && meeting.date >= today ? ` · in ${daysBetween(today, meeting.date)} days` : ""}</span>
        <div className="ml-auto flex gap-2">
          {open ? <button className="btn-secondary py-0.5 text-xs" onClick={onPrep}>Prep block</button> : null}
          {open ? <button className="btn-secondary py-0.5 text-xs" onClick={() => user && void guarded(() => updateMeeting(user.uid, meeting, { status: "held", heldAt: new Date().toISOString() }))}>Mark held</button> : null}
          {open ? <button className="btn-secondary py-0.5 text-xs" onClick={() => user && void guarded(() => updateMeeting(user.uid, meeting, { status: "cancelled" }))}>Cancelled</button> : null}
          {meeting.status === "held" || meeting.status === "cancelled" ? <button className="btn-secondary py-0.5 text-xs" onClick={() => user && void guarded(() => updateMeeting(user.uid, meeting, { status: meeting.date ? "scheduled" : "requested" }))}>Reopen</button> : null}
          <button className="text-ink-400 hover:text-red-600" aria-label="Delete this meeting" onClick={() => user && void guarded(() => deleteMeeting(user.uid, meeting.id))}><Trash2 className="h-3.5 w-3.5" /></button>
        </div>
      </div>
      <RefChips refs={refs} />
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-xs text-ink-500">
          Agenda (one point per line)
          <textarea className="input mt-1 min-h-20 text-sm" value={agenda} onChange={(event) => setAgenda(event.target.value)} onBlur={() => user && agenda !== meeting.agenda.join("\n") && void guarded(() => updateMeeting(user.uid, meeting, { agenda: agenda.split("\n").map((line) => line.trim()).filter(Boolean) }))} />
        </label>
        <label className="text-xs text-ink-500">
          Notes
          <textarea className="input mt-1 min-h-20 text-sm" value={notes} onChange={(event) => setNotes(event.target.value)} onBlur={() => user && notes !== (meeting.notes ?? "") && void guarded(() => updateMeeting(user.uid, meeting, { notes }))} />
        </label>
      </div>
      <div>
        <p className="label mb-1">Action items</p>
        <ul className="space-y-1 text-sm">
          {meeting.actionItems.map((entry, index) => {
            const task = entry.taskId ? tasks.find((candidate) => candidate.id === entry.taskId) : undefined;
            return (
              <li key={`${entry.text}-${index}`} className="flex items-center gap-2">
                {task ? (
                  <input type="checkbox" checked={task.status === "done"} aria-label={`Done: ${entry.text}`} onChange={(event) => user && void guarded(() => updateTask(user.uid, task.id, { status: event.target.checked ? "done" : "todo", completedAt: event.target.checked ? new Date().toISOString() : undefined }))} />
                ) : (
                  <button
                    className="btn-secondary px-1.5 py-0 text-[11px]"
                    onClick={() =>
                      user &&
                      void guarded(async () => {
                        const id = await createTask(user.uid, { title: entry.text, description: `From ${meeting.title}${meeting.date ? ` (${meeting.date})` : ""}`, status: "todo", priority: "medium", category: "research" });
                        await updateMeeting(user.uid, meeting, { actionItems: meeting.actionItems.map((existing, i) => (i === index ? { ...existing, taskId: id } : existing)) });
                      })
                    }
                  >
                    Make task
                  </button>
                )}
                <span className={clsx(task?.status === "done" && "text-ink-400 line-through")}>{entry.text}</span>
              </li>
            );
          })}
        </ul>
        <form
          className="mt-1 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!user || !item.trim()) return;
            void guarded(() => updateMeeting(user.uid, meeting, { actionItems: actionItemsFromTexts([...meeting.actionItems.map((entry) => entry.text), item.trim()], meeting.actionItems) }));
            setItem("");
          }}
        >
          <input className="input py-1 text-sm" value={item} onChange={(event) => setItem(event.target.value)} placeholder="Add an action item" />
          <button className="btn-secondary px-2 py-1" aria-label="Add action item"><Plus className="h-4 w-4" /></button>
        </form>
      </div>
      <div>
        <p className="label mb-1">Feedback given</p>
        <ul className="space-y-1 text-sm">
          {feedback.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-ink-100 px-1.5 py-0.5 text-[11px] dark:bg-ink-800">{FEEDBACK_KIND_LABELS[entry.kind]}</span>
              <span className={clsx(!entry.confirmed && "italic text-ink-500")}>{entry.text}{!entry.confirmed ? " (unconfirmed)" : ""}</span>
              <span className="text-xs text-ink-500">{FEEDBACK_STATUS_LABELS[entry.status]}</span>
            </li>
          ))}
          {feedback.length === 0 ? <li className="text-xs text-ink-400">None recorded.</li> : null}
        </ul>
        <form
          className="mt-1 flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!user || !feedbackText.trim()) return;
            void guarded(() => createFeedbackItem(user.uid, { meetingId: meeting.id, text: feedbackText.trim(), kind: feedbackKind }));
            setFeedbackText("");
          }}
        >
          <input className="input min-w-48 flex-1 py-1 text-sm" value={feedbackText} onChange={(event) => setFeedbackText(event.target.value)} placeholder={`What ${guideName} said, in your words`} />
          <select className="input w-auto py-1 text-xs" value={feedbackKind} onChange={(event) => setFeedbackKind(event.target.value as FeedbackKind)} aria-label="Kind">
            {FEEDBACK_KINDS.map((value) => <option key={value} value={value}>{FEEDBACK_KIND_LABELS[value]}</option>)}
          </select>
          <button className="btn-secondary px-2 py-1" aria-label="Add feedback"><Check className="h-4 w-4" /></button>
        </form>
      </div>
    </li>
  );
}

function PrepareAgenda({ meeting, openFeedback, gaps, carryOver, onClose, onSave }: { meeting: Meeting; openFeedback: FeedbackItem[]; gaps: string[]; carryOver: string[]; onClose: () => void; onSave: (lines: string[], withBlock: boolean) => Promise<void> }) {
  const suggestions = useMemo(
    () => [...carryOver, ...openFeedback.map((item) => `Feedback: ${item.text}`), ...gaps.map((gap) => `Target short — ${gap}`)].filter((line) => !meeting.agenda.includes(line)),
    [carryOver, openFeedback, gaps, meeting.agenda]
  );
  const [picked, setPicked] = useState<Set<string>>(() => new Set(suggestions));
  const [withBlock, setWithBlock] = useState(true);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-12" onClick={onClose}>
      <div className="card w-full max-w-lg p-5" onClick={(event) => event.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between">
          <h2 className="text-lg font-semibold">Prepare the agenda for {meeting.title}</h2>
          <button className="btn-secondary px-2 py-1.5" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <p className="mb-3 text-sm text-ink-500">Suggested from what is still open. Untick anything you don&apos;t want; you can edit the agenda on the meeting afterwards.</p>
        <ul className="mb-4 max-h-64 space-y-1.5 overflow-auto text-sm">
          {suggestions.map((line) => (
            <li key={line}>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={picked.has(line)} onChange={(event) => setPicked((current) => { const next = new Set(current); if (event.target.checked) next.add(line); else next.delete(line); return next; })} />
                {line}
              </label>
            </li>
          ))}
          {suggestions.length === 0 ? <li className="text-ink-500">Nothing open to suggest.</li> : null}
        </ul>
        <label className="mb-4 flex items-center gap-2 text-sm"><input type="checkbox" checked={withBlock} onChange={(event) => setWithBlock(event.target.checked)} />Also place a 25-minute prep block</label>
        <button className="btn-primary w-full" onClick={() => void onSave([...picked], withBlock)}>Add to the agenda</button>
      </div>
    </div>
  );
}

