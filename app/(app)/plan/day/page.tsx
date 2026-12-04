"use client";

import { orderBy } from "firebase/firestore";
import { Copy, Lock, Plus, Star, Trash2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { DayTimelineEditor } from "@/components/plan/day-timeline-editor";
import { TypedTimeInput } from "@/components/plan/typed-time-input";
import { EmptyState } from "@/components/empty-state";
import { InfoHint } from "@/components/info-hint";
import { MoreOptions } from "@/components/more-options";
import { SectionHeader } from "@/components/section-header";
import { TemplateGalleryDialog } from "@/components/template-gallery";
import { useAuth } from "@/components/auth-provider";
import { useToast } from "@/components/toast-host";
import { useCourseCheckpoints } from "@/hooks/use-course-checkpoints";
import { useDay } from "@/hooks/use-day";
import { useFeatures } from "@/hooks/use-features";
import { useTemplateCatalog } from "@/hooks/use-template-catalog";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useUserSettings } from "@/hooks/use-user-settings";
import { courseSlotsForDate } from "@/lib/courses";
import {
  clearDayOff,
  createDayTemplate,
  deleteDayTemplate,
  duplicateDayTemplate,
  saveDailySchedule,
  setDayOff,
  setDefaultTemplate,
  updateDayTemplate
} from "@/lib/firestore";
import {
  createSlot,
  currentMinute,
  fixedClashes,
  isLockedSlot,
  materializeSlots,
  minutesFromTime,
  minutesToTime,
  scheduleFromTemplate,
  slotTypeLabels,
  sortedSlots,
  userSelectableSlotTypes,
  validateSlots
} from "@/lib/schedule";
import { finishedWorkNotice, withoutFinishedWork } from "@/lib/plan-release";
import { commitmentSlotsForDate, withCommitments } from "@/lib/recurring-tasks";
import { DEFAULT_ROUTINE_BLOCKS, routineSlotsForDate } from "@/lib/routine";
import { getActiveTerm, isBreakMode } from "@/lib/terms";
import { DEFAULT_MAX_CHUNK_MINUTES, isShiftableSlot, nearestFreeGap, rangeOverlapsSlots, replaceWithTemplate, sittingBounds, splitLongBlocks } from "@/lib/timeline";
import { friendlyDate, scheduleDayKey, todayKey } from "@/lib/dates";
import { weeklyPlanningSlotForDate } from "@/lib/weekplan";
import type { DayTemplatePayload, PublicCatalog } from "@/lib/templates/schema";
import type { Course, DailySchedule, DayTemplate, Goal, Paper, RecurringTaskTemplate, ScheduleSlot, ScheduleSlotType, Task, Term } from "@/types";
import { isOpenTask } from "@/lib/tasks";
import { BlockProposalsCard } from "@/components/block-proposals-card";

type CatalogDayEntry = PublicCatalog["templates"][number] & { payload: DayTemplatePayload };

export default function DayPlannerPage() {
  return (
    <Suspense fallback={null}>
      <DayPlannerContent />
    </Suspense>
  );
}

function DayPlannerContent() {
  const { user } = useAuth();
  const toast = useToast();
  const { isEnabled } = useFeatures();
  const timelineEditorEnabled = isEnabled("planDayTimeline");
  const searchParams = useSearchParams();
  const [dateKey, setDateKey] = useState(scheduleDayKey());
  const { items: schedules, loading: schedulesLoading } = useUserCollection<DailySchedule>("dailySchedules", useMemo(() => [orderBy("updatedAt", "desc")], []));
  const { items: templates } = useUserCollection<DayTemplate>("dayTemplates", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: tasks } = useUserCollection<Task>("tasks", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: courses, loading: coursesLoading } = useUserCollection<Course>("courses", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: terms, loading: termsLoading } = useUserCollection<Term>("terms", useMemo(() => [orderBy("startDate", "desc")], []));
  const { items: recurringTemplates, loading: commitmentsLoading } = useUserCollection<RecurringTaskTemplate>("recurringTaskTemplates", useMemo(() => [orderBy("createdAt", "desc")], []));
  // plan/16 §5.2 — the rest of the objective context. Without these a reading block on this page
  // rendered "Paper reading" with no idea *which* paper: `describeObjective` degrades to the label
  // when it can't resolve a reference, which is the right fallback but the wrong outcome here,
  // since /plan/day is one of the four surfaces the plan names for objectives.
  const { items: papers } = useUserCollection<Paper>("papers", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: goals } = useUserCollection<Goal>("goals", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { allCheckpoints } = useCourseCheckpoints(courses);
  const { settings, loaded: settingsLoaded, update: updateSettings } = useUserSettings();
  const { catalog } = useTemplateCatalog();
  const schedule = schedules.find((item) => item.dateKey === dateKey);
  const { day } = useDay(dateKey);
  // Routine-Blocks-and-AI-Templates spec §2.4 — this date's class + enabled routine blocks,
  // always passed to `DayTimelineEditor` (which merges in whichever aren't already on the saved
  // day — see its own `wantedLockedSlots` doc comment), not just when nothing is saved yet.
  // Classes win on conflict: a lecture is a fixed external commitment, a routine anchor isn't.
  const wantedLockedSlots = useMemo(() => {
    const classSlots = isBreakMode(terms, dateKey) || !isEnabled("courses") ? [] : courseSlotsForDate(courses, dateKey);
    // A TA meeting or office hour (a timed recurring commitment) is fixed the same way a lecture is.
    const commitmentSlots = commitmentSlotsForDate(recurringTemplates, dateKey, schedule?.slots ?? []);
    const fixedSlots = [...classSlots, ...commitmentSlots];
    // Routine yields to every commitment on this date, including one already saved onto it (which
    // `commitmentSlots` leaves out) — otherwise the merge would re-add the block `withCommitments`
    // set aside.
    const yieldTo = [...classSlots, ...commitmentSlotsForDate(recurringTemplates, dateKey)];
    const routineSlots = routineSlotsForDate(settings.routineBlocks ?? DEFAULT_ROUTINE_BLOCKS, dateKey).filter(
      (slot) => !rangeOverlapsSlots(minutesFromTime(slot.startTime), minutesFromTime(slot.endTime), yieldTo)
    );
    // plan/14 §5.6 — the fixed weekly-planning anchor, merged in the same "always present, never
    // overwritten once saved" way as class/routine blocks.
    const weeklyPlanningSlot = weeklyPlanningSlotForDate(settings.weeklyPlanning, dateKey);
    return weeklyPlanningSlot ? [...fixedSlots, ...routineSlots, weeklyPlanningSlot] : [...fixedSlots, ...routineSlots];
  }, [terms, courses, recurringTemplates, schedule?.slots, settings.routineBlocks, settings.weeklyPlanning, dateKey]);
  /** The saved day as the timeline editor should start from: a routine block that a fixed commitment
   *  now overlaps steps aside (`withCommitments`), rather than the editor appending the commitment on
   *  top of it as two undeletable overlapping blocks. Written back with the editor's next autosave. */
  const editorSchedule = useMemo(() => {
    if (!schedule) return null;
    const slots = withCommitments(schedule.slots, commitmentSlotsForDate(recurringTemplates, dateKey, schedule.slots));
    return slots === schedule.slots ? schedule : { ...schedule, slots };
  }, [schedule, recurringTemplates, dateKey]);
  const [slots, setSlots] = useState<ScheduleSlot[]>([]);
  const [templateName, setTemplateName] = useState("");
  const [templateAsDefault, setTemplateAsDefault] = useState(false);
  const [templateDescription, setTemplateDescription] = useState("");
  const [galleryOpen, setGalleryOpen] = useState(false);
  const errors = validateSlots(slots);
  const [templateUpdateId, setTemplateUpdateId] = useState("");
  const [templateUpdateMessage, setTemplateUpdateMessage] = useState<{ text: string; isError: boolean } | null>(null);

  useEffect(() => {
    setDateKey(searchParams.get("date") ?? scheduleDayKey());
  }, [searchParams]);

  useEffect(() => {
    setSlots(sortedSlots(schedule?.slots ?? []));
  }, [schedule]);

  async function saveDay() {
    if (!user || errors.length > 0) return;
    await saveDailySchedule(user.uid, { dateKey, templateId: schedule?.templateId, slots: sortedSlots(slots) });
  }

  async function applyTemplate(template: DayTemplate) {
    if (!user) return;
    if (slots.some(isShiftableSlot) && !window.confirm(`Replace the blocks you placed on ${friendlyDate(dateKey)} with "${template.name}"? Classes, routine, meetings and anything done stay.`)) return;
    const fromTemplate = scheduleFromTemplate(template, dateKey);
    const { slots: liveSlots, skipped } = await withoutFinishedWork(user.uid, fromTemplate.slots);
    const { slots: next, left } = replaceWithTemplate(slots, splitLongBlocks(liveSlots, sittingBounds(settings)), dateKey === scheduleDayKey() ? currentMinute() : undefined);
    setSlots(next);
    await saveDailySchedule(user.uid, { ...fromTemplate, slots: next });
    const notes = [left > 0 ? `${left} block${left === 1 ? "" : "s"} of "${template.name}" overlapped something that stays and ${left === 1 ? "was" : "were"} left out.` : "", skipped.length > 0 ? finishedWorkNotice(skipped) : ""].filter(Boolean);
    if (notes.length > 0) toast({ message: notes.join(" ") });
  }

  /** An org-sourced copy (`sourceTemplateId: "org:<id>"`) with a newer version published in the catalog — "Update available" (plan §7.4). Publishing/editing never touches the copy on its own; this is the explicit opt-in. */
  function orgUpdateFor(template: DayTemplate): CatalogDayEntry | null {
    if (!template.sourceTemplateId?.startsWith("org:") || typeof template.sourceVersion !== "number") return null;
    const orgId = template.sourceTemplateId.slice(4);
    const match = catalog?.templates.find((item) => item.id === orgId && item.kind === "day") as CatalogDayEntry | undefined;
    if (!match || match.version <= template.sourceVersion) return null;
    return match;
  }

  async function updateFromOrg(template: DayTemplate, match: CatalogDayEntry) {
    if (!user) return;
    await updateDayTemplate(user.uid, template.id, {
      slots: materializeSlots(match.payload.slots).map((slot) => ({ ...slot, id: crypto.randomUUID(), status: "upcoming" })),
      sourceVersion: match.version
    });
  }

  /** The nearest free stretch to the morning, at a length a single sitting can cover. */
  function addBlock() {
    setSlots((items) => {
      const minutes = Math.min(60, settings.maxChunkMinutes ?? DEFAULT_MAX_CHUNK_MINUTES);
      const start = nearestFreeGap(items, 9 * 60, minutes);
      const slot = start === null ? createSlot() : createSlot({ startTime: minutesToTime(start), endTime: minutesToTime(start + minutes) });
      return sortedSlots([...items, slot]);
    });
  }

  async function createTemplateFromCurrent() {
    if (!user || !templateName.trim() || errors.length > 0) return;
    const created = await createDayTemplate(user.uid, {
      name: templateName.trim(),
      description: templateDescription.trim() || undefined,
      isDefault: false,
      slots: sortedSlots(slots)
    });
    if (templateAsDefault && created) await setDefaultTemplate(user.uid, [...templates, { id: created, isDefault: false } as DayTemplate], created);
    setTemplateName("");
    setTemplateDescription("");
    setTemplateAsDefault(false);
  }

  const needsTerm = courses.length > 0 && !getActiveTerm(terms, dateKey);
  const NEW_DAY_VIEW_HINT_KEY = "planDayTimelineCallout";
  const showNewDayViewCallout = !timelineEditorEnabled && !(settings.dismissedHints ?? []).includes(NEW_DAY_VIEW_HINT_KEY);

  return (
    <>
      <SectionHeader title="Day" eyebrow={friendlyDate(dateKey)}>
        <div className="flex items-center gap-2">
          <input className="input min-w-0 max-w-48" type="date" value={dateKey} onChange={(event) => event.target.value && setDateKey(event.target.value)} />
          <button
            className="btn-secondary py-1.5 text-xs"
            onClick={() => user && (day?.dayOff ? clearDayOff(user.uid, dateKey) : setDayOff(user.uid, dateKey))}
            title={day?.dayOff ? "Undo — this is a working day" : "Mark this date as a day off"}
          >
            {day?.dayOff ? "Undo day off" : "Day off"}
          </button>
        </div>
      </SectionHeader>
      {showNewDayViewCallout ? (
        <div className="card mb-4 flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
          <span>
            There&apos;s a newer day view with drag-and-drop, autosave, undo/redo, and AI templates — try it from Settings → Features.
          </span>
          <div className="flex shrink-0 gap-2">
            <Link href="/settings/features" className="btn-secondary py-1 text-xs">
              Try the new day view
            </Link>
            <button
              className="btn-secondary py-1 text-xs"
              onClick={() => updateSettings({ dismissedHints: [...(settings.dismissedHints ?? []), NEW_DAY_VIEW_HINT_KEY] })}
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}
      {needsTerm ? (
        <div className="card mb-4 flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
          <span>You have courses, but no active term — class blocks won&apos;t show here until one covers this date.</span>
          <Link href="/settings#term-add" className="btn-secondary py-1 text-xs">
            Set up a term
          </Link>
        </div>
      ) : null}
      <div className={timelineEditorEnabled ? "grid gap-6" : "grid gap-6 xl:grid-cols-[320px_1fr]"}>
        {!timelineEditorEnabled ? (
          <aside className="space-y-6">
            <section className="card p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">Templates</h2>
                <button className="btn-secondary py-1.5 text-xs" onClick={() => setGalleryOpen(true)}>Browse templates</button>
              </div>
              <div className="space-y-3">
                {templates.map((template) => (
                  <article key={template.id} className="rounded-md border border-ink-200 p-3 dark:border-ink-800">
                    <div className="flex items-center gap-2">
                      <h3 className="font-medium">{template.name}</h3>
                      {template.isDefault ? (
                        <span className="rounded-md bg-moss-600/10 px-1.5 py-0.5 text-[11px] font-medium text-moss-700 dark:text-moss-400">Default</span>
                      ) : null}
                    </div>
                    {template.description ? <p className="mt-1 text-sm text-ink-500">{template.description}</p> : null}
                    <p className="mt-2 text-xs text-ink-500">{template.slots.length} blocks</p>
                    {orgUpdateFor(template) ? (
                      <div className="mt-2 flex items-center gap-2 rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-1.5 text-xs text-sky-800 dark:text-sky-200">
                        <span>Update available from your group</span>
                        <button className="btn-secondary py-1 text-[11px]" onClick={() => updateFromOrg(template, orgUpdateFor(template)!)}>
                          Update my copy
                        </button>
                      </div>
                    ) : null}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button className="btn-primary py-1.5 text-xs" onClick={() => applyTemplate(template)}>Apply</button>
                      {!template.isDefault ? (
                        <button
                          className="btn-secondary px-2 py-1.5"
                          onClick={() => user && setDefaultTemplate(user.uid, templates, template.id)}
                          aria-label="Set as workday template"
                          title="Set as workday template — used automatically by Start day"
                        >
                          <Star className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                      <button className="btn-secondary px-2 py-1.5" onClick={() => user && duplicateDayTemplate(user.uid, template)} aria-label="Duplicate template">
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button className="btn-secondary px-2 py-1.5" onClick={() => user && deleteDayTemplate(user.uid, template.id)} aria-label="Delete template">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </article>
                ))}
                {templates.length === 0 ? <p className="text-sm text-ink-500">Create a template from today or browse the built-in catalog.</p> : null}
              </div>
            </section>
            <section className="card p-5">
              <h2 className="mb-4 text-lg font-semibold">Save as template</h2>
              <div className="space-y-3">
                <input className="input" value={templateName} onChange={(event) => setTemplateName(event.target.value)} placeholder="Template name" />
                <textarea className="input min-h-20" value={templateDescription} onChange={(event) => setTemplateDescription(event.target.value)} placeholder="Optional description" />
                <label className="flex items-center gap-2 text-sm text-ink-600 dark:text-ink-300">
                  <input type="checkbox" checked={templateAsDefault} onChange={(event) => setTemplateAsDefault(event.target.checked)} />
                  Use this template when I start my day
                </label>
                <button className="btn-primary w-full" onClick={createTemplateFromCurrent} disabled={slots.length === 0 || errors.length > 0}>
                  Save template
                </button>
              </div>
            </section>
          </aside>
        ) : null}
        {/* plan/21 F1 — suggestions for this date: not on the timeline below until accepted. */}
        <BlockProposalsCard dateKey={dateKey} daySaved={Boolean(schedule)} fixedSlots={wantedLockedSlots} />
        <section className="card p-3 sm:p-5">
          <div className="mb-3 flex flex-col gap-3 sm:mb-5 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold">24-hour timeline</h2>
              <p className="mt-1 text-sm text-ink-500">Gaps are allowed as implicit free time. Overlaps are blocked.</p>
            </div>
            <div className="flex items-center gap-2">
              {!timelineEditorEnabled ? (
                <span className="inline-flex items-center gap-1">
                  <button className="btn-secondary" onClick={addBlock}>
                    <Plus className="h-4 w-4" />
                    Add block
                  </button>
                  <InfoHint term="block" />
                </span>
              ) : null}
              {!timelineEditorEnabled ? (
                <button className="btn-primary" onClick={saveDay} disabled={errors.length > 0}>Save day</button>
              ) : null}
            </div>
          </div>
          {fixedClashes(slots).map(([a, b]) => (
            <p key={`${a.id}:${b.id}`} className="mb-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              {a.title} ({a.startTime}–{a.endTime}) overlaps {b.title} ({b.startTime}–{b.endTime}). Both stay on the plan until you change one.
            </p>
          ))}
          {/* The timeline can't make an overlap itself, but one can arrive from outside it: a class
              landing on a placed block when a term is lengthened. Said here, or the week plan's Accept
              refusing this day is the first anyone hears of it. */}
          {errors.length > 0 ? (
            <div className="mb-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
              {errors.map((error) => <p key={error}>{error}</p>)}
              {timelineEditorEnabled ? <p className="mt-1 text-xs">Move one of them to a free time. Until then the week plan can&apos;t add sittings to this day.</p> : null}
            </div>
          ) : null}
          {timelineEditorEnabled ? (
            // `DayTimelineEditor` seeds its undo stack and autosave baseline from `schedule` (merged
            // with `wantedLockedSlots`) once, on mount — mounting it before the
            // `dailySchedules`/`courses`/`terms`/`recurringTaskTemplates`/settings snapshots have all arrived would seed from
            // stale/incomplete data (an empty day, or one missing class/routine blocks) that no later
            // snapshot arrival can ever correct: the undo stack would start wrong, and the autosave
            // baseline would then read the real doc as a foreign, newer "another tab" change —
            // "Keep mine" on that banner would overwrite the real saved day with the wrong one.
            schedulesLoading || coursesLoading || termsLoading || commitmentsLoading || !settingsLoaded ? (
              <p className="text-sm text-ink-500">Loading…</p>
            ) : (
              <DayTimelineEditor
                key={dateKey}
                uid={user!.uid}
                dateKey={dateKey}
                schedule={editorSchedule}
                wantedLockedSlots={wantedLockedSlots}
                tasks={tasks}
                courses={courses}
                papers={papers}
                checkpoints={allCheckpoints}
                goals={goals}
                templates={templates}
                onSlotsChange={setSlots}
              />
            )
          ) : (
            <div className="space-y-3">
              {slots.map((slot, index) => (
                <SlotEditor
                  key={slot.id}
                  slot={slot}
                  index={index}
                  tasks={tasks}
                  onChange={(next) => setSlots((items) => items.map((item) => (item.id === slot.id ? next : item)))}
                  onDelete={() => setSlots((items) => items.filter((item) => item.id !== slot.id))}
                  onMove={(direction) => {
                    setSlots((items) => {
                      const copy = [...items];
                      const target = direction === "up" ? index - 1 : index + 1;
                      if (target < 0 || target >= copy.length) return items;
                      [copy[index], copy[target]] = [copy[target], copy[index]];
                      return copy;
                    });
                  }}
                />
              ))}
              {slots.length === 0 ? (
                <EmptyState
                  sentence="Your day, block by block."
                  primary={{ label: "Use a template", onClick: () => setGalleryOpen(true) }}
                  template={{ label: "Add a block", onClick: addBlock }}
                />
              ) : null}
            </div>
          )}
          {templates.length > 0 ? (
            <div className="mt-6">
              <h3 className="mb-3 text-sm font-semibold">Update existing template from this day</h3>
              <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                <select
                  className="input"
                  value={templateUpdateId}
                  onChange={(event) => {
                    setTemplateUpdateId(event.target.value);
                    setTemplateUpdateMessage(null);
                  }}
                >
                  <option value="" disabled>Select template</option>
                  {templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
                </select>
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    const template = templates.find((item) => item.id === templateUpdateId);
                    if (!template) {
                      setTemplateUpdateMessage({ text: "Pick a template first.", isError: true });
                      return;
                    }
                    if (errors.length > 0) {
                      setTemplateUpdateMessage({ text: "Fix today's block errors above before updating a template from it.", isError: true });
                      return;
                    }
                    if (!user) return;
                    await updateDayTemplate(user.uid, template.id, { slots: sortedSlots(slots) });
                    setTemplateUpdateMessage({ text: `"${template.name}" updated from today's blocks.`, isError: false });
                  }}
                >
                  Update template blocks
                </button>
              </div>
              {templateUpdateMessage ? (
                <p className={`mt-2 text-xs ${templateUpdateMessage.isError ? "text-red-600 dark:text-red-400" : "text-moss-600 dark:text-moss-400"}`}>
                  {templateUpdateMessage.text}
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>
      {/* plan/22 D1 — room to scroll the last control clear of the timeline's floating "+" button (below lg). */}
      <div className="h-20 lg:hidden" aria-hidden="true" />
      {galleryOpen ? (
        <TemplateGalleryDialog
          uid={user!.uid}
          dateKey={dateKey}
          userTemplates={templates}
          hasExistingPlan={slots.length > 0}
          onApplied={(nextSlots) => setSlots(nextSlots)}
          onClose={() => setGalleryOpen(false)}
        />
      ) : null}
    </>
  );
}

function SlotEditor({
  slot,
  index,
  tasks,
  onChange,
  onDelete,
  onMove
}: {
  slot: ScheduleSlot;
  index: number;
  tasks: Task[];
  onChange: (slot: ScheduleSlot) => void;
  onDelete: () => void;
  onMove: (direction: "up" | "down") => void;
}) {
  const selectedTaskIds = new Set(slot.assignedTaskIds ?? []);
  const isLocked = isLockedSlot(slot);
  const isClass = slot.type === "class";
  return (
    <article className="rounded-md border border-ink-200 p-4 dark:border-ink-800">
      {isLocked ? (
        <div className="mb-3 flex items-center gap-2 rounded-md border border-fuchsia-500/40 bg-fuchsia-500/10 px-2.5 py-2 text-xs text-fuchsia-800 dark:text-fuchsia-200">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">{isClass ? "Class block — locked here." : "Routine block — locked here."}</span>
          <Link href={isClass ? "/courses" : "/settings/routine"} className="font-medium underline">
            {isClass ? "Edit course schedule" : "Edit in Settings"}
          </Link>
        </div>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-[1fr_120px_120px]">
        <input className="input" value={slot.title} disabled={isLocked} onChange={(event) => onChange({ ...slot, title: event.target.value })} />
        <TypedTimeInput value={slot.startTime} disabled={isLocked} onChange={(time) => onChange({ ...slot, startTime: time })} />
        <TypedTimeInput value={slot.endTime} disabled={isLocked} onChange={(time) => onChange({ ...slot, endTime: time })} />
      </div>
      <div className="mt-3">
        <MoreOptions>
          <select className="input" value={slot.type} disabled={isLocked} onChange={(event) => onChange({ ...slot, type: event.target.value as ScheduleSlotType })}>
            {userSelectableSlotTypes.map((type) => <option key={type} value={type}>{slotTypeLabels[type]}</option>)}
          </select>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-[1fr_180px]">
            <textarea className="input min-h-20" value={slot.note ?? ""} onChange={(event) => onChange({ ...slot, note: event.target.value })} placeholder="Optional note" />
            <select className="input" value={slot.status} onChange={(event) => onChange({ ...slot, status: event.target.value as ScheduleSlot["status"] })}>
              <option value="upcoming">Upcoming</option>
              <option value="completed">Completed</option>
              <option value="skipped">Skipped</option>
            </select>
          </div>
          <div>
            <p className="label mb-2">Assigned tasks</p>
            <div className="grid max-h-44 gap-2 overflow-auto rounded-md bg-ink-50 p-3 dark:bg-ink-800 sm:grid-cols-2">
              {tasks.filter((task) => isOpenTask(task, todayKey())).map((task) => (
                <label key={task.id} className="flex items-start gap-2 text-sm">
                  <input
                    className="mt-1"
                    type="checkbox"
                    checked={selectedTaskIds.has(task.id)}
                    onChange={(event) => {
                      const next = new Set(selectedTaskIds);
                      if (event.target.checked) next.add(task.id);
                      else next.delete(task.id);
                      onChange({ ...slot, assignedTaskIds: Array.from(next) });
                    }}
                  />
                  <span>{task.title}</span>
                </label>
              ))}
              {tasks.filter((task) => isOpenTask(task, todayKey())).length === 0 ? <p className="text-sm text-ink-500">No open tasks to assign.</p> : null}
            </div>
          </div>
        </MoreOptions>
      </div>
      <div className="mt-3 flex flex-wrap justify-between gap-2">
        <div className="flex gap-2">
          <button className="btn-secondary py-1.5 text-xs" onClick={() => onMove("up")} disabled={index === 0}>Move up</button>
          <button className="btn-secondary py-1.5 text-xs" onClick={() => onMove("down")}>Move down</button>
        </div>
        <button className="btn-secondary py-1.5 text-xs text-red-600" onClick={onDelete} disabled={isLocked}>Delete block</button>
      </div>
    </article>
  );
}
