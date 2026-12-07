"use client";

import {
  addDoc,
  collection,
  deleteField,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type QueryConstraint
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { sessionSlotDayKey } from "@/lib/dates";
import { applyEarlyStart, earlyStartOffer, type EarlyStartVariant } from "@/lib/early-start";
import { expandDotPaths, fitPlannedMinutes, paperPatch, taskPatch, withoutUndefined } from "@/lib/patches";
import { sortedSlots, templateBlocks, validateSlots } from "@/lib/schedule";
import { blockMirror, meetingDoc, type PlannedMeeting } from "@/lib/guide";
import { trackRead, trackWrite } from "@/lib/usage";
import type { PublicCatalog } from "@/lib/templates/schema";
import type {
  Checkin,
  Codebase,
  CodeModule,
  CodeNote,
  CoachSettings,
  SessionOutcome,
  FeedbackItem,
  Meeting,
  Track,
  WeeklyTargets,
  AiInsight,
  BlockProposal,
  AiJob,
  Annotation,
  ClassLog,
  Checkpoint,
  Course,
  DailySchedule,
  DayTemplate,
  FileRef,
  Goal,
  GoogleCalendarConnection,
  NewAnnotation,
  NewCheckpoint,
  NewClassLog,
  NewCourse,
  NewDayTemplate,
  NewFileRef,
  NewGoal,
  NewPaper,
  NewPaperGroup,
  NewPaperNote,
  NewRecurringTaskTemplate,
  NewRevisionItem,
  NewTask,
  NewTerm,
  NewTopic,
  Paper,
  PaperGroup,
  PaperNote,
  PomodoroSession,
  ProposedSlot,
  RecurringTaskTemplate,
  RevisionItem,
  ScheduleSlot,
  Task,
  Term,
  Tier,
  Topic,
  UserProfile,
  UserSettings,
  WeeklyReview
} from "@/types";

const now = () => new Date().toISOString();

export function userCollection(uid: string, name: string) {
  if (!db) throw new Error("Firebase is not configured.");
  return collection(db, "users", uid, name);
}

/** A collection at the database root, not scoped under a user — e.g. `tiers`, which is shared across every account. */
export function topLevelCollection(name: string) {
  if (!db) throw new Error("Firebase is not configured.");
  return collection(db, name);
}

/** A collection nested under one course, e.g. users/{uid}/courses/{courseId}/checkpoints. */
export function courseSubcollection(uid: string, courseId: string, name: string) {
  if (!db) throw new Error("Firebase is not configured.");
  return collection(db, "users", uid, "courses", courseId, name);
}

export function paperSubcollection(uid: string, paperId: string, name: string) {
  if (!db) throw new Error("Firebase is not configured.");
  return collection(db, "users", uid, "papers", paperId, name);
}

export function subscribeCollection<T extends { id: string }>(
  uid: string,
  name: string,
  callback: (items: T[]) => void,
  constraints: QueryConstraint[] = [orderBy("createdAt", "desc")]
) {
  if (!db) {
    callback([]);
    return () => undefined;
  }
  const q = query(userCollection(uid, name), ...constraints);
  return onSnapshot(q, (snapshot) => {
    trackRead(snapshot.size);
    callback(snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as T));
  });
}

export function subscribeDoc<T extends { id: string }>(uid: string, name: string, id: string, callback: (item: T | null) => void) {
  if (!db) {
    callback(null);
    return () => undefined;
  }
  return onSnapshot(doc(userCollection(uid, name), id), (snapshot) => {
    trackRead(1);
    callback(snapshot.exists() ? ({ id: snapshot.id, ...snapshot.data() } as T) : null);
  });
}

/** plan/23 §3 — Coach settings. A null in `finalTargets` removes that metric (a merge can't delete a key on its own). */
export async function saveCoachSettings(uid: string, patch: Omit<Partial<CoachSettings>, "finalTargets"> & { finalTargets?: Record<string, number | null> }) {
  trackWrite();
  const { finalTargets, ...rest } = patch;
  const finals = finalTargets ? Object.fromEntries(Object.entries(finalTargets).map(([key, value]) => [key, value === null ? deleteField() : value])) : undefined;
  await setDoc(doc(userCollection(uid, "meta"), SETTINGS_DOC_ID), { coach: { ...withoutUndefined({ ...rest }), ...(finals ? { finalTargets: finals } : {}) }, updatedAt: now() }, { merge: true });
}

/** plan/23 §1.1 — the person sets (or with null clears) one logged session's track. Theirs: never overwritten by a rule. */
export async function setSessionTrack(uid: string, sessionId: string, track: Track | null) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "pomodoroSessions"), sessionId), track ? { track, trackSource: "user" } : { track: deleteField(), trackSource: deleteField() });
}

/**
 * plan/23 §1.1 — a block's track changed: its sessions on that date follow, except ones the person tagged
 * themselves. Matched on slot id AND the block's date (`slotDateKey`): class and routine blocks reuse one id
 * on every date, so the id alone would re-tag every Gym session there has ever been. With `track: null` the
 * sessions fall back to `fallback` (what the block's purpose implies) or lose their track.
 */
export async function retagBlockSessions(uid: string, dateKey: string, slotId: string, track: Track | null, fallback: Track | null = null): Promise<number> {
  const sessions = await fetchCollection<PomodoroSession>(uid, "pomodoroSessions", [where("slotId", "==", slotId)]);
  const target = track ?? fallback;
  const toWrite = sessions.filter((session) => sessionSlotDayKey(session) === dateKey && session.trackSource !== "user" && (session.track ?? null) !== target);
  for (const session of toWrite) {
    trackWrite();
    await updateDoc(doc(userCollection(uid, "pomodoroSessions"), session.id), target ? { track: target, trackSource: "rule" } : { track: deleteField(), trackSource: deleteField() });
  }
  return toWrite.length;
}

/** plan/23 — `weeklyTargets/{weekStart}`: the person's accept / edit / dismiss of a proposal. */
export async function saveWeeklyTargets(uid: string, weekStart: string, patch: Partial<Pick<WeeklyTargets, "rows" | "status" | "acceptedAt" | "dismissedAt">>) {
  trackWrite();
  await setDoc(doc(userCollection(uid, "weeklyTargets"), weekStart), withoutUndefined({ ...patch, updatedAt: now() }), { merge: true });
}

/** One document of a user collection, or null. */
export async function fetchDocData<T extends { id: string }>(uid: string, name: string, id: string): Promise<T | null> {
  if (!db) return null;
  const snapshot = await getDoc(doc(userCollection(uid, name), id));
  trackRead(1);
  return snapshot.exists() ? ({ id: snapshot.id, ...snapshot.data() } as T) : null;
}

export async function fetchCollection<T extends { id: string }>(
  uid: string,
  name: string,
  constraints: QueryConstraint[] = [orderBy("createdAt", "desc")]
): Promise<T[]> {
  if (!db) return [];
  const snapshot = await getDocs(query(userCollection(uid, name), ...constraints));
  trackRead(snapshot.size);
  return snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as T);
}

/** The `users/{uid}` root doc itself (profile + tierId) — distinct from the subcollections everything else lives in. */
export function subscribeUserProfile(uid: string, callback: (profile: UserProfile | null) => void) {
  if (!db) {
    callback(null);
    return () => undefined;
  }
  return onSnapshot(doc(db, "users", uid), (snapshot) => {
    trackRead(1);
    callback(snapshot.exists() ? (snapshot.data() as UserProfile) : null);
  });
}

/**
 * Tiers are few and admin-managed, so subscribing to the whole collection is
 * cheap and simpler than a doc-per-user lookup. Read-only from the client by
 * design — creating, editing, or deleting a tier requires the Admin SDK (see
 * scripts/manage-tiers.mjs today; the admin panel's API routes in Phase 4.5).
 */
/** One-off read of `publicCatalog/current` (plan §7.4) — every published admin template + pack defaults + hidden built-ins, in a single document read. Callers (hooks/use-template-catalog.ts) cache this in memory for the session rather than re-fetching. */
export async function fetchPublicCatalog(): Promise<PublicCatalog | null> {
  if (!db) return null;
  const snapshot = await getDoc(doc(db, "publicCatalog", "current"));
  trackRead(1);
  return snapshot.exists() ? (snapshot.data() as PublicCatalog) : null;
}

export function subscribeTiers(callback: (tiers: Tier[]) => void) {
  if (!db) {
    callback([]);
    return () => undefined;
  }
  return onSnapshot(topLevelCollection("tiers"), (snapshot) => {
    trackRead(snapshot.size);
    callback(snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as Tier));
  });
}

export async function upsertUser(uid: string, profile: { displayName: string; email: string; photoURL?: string }) {
  if (!db) return;
  const ref = doc(db, "users", uid);
  const existing = await getDoc(ref);
  trackRead(1);
  trackWrite();
  await setDoc(
    ref,
    withoutUndefined({
      uid,
      ...profile,
      createdAt: existing.exists() ? existing.data().createdAt : now(),
      updatedAt: now()
    }),
    { merge: true }
  );
}

export async function createTask(uid: string, task: NewTask): Promise<string> {
  const createdAt = now();
  trackWrite();
  const ref = await addDoc(userCollection(uid, "tasks"), withoutUndefined({ ...task, createdAt, updatedAt: createdAt }));
  return ref.id;
}

/** Creates every task in one batch (plan §6.3 — "Add from checklist" applies a whole task pack in one write). */
export async function createTasksBatch(uid: string, tasks: NewTask[]) {
  if (!db || tasks.length === 0) return;
  const batch = writeBatch(db);
  const createdAt = now();
  for (const task of tasks) {
    batch.set(doc(userCollection(uid, "tasks")), withoutUndefined({ ...task, createdAt, updatedAt: createdAt }));
  }
  trackWrite(tasks.length);
  await batch.commit();
}

export async function updateTask(uid: string, id: string, patch: Partial<Task>) {
  // plan/19 §5.1 — the clear-field rules live in lib/patches.ts, shared with the MCP server.
  trackWrite();
  await updateDoc(doc(userCollection(uid, "tasks"), id), taskPatch(patch, deleteField(), now()));
}

/** Called on every completed work-mode focus session linked to a task (components/focus-session-provider.tsx's `finalizeSession`) — an atomic `increment` rather than a read-then-write patch, so two sessions finishing close together can't clobber each other's count. */
export async function incrementTaskCompletedPomodoros(uid: string, id: string) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "tasks"), id), { completedPomodoros: increment(1), updatedAt: now() });
}

export async function deleteTask(uid: string, id: string) {
  trackWrite();
  await deleteDoc(doc(userCollection(uid, "tasks"), id));
}

/** Returns the doc's id, so the end-of-session survey can rate a session that is already logged
 *  instead of holding the session hostage until the survey is answered. `id`, when given, makes the
 *  write idempotent: the focus timer passes its countdown's run id, so two tabs that both saw the
 *  same countdown end write one document, not two. */
export async function savePomodoro(uid: string, session: Omit<PomodoroSession, "id">, id?: string): Promise<string> {
  trackWrite();
  const collectionRef = userCollection(uid, "pomodoroSessions");
  const ref = id ? doc(collectionRef, id) : doc(collectionRef);
  await setDoc(ref, withoutUndefined({ ...session }));
  return ref.id;
}

export async function updatePomodoro(uid: string, id: string, patch: Pick<Partial<PomodoroSession>, "productivityRating" | "comment">) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "pomodoroSessions"), id), withoutUndefined({ ...patch }));
}

/**
 * Writes fields onto the merged `days/{date}` document. Pass dot-path keys
 * (e.g. `"review.focusRating"`, `"session.startedAt"`) to update a nested
 * field without clobbering its siblings.
 *
 * Bug fixed live (plan/14 §12): a dotted key passed to `setDoc(ref, data, {merge: true})` is
 * **not** parsed as a field path by this SDK — it silently creates a literal top-level field
 * whose name contains a dot (verified directly: after `startWorkdaySession`, the `Day` document
 * held sibling fields `"session.startedAt"`, `"session.hydrationCount"` etc., not a nested
 * `session` object), so `day.session?.startedAt` stayed `undefined` forever and "Start day" could
 * never flip to "End day". Only `updateDoc()` actually treats a dotted key as a field path — but
 * it throws if the document doesn't exist yet, so this checks existence first: `updateDoc` on an
 * existing doc (the common case), `setDoc` with the dotted keys expanded into a real nested object
 * (`expandDotPaths`) to create one fresh. Callers still never need to check existence themselves.
 * The create branch keeps `{merge: true}` even though the doc was just observed missing — the
 * `getDoc` above and this write aren't atomic, so something else (the morning-brief cron, another
 * tab, `day-timeline-editor.tsx`'s own `saveDayFields` calls) can create it in between; `merge`
 * makes that a harmless overlap instead of a clobber, and it's required for `deleteField()`
 * (`undoEndWorkdaySession`) to be legal at all on a `setDoc`.
 */
export async function saveDayFields(uid: string, date: string, fields: Record<string, unknown>) {
  const ref = doc(userCollection(uid, "days"), date);
  const payload = withoutUndefined({ updatedAt: now(), ...fields });
  const existing = await getDoc(ref);
  trackRead(1);
  trackWrite();
  if (existing.exists()) {
    await updateDoc(ref, payload);
  } else {
    await setDoc(ref, { date, ...expandDotPaths(payload) }, { merge: true });
  }
}

export async function saveWeeklyReview(uid: string, review: Omit<WeeklyReview, "id" | "updatedAt">) {
  trackWrite();
  await setDoc(doc(userCollection(uid, "weeklyReviews"), review.weekStart), withoutUndefined({ ...review, updatedAt: now() }), {
    merge: true
  });
}

/**
 * plan/14 §5.5 — field writes onto `weeklyReviews/{weekStart}`. Lets `/plan/week`'s Steps 3-5 write
 * `plan` without ever touching `wins`/`missedGoals`/etc. — the `saveWeeklyReview` call above always
 * requires the full review shape, so it's the wrong tool for a plan-only write and would clobber
 * the review text with empty strings if used for one. Top-level `merge: true` genuinely does leave
 * sibling top-level fields alone (verified), so a plain key like `"plan"` or `"wins"` is enough —
 * callers should pass whole nested values (e.g. the complete `plan` object) rather than dot-path
 * keys like `"plan.completedAt"`: those don't nest (see `saveDayFields`'s doc comment for what that
 * actually does), so this uses the same existence-check-then-`updateDoc`-or-`setDoc` fix as a
 * defensive measure in case a dotted key ever reaches this function anyway.
 */
export async function saveWeeklyReviewFields(uid: string, weekStart: string, fields: Record<string, unknown>) {
  const ref = doc(userCollection(uid, "weeklyReviews"), weekStart);
  const payload = withoutUndefined({ weekStart, updatedAt: now(), ...fields });
  const existing = await getDoc(ref);
  trackRead(1);
  trackWrite();
  if (existing.exists()) {
    await updateDoc(ref, payload);
  } else {
    await setDoc(ref, expandDotPaths(payload), { merge: true });
  }
}

export async function createDayTemplate(uid: string, template: NewDayTemplate): Promise<string> {
  const createdAt = now();
  trackWrite();
  const ref = await addDoc(userCollection(uid, "dayTemplates"), withoutUndefined({ ...template, slots: templateBlocks(template.slots), createdAt, updatedAt: createdAt }));
  return ref.id;
}

export async function updateDayTemplate(uid: string, id: string, patch: Partial<DayTemplate>) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "dayTemplates"), id), withoutUndefined({ ...patch, ...(patch.slots ? { slots: templateBlocks(patch.slots) } : {}), updatedAt: now() }));
}

export async function deleteDayTemplate(uid: string, id: string) {
  trackWrite();
  await deleteDoc(doc(userCollection(uid, "dayTemplates"), id));
}

/** Marks `id` as the default template and unsets the flag on every other template, in one batch. */
export async function setDefaultTemplate(uid: string, templates: DayTemplate[], id: string) {
  if (!db) return;
  const batch = writeBatch(db);
  let updates = 0;
  for (const template of templates) {
    if (template.id === id && template.isDefault) continue;
    if (template.id !== id && !template.isDefault) continue;
    batch.update(doc(userCollection(uid, "dayTemplates"), template.id), { isDefault: template.id === id, updatedAt: now() });
    updates += 1;
  }
  if (updates === 0) return;
  trackWrite(updates);
  await batch.commit();
}

export async function duplicateDayTemplate(uid: string, template: DayTemplate) {
  await createDayTemplate(uid, {
    name: `${template.name} copy`,
    description: template.description,
    isDefault: false,
    slots: template.slots.map((slot) => ({ ...slot, id: crypto.randomUUID() }))
  });
}

/**
 * plan/19 §2.4 — the stamp of the last schedule write *this tab* made for each date, by any path (the
 * day editor's autosave, a sitting closing itself in the focus timer, Start day, a released sitting).
 * The day editor's two-tab guard reads it to tell this tab's own writes from another writer's (a second
 * tab, or Claude through the MCP server): its own are adopted quietly, the others raise the conflict.
 */
const ownScheduleStamps = new Map<string, string>();

export function ownScheduleStamp(dateKey: string): string | undefined {
  return ownScheduleStamps.get(dateKey);
}

/** `updatedAt` may be chosen by the caller, so it can know the stamp of its own write before the
 *  snapshot of that write arrives (the day autosave's two-tab guard reads it). */
export async function saveDailySchedule(
  uid: string,
  schedule: Omit<DailySchedule, "id" | "createdAt" | "updatedAt"> & { createdAt?: string },
  updatedAt = now()
) {
  const ref = doc(userCollection(uid, "dailySchedules"), schedule.dateKey);
  const existing = await getDoc(ref);
  trackRead(1);
  trackWrite();
  ownScheduleStamps.set(schedule.dateKey, updatedAt);
  await setDoc(
    ref,
    withoutUndefined({
      ...schedule,
      slots: fitPlannedMinutes(schedule.slots),
      createdAt: existing.exists() ? existing.data().createdAt : schedule.createdAt ?? now(),
      updatedAt
    }),
    { merge: true }
  );
  return { updatedAt };
}

/**
 * plan/21 F1 — Accept on a proposed block: puts it on its day as an ordinary block (the proposal's id
 * becomes the slot id) and marks the proposal accepted, in one transaction, so a second tab or Butler
 * can't accept or withdraw it halfway. A date with no saved plan is built from `fixedSlots` (its
 * classes, commitments, routine), as adding a block on /plan/day would. Returns why it couldn't be
 * accepted, or null. Stamped as this tab's own write, so an open /plan/day adopts it without a conflict.
 */
export async function acceptBlockProposal(uid: string, proposal: BlockProposal, fixedSlots: ScheduleSlot[]): Promise<string | null> {
  if (!db) return "Not connected.";
  const scheduleRef = doc(userCollection(uid, "dailySchedules"), proposal.dateKey);
  const proposalRef = doc(userCollection(uid, "blockProposals"), proposal.id);
  const updatedAt = now();
  const refusal = await runTransaction(db, async (tx) => {
    const [scheduleSnap, proposalSnap] = await Promise.all([tx.get(scheduleRef), tx.get(proposalRef)]);
    trackRead(2);
    const current = proposalSnap.data() as BlockProposal | undefined;
    if (!current) return "That suggestion no longer exists.";
    if (current.status !== "pending") return `It was already ${current.status}.`;
    const base = scheduleSnap.exists() ? ((scheduleSnap.data().slots as ScheduleSlot[] | undefined) ?? []) : fixedSlots;
    if (base.some((slot) => slot.id === current.id)) return "It's already on the day.";
    const slot: ScheduleSlot = { ...current.slot, status: "upcoming", source: current.source === "butler" ? "butler" : undefined };
    const clash = validateSlots([...base, slot]);
    if (clash.length > 0) return `Something else is at that time now (${clash.join(" ")}). Move it first, or dismiss the suggestion.`;
    ownScheduleStamps.set(proposal.dateKey, updatedAt);
    tx.set(
      scheduleRef,
      withoutUndefined({
        dateKey: proposal.dateKey,
        ...(scheduleSnap.exists() && scheduleSnap.data().templateId ? { templateId: scheduleSnap.data().templateId } : {}),
        slots: fitPlannedMinutes(sortedSlots([...base, slot])),
        createdAt: scheduleSnap.exists() ? scheduleSnap.data().createdAt : updatedAt,
        updatedAt
      }),
      { merge: true }
    );
    tx.update(proposalRef, { status: "accepted", decidedAt: updatedAt, updatedAt });
    trackWrite();
    trackWrite();
    return null;
  });
  return refusal;
}

/**
 * Starts the next block now (`lib/early-start.ts`). The offer the person saw is worked out again
 * inside the transaction from the schedule as it is now, so a Butler or Claude write, another tab, or
 * the clock moving on since can't be overwritten: if the same move is no longer on offer, nothing is
 * written and the reason comes back. `openDay` turns the saved slots into the day as the app opens it
 * (classes, routine, commitments), which is what the move is checked against; only the saved doc is
 * written. Returns the moved block, or why it couldn't be moved.
 */
export async function startBlockEarly(
  uid: string,
  dateKey: string,
  want: { nextId: string; currentId?: string; variant: EarlyStartVariant },
  live: { minute: number; sessionsOnDate: Pick<PomodoroSession, "slotId" | "mode" | "minutes">[]; bounds: { maxChunkMinutes: number }; openDay: (saved: ScheduleSlot[]) => ScheduleSlot[] }
): Promise<{ slot: ScheduleSlot } | { refusal: string }> {
  if (!db) return { refusal: "Not connected." };
  const scheduleRef = doc(userCollection(uid, "dailySchedules"), dateKey);
  const updatedAt = now();
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(scheduleRef);
    trackRead(1);
    const saved = snap.exists() ? ((snap.data().slots as ScheduleSlot[] | undefined) ?? []) : [];
    const opened = live.openDay(saved);
    const offer = earlyStartOffer(opened, live.minute, live.sessionsOnDate, live.bounds);
    if (!offer || offer.next.id !== want.nextId || offer.current?.slot.id !== want.currentId) return { refusal: "The plan changed since, so nothing was moved." };
    if (!saved.some((slot) => slot.id === offer.next.id)) return { refusal: "That block isn't on the saved plan." };
    const clash = validateSlots(applyEarlyStart(opened, offer, want.variant));
    if (clash.length > 0) return { refusal: clash.join(" ") };
    const slots = fitPlannedMinutes(sortedSlots(applyEarlyStart(saved, offer, want.variant)));
    ownScheduleStamps.set(dateKey, updatedAt);
    tx.set(scheduleRef, withoutUndefined({ dateKey, slots, updatedAt }), { merge: true });
    trackWrite();
    return { slot: slots.find((slot) => slot.id === offer.next.id)! };
  });
}

/** plan/21 F1 — Dismiss on a proposed block: kept as history, gone from the suggestions. */
export async function declineBlockProposal(uid: string, id: string) {
  const at = now();
  trackWrite();
  await updateDoc(doc(userCollection(uid, "blockProposals"), id), { status: "declined", decidedAt: at, updatedAt: at });
}

export async function createTerm(uid: string, term: NewTerm): Promise<string> {
  const createdAt = now();
  trackWrite();
  const ref = await addDoc(userCollection(uid, "terms"), withoutUndefined({ ...term, createdAt, updatedAt: createdAt }));
  return ref.id;
}

/** Undo of a delete: the term comes back under its own id, so courses pointing at it find it again. */
export async function restoreTerm(uid: string, term: Term) {
  const { id, ...data } = term;
  trackWrite();
  await setDoc(doc(userCollection(uid, "terms"), id), withoutUndefined({ ...data, updatedAt: now() }));
}

export async function updateTerm(uid: string, id: string, patch: Partial<Term>) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "terms"), id), withoutUndefined({ ...patch, updatedAt: now() }));
}

export async function deleteTerm(uid: string, id: string) {
  trackWrite();
  await deleteDoc(doc(userCollection(uid, "terms"), id));
}

export async function createGoal(uid: string, goal: NewGoal) {
  const createdAt = now();
  trackWrite();
  await addDoc(userCollection(uid, "goals"), withoutUndefined({ ...goal, createdAt, updatedAt: createdAt }));
}

export async function updateGoal(uid: string, id: string, patch: Partial<Goal>) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "goals"), id), withoutUndefined({ ...patch, updatedAt: now() }));
}

export async function deleteGoal(uid: string, id: string) {
  trackWrite();
  await deleteDoc(doc(userCollection(uid, "goals"), id));
}

export async function createRecurringTaskTemplate(uid: string, template: NewRecurringTaskTemplate): Promise<string> {
  const createdAt = now();
  trackWrite();
  const ref = await addDoc(userCollection(uid, "recurringTaskTemplates"), withoutUndefined({ ...template, createdAt, updatedAt: createdAt }));
  return ref.id;
}

export async function updateRecurringTaskTemplate(uid: string, id: string, patch: Partial<RecurringTaskTemplate>) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "recurringTaskTemplates"), id), withoutUndefined({ ...patch, updatedAt: now() }));
}

/**
 * `setDoc` at a caller-chosen id instead of `addDoc`'s random one — used only for the one
 * auto-managed revision template per course (`lib/recurring-tasks.ts`'s `revisionTemplateId`), so
 * that two overlapping "create" writes for the same course (two racing "Save" clicks) land on the
 * same document instead of producing duplicates.
 */
export async function setRecurringTaskTemplate(uid: string, id: string, template: NewRecurringTaskTemplate) {
  const createdAt = now();
  trackWrite();
  await setDoc(doc(userCollection(uid, "recurringTaskTemplates"), id), withoutUndefined({ ...template, createdAt, updatedAt: createdAt }));
}

/**
 * Deleting a template also removes the task instances it already generated, so long as they're
 * still open — a deleted series shouldn't leave zombie tasks in the list pointing at a template
 * that no longer exists. Instances the user already completed are left alone; they're history.
 */
export async function deleteRecurringTaskTemplate(uid: string, id: string) {
  if (!db) return;
  // Equality-only filter (no composite index needed) — "done" ones are filtered out client-side
  // before deleting, same trick used below in deleteCourse.
  const instances = await getDocs(query(userCollection(uid, "tasks"), where("seriesId", "==", id)));
  trackRead(instances.size);
  const openInstances = instances.docs.filter((item) => item.data().status !== "done");
  const batch = writeBatch(db);
  openInstances.forEach((item) => batch.delete(item.ref));
  batch.delete(doc(userCollection(uid, "recurringTaskTemplates"), id));
  trackWrite(openInstances.length + 1);
  await batch.commit();
}

/**
 * Appends one Accept-ed rollup slot into a date's DailySchedule, creating the
 * schedule from the default (or break) template first if that date has no
 * schedule yet — the same "ensure a schedule exists" logic Start Day already
 * uses (components/workday-session-provider.tsx), duplicated here in
 * miniature since a proposed slot can target a day the user hasn't started yet.
 */
export async function appendProposedSlotToSchedule(
  uid: string,
  dateKey: string,
  proposed: ProposedSlot,
  fallbackTemplateSlots: ScheduleSlot[]
) {
  const ref = doc(userCollection(uid, "dailySchedules"), dateKey);
  const existing = await getDoc(ref);
  trackRead(1);
  const baseSlots = existing.exists() ? ((existing.data().slots as ScheduleSlot[] | undefined) ?? []) : fallbackTemplateSlots;
  const newSlot: ScheduleSlot = {
    id: crypto.randomUUID(),
    title: proposed.title,
    type: proposed.type,
    startTime: proposed.startTime,
    endTime: proposed.endTime,
    status: "upcoming"
  };
  trackWrite();
  const updatedAt = now();
  ownScheduleStamps.set(dateKey, updatedAt);
  await setDoc(
    ref,
    withoutUndefined({
      dateKey,
      slots: [...baseSlots, newSlot],
      createdAt: existing.exists() ? existing.data().createdAt : updatedAt,
      updatedAt
    }),
    { merge: true }
  );
}

export async function createCourse(uid: string, course: NewCourse): Promise<string> {
  const createdAt = now();
  trackWrite();
  const ref = await addDoc(userCollection(uid, "courses"), withoutUndefined({ ...course, createdAt, updatedAt: createdAt }));
  return ref.id;
}

export async function updateCourse(uid: string, id: string, patch: Partial<Course>) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "courses"), id), withoutUndefined({ ...patch, updatedAt: now() }));
}

/**
 * Deletes a course and cascades to its nested checkpoints/classLogs (topics are kept — they
 * outlive the course) plus its recurringTaskTemplates (plan `10.FocusOS-v2-Connected-Flow-Plan.md`
 * §7's "flip templates off with their course" — those aren't a subcollection, so they need their
 * own query, not just a subcollection delete), plus any still-open task instances those templates
 * already generated — same "don't leave zombie tasks behind" rule as deleteRecurringTaskTemplate.
 * Ordinary hand-created tasks that merely reference the course (no seriesId) are left alone.
 */
export async function deleteCourse(uid: string, id: string) {
  if (!db) return;
  const [checkpoints, classLogs, templates, courseTasks] = await Promise.all([
    getDocs(courseSubcollection(uid, id, "checkpoints")),
    getDocs(courseSubcollection(uid, id, "classLogs")),
    getDocs(query(userCollection(uid, "recurringTaskTemplates"), where("courseId", "==", id))),
    getDocs(query(userCollection(uid, "tasks"), where("courseId", "==", id)))
  ]);
  const openInstances = courseTasks.docs.filter((item) => item.data().seriesId && item.data().status !== "done");
  trackRead(checkpoints.size + classLogs.size + templates.size + courseTasks.size);
  const batch = writeBatch(db);
  checkpoints.docs.forEach((item) => batch.delete(item.ref));
  classLogs.docs.forEach((item) => batch.delete(item.ref));
  templates.docs.forEach((item) => batch.delete(item.ref));
  openInstances.forEach((item) => batch.delete(item.ref));
  batch.delete(doc(userCollection(uid, "courses"), id));
  trackWrite(checkpoints.size + classLogs.size + templates.size + openInstances.length + 1);
  await batch.commit();
}

export function subscribeCourseCheckpoints(uid: string, courseId: string, callback: (items: Checkpoint[]) => void) {
  if (!db) {
    callback([]);
    return () => undefined;
  }
  const q = query(courseSubcollection(uid, courseId, "checkpoints"), orderBy("dueAt", "asc"));
  return onSnapshot(q, (snapshot) => {
    trackRead(snapshot.size);
    callback(snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as Checkpoint));
  });
}

export async function fetchCourseCheckpoints(uid: string, courseId: string): Promise<Checkpoint[]> {
  if (!db) return [];
  const snapshot = await getDocs(query(courseSubcollection(uid, courseId, "checkpoints"), orderBy("dueAt", "asc")));
  trackRead(snapshot.size);
  return snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as Checkpoint);
}

export async function createCheckpoint(uid: string, courseId: string, checkpoint: NewCheckpoint) {
  const createdAt = now();
  trackWrite();
  await addDoc(courseSubcollection(uid, courseId, "checkpoints"), withoutUndefined({ ...checkpoint, createdAt, updatedAt: createdAt }));
}

export async function updateCheckpoint(uid: string, courseId: string, id: string, patch: Partial<Checkpoint>) {
  trackWrite();
  await updateDoc(doc(courseSubcollection(uid, courseId, "checkpoints"), id), withoutUndefined({ ...patch, updatedAt: now() }));
}

export async function deleteCheckpoint(uid: string, courseId: string, id: string) {
  trackWrite();
  await deleteDoc(doc(courseSubcollection(uid, courseId, "checkpoints"), id));
}

export function subscribeCourseClassLogs(uid: string, courseId: string, callback: (items: ClassLog[]) => void) {
  if (!db) {
    callback([]);
    return () => undefined;
  }
  const q = query(courseSubcollection(uid, courseId, "classLogs"), orderBy("date", "desc"));
  return onSnapshot(q, (snapshot) => {
    trackRead(snapshot.size);
    callback(snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as ClassLog));
  });
}

/** Class logs are keyed by date, one per course per day — re-logging the same day overwrites it. */
export async function saveClassLog(uid: string, courseId: string, log: NewClassLog) {
  trackWrite();
  await setDoc(doc(courseSubcollection(uid, courseId, "classLogs"), log.date), withoutUndefined({ ...log, updatedAt: now() }), {
    merge: true
  });
}

export async function fetchCourseClassLogs(uid: string, courseId: string): Promise<ClassLog[]> {
  if (!db) return [];
  const snapshot = await getDocs(query(courseSubcollection(uid, courseId, "classLogs"), orderBy("date", "desc")));
  trackRead(snapshot.size);
  return snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as ClassLog);
}

export async function fetchCourseTopics(uid: string, courseId: string): Promise<Topic[]> {
  return fetchCollection<Topic>(uid, "topics", [where("courseId", "==", courseId)]);
}

export function subscribeCourseTopics(uid: string, courseId: string, callback: (items: Topic[]) => void) {
  return subscribeCollection<Topic>(uid, "topics", callback, [where("courseId", "==", courseId)]);
}

export async function createTopic(uid: string, topic: NewTopic): Promise<string> {
  const createdAt = now();
  trackWrite();
  const ref = await addDoc(userCollection(uid, "topics"), withoutUndefined({ ...topic, createdAt, updatedAt: createdAt }));
  return ref.id;
}

export async function updateTopic(uid: string, id: string, patch: Partial<Topic>) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "topics"), id), withoutUndefined({ ...patch, updatedAt: now() }));
}

export async function createRevisionItem(uid: string, item: NewRevisionItem): Promise<string> {
  const createdAt = now();
  trackWrite();
  const ref = await addDoc(userCollection(uid, "revisionItems"), withoutUndefined({ ...item, createdAt, updatedAt: createdAt }));
  return ref.id;
}

export async function updateRevisionItem(uid: string, id: string, patch: Partial<RevisionItem>) {
  const payload: Record<string, unknown> = withoutUndefined({ ...patch, updatedAt: now() });
  if ("retiredAt" in patch && patch.retiredAt === undefined) payload.retiredAt = deleteField();
  trackWrite();
  await updateDoc(doc(userCollection(uid, "revisionItems"), id), payload);
}

/** Every due, non-suspended revision item — bounded by the caller's daily cap after fetch, per the review queue design. */
export function subscribeDueRevisionItems(uid: string, todayKey: string, callback: (items: RevisionItem[]) => void) {
  return subscribeCollection<RevisionItem>(uid, "revisionItems", callback, [
    where("suspended", "==", false),
    where("dueDate", "<=", todayKey),
    orderBy("dueDate", "asc")
  ]);
}

/** Returns the new paper's id — the reading picker starts a sitting on a paper it has just captured. */
export async function createPaper(uid: string, paper: NewPaper): Promise<string> {
  const createdAt = now();
  trackWrite();
  const ref = await addDoc(userCollection(uid, "papers"), withoutUndefined({ progress: 0, groupIds: [], ...paper, createdAt, updatedAt: createdAt }));
  return ref.id;
}

export async function updatePaper(uid: string, id: string, patch: Partial<Paper>) {
  // plan/19 §5.1 — the clear-field rules and the attached-PDF invalidation live in lib/patches.ts,
  // shared with the MCP server.
  trackWrite();
  await updateDoc(doc(userCollection(uid, "papers"), id), paperPatch(patch, deleteField(), now()));
}

/** Deletes a paper's notes/annotations subcollections along with the paper itself. Does not touch an attached file — see lib/files-client.ts's deletePaperFile, which needs a server route since Blob deletion requires the write token. */
export async function deletePaper(uid: string, id: string) {
  if (!db) return;
  const [notes, annotations] = await Promise.all([getDocs(paperSubcollection(uid, id, "notes")), getDocs(paperSubcollection(uid, id, "annotations"))]);
  trackRead(notes.size + annotations.size);
  const batch = writeBatch(db);
  notes.docs.forEach((item) => batch.delete(item.ref));
  annotations.docs.forEach((item) => batch.delete(item.ref));
  batch.delete(doc(userCollection(uid, "papers"), id));
  trackWrite(notes.size + annotations.size + 1);
  await batch.commit();
}

export function subscribePaperNotes(uid: string, paperId: string, callback: (notes: PaperNote[]) => void) {
  if (!db) {
    callback([]);
    return () => undefined;
  }
  const q = query(paperSubcollection(uid, paperId, "notes"), orderBy("createdAt", "desc"));
  return onSnapshot(q, (snapshot) => {
    trackRead(snapshot.size);
    callback(snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as PaperNote));
  });
}

export async function createPaperNote(uid: string, paperId: string, note: NewPaperNote) {
  trackWrite();
  await addDoc(paperSubcollection(uid, paperId, "notes"), withoutUndefined({ ...note, createdAt: now() }));
}

export async function deletePaperNote(uid: string, paperId: string, noteId: string) {
  trackWrite();
  await deleteDoc(doc(paperSubcollection(uid, paperId, "notes"), noteId));
}

export function subscribeAnnotations(uid: string, paperId: string, callback: (annotations: Annotation[]) => void) {
  if (!db) {
    callback([]);
    return () => undefined;
  }
  const q = query(paperSubcollection(uid, paperId, "annotations"), orderBy("createdAt", "asc"));
  return onSnapshot(q, (snapshot) => {
    trackRead(snapshot.size);
    callback(snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as Annotation));
  });
}

export async function createAnnotation(uid: string, paperId: string, annotation: NewAnnotation) {
  trackWrite();
  await addDoc(paperSubcollection(uid, paperId, "annotations"), withoutUndefined({ ...annotation, createdAt: now() }));
}

/** One batched write for a whole page of AI-matched highlights, rather than N individual addDoc calls. */
export async function createAnnotationsBatch(uid: string, paperId: string, annotations: NewAnnotation[]) {
  if (!db || annotations.length === 0) return;
  const batch = writeBatch(db);
  annotations.forEach((annotation) => {
    batch.set(doc(paperSubcollection(uid, paperId, "annotations")), withoutUndefined({ ...annotation, createdAt: now() }));
  });
  trackWrite(annotations.length);
  await batch.commit();
}

export async function updateAnnotation(uid: string, paperId: string, annotationId: string, patch: Partial<Annotation>) {
  trackWrite();
  await updateDoc(doc(paperSubcollection(uid, paperId, "annotations"), annotationId), withoutUndefined({ ...patch }));
}

export async function deleteAnnotation(uid: string, paperId: string, annotationId: string) {
  trackWrite();
  await deleteDoc(doc(paperSubcollection(uid, paperId, "annotations"), annotationId));
}

export async function createPaperGroup(uid: string, group: NewPaperGroup) {
  const createdAt = now();
  trackWrite();
  const ref = await addDoc(userCollection(uid, "paperGroups"), withoutUndefined({ ...group, createdAt, updatedAt: createdAt }));
  return ref.id;
}

export async function updatePaperGroup(uid: string, id: string, patch: Partial<PaperGroup>) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "paperGroups"), id), withoutUndefined({ ...patch, updatedAt: now() }));
}

export async function deletePaperGroup(uid: string, id: string) {
  trackWrite();
  await deleteDoc(doc(userCollection(uid, "paperGroups"), id));
}

export async function createFileRef(uid: string, file: NewFileRef): Promise<string> {
  trackWrite();
  const ref = await addDoc(userCollection(uid, "files"), withoutUndefined({ ...file }));
  return ref.id;
}

export async function deleteFileRef(uid: string, id: string) {
  trackWrite();
  await deleteDoc(doc(userCollection(uid, "files"), id));
}

const BLOB_USAGE_DOC_ID = "blobUsage";

/** Cumulative account-wide blob byte total, separate from the monthly read/write counters — checked against the 800 MB soft cap. */
export async function adjustBlobUsage(uid: string, deltaBytes: number) {
  if (!db) return;
  trackWrite();
  await setDoc(doc(userCollection(uid, "meta"), BLOB_USAGE_DOC_ID), { totalBytes: increment(deltaBytes) }, { merge: true });
}

export function subscribeBlobUsage(uid: string, callback: (totalBytes: number) => void) {
  return subscribeDoc<{ id: string; totalBytes?: number }>(uid, "meta", BLOB_USAGE_DOC_ID, (item) => callback(item?.totalBytes ?? 0));
}

export async function startWorkdaySession(uid: string, date: string) {
  await saveDayFields(uid, date, { "session.startedAt": now(), "session.hydrationCount": 0, "session.breaksTaken": 0 });
}

export async function endWorkdaySession(uid: string, date: string) {
  await saveDayFields(uid, date, { "session.endedAt": now() });
}

/** F11 (plan §11.2) — the 10-second "Undo" toast's action: clears `session.endedAt` so the day reads active again, without touching whatever the evening rollup already generated. */
export async function undoEndWorkdaySession(uid: string, date: string) {
  await saveDayFields(uid, date, { "session.endedAt": deleteField() });
}

/** plan/15 §5.1 — marks `date` (past or future) as a day off, in advance or reported after the
 *  fact (`reason` is optional either way; only `markedAt` distinguishes the two for display). Goes
 *  through `saveDayFields` (itself a plain, non-dotted key here — `dayOff` is written as one whole
 *  nested object, not a dot-path, so this doesn't depend on that helper's dot-path branch at all). */
export async function setDayOff(uid: string, date: string, reason?: string) {
  await saveDayFields(uid, date, { dayOff: { reason, markedAt: now() } });
}

export async function clearDayOff(uid: string, date: string) {
  await saveDayFields(uid, date, { dayOff: deleteField() });
}

export async function recordHydration(uid: string, date: string, hydrationCount: number) {
  await saveDayFields(uid, date, { "session.hydrationCount": hydrationCount, "session.lastHydrationAt": now() });
}

export async function recordBreak(uid: string, date: string, breaksTaken: number) {
  await saveDayFields(uid, date, { "session.breaksTaken": breaksTaken, "session.lastBreakPromptAt": now() });
}

/** plan/18 §6 D2 — "Skip" on a reminder: restarts its interval for every open tab without counting
 *  it. Only `WorkdaySessionProvider` reads these two timestamps, so no displayed number changes. */
export async function snoozeReminder(uid: string, date: string, kind: "hydration" | "break") {
  await saveDayFields(uid, date, kind === "hydration" ? { "session.lastHydrationAt": now() } : { "session.lastBreakPromptAt": now() });
}

export async function saveAiInsight(uid: string, insight: Omit<AiInsight, "id">) {
  trackWrite();
  await setDoc(doc(userCollection(uid, "aiInsights"), insight.date), withoutUndefined({ ...insight }), { merge: true });
}

const SETTINGS_DOC_ID = "settings";

export async function saveUserSettings(uid: string, patch: Partial<Omit<UserSettings, "updatedAt">>) {
  const payload: Record<string, unknown> = withoutUndefined({ ...patch, updatedAt: now() });
  if ("breakTemplateId" in patch && patch.breakTemplateId === undefined) payload.breakTemplateId = deleteField();
  // "Reset to pack defaults" (plan §9.1's custom-selection model) clears the override by passing
  // `enabledModules: undefined` — under merge:true that's normally a no-op (the key is just
  // omitted), the same bug class `setPackDefaultTemplate` had to work around in U2.
  if ("enabledModules" in patch && patch.enabledModules === undefined) payload.enabledModules = deleteField();
  if ("modulesOff" in patch && patch.modulesOff === undefined) payload.modulesOff = deleteField();
  // Undoing a catch-up clear removes the date, so every day counts again.
  if ("catchUpClearedOn" in patch && patch.catchUpClearedOn === undefined) payload.catchUpClearedOn = deleteField();
  // Clearing the day shape goes back to "work anywhere in the working window".
  if ("dayShape" in patch && patch.dayShape === undefined) payload.dayShape = deleteField();
  // plan/17 — `merge: true` deep-merges maps, so clearing the reading habit's preferred days or time
  // of day would otherwise leave the old value in place. Cleared optional keys are deleted explicitly.
  if (patch.readingHabit) {
    const habit = patch.readingHabit;
    payload.readingHabit = {
      ...(withoutUndefined(habit as unknown as Record<string, unknown>)),
      ...(habit.preferredDays?.length ? {} : { preferredDays: deleteField() }),
      ...(habit.timeOfDay ? {} : { timeOfDay: deleteField() }),
      ...("sources" in habit && !habit.sources ? { sources: deleteField() } : {})
    };
  }
  trackWrite();
  await setDoc(doc(userCollection(uid, "meta"), SETTINGS_DOC_ID), payload, { merge: true });
}

export function subscribeUserSettings(uid: string, callback: (settings: UserSettings | null) => void) {
  return subscribeDoc<UserSettings & { id: string }>(uid, "meta", SETTINGS_DOC_ID, callback);
}

const GOOGLE_CALENDAR_CONNECTION_DOC_ID = "googleCalendar";

/** plan/11.FocusOS-v2-Google-Calendar-Sync-Plan.md §4.2 — the non-secret connection-status doc, at
 * users/{uid}/integrations/googleCalendar. The refresh token itself is never reachable through this
 * file or any client-readable path — see lib/google-calendar-admin.ts. */
export function subscribeGoogleCalendarConnection(uid: string, callback: (connection: (GoogleCalendarConnection & { id: string }) | null) => void) {
  return subscribeDoc<GoogleCalendarConnection & { id: string }>(uid, "integrations", GOOGLE_CALENDAR_CONNECTION_DOC_ID, callback);
}

/** Client-settable preferences only — `connected`/`googleAccountEmail`/`focusOsCalendarId` are
 * written exclusively by the server-side connect/disconnect routes (Admin SDK), never through here. */
export async function saveGoogleCalendarConnectionPrefs(
  uid: string,
  patch: Partial<Pick<GoogleCalendarConnection, "pushEnabled" | "importCalendarIds" | "pullEnabled">>
) {
  trackWrite();
  await setDoc(doc(userCollection(uid, "integrations"), GOOGLE_CALENDAR_CONNECTION_DOC_ID), withoutUndefined({ ...patch, updatedAt: now() }), {
    merge: true
  });
}

export async function resolveAlert(uid: string, id: string) {
  trackWrite();
  await setDoc(doc(userCollection(uid, "alerts"), id), { resolvedAt: now(), updatedAt: now() }, { merge: true });
}

export function subscribeAiJob(uid: string, id: string, callback: (job: AiJob | null) => void) {
  return subscribeDoc<AiJob>(uid, "aiJobs", id, callback);
}

export const q = { where, orderBy };

export function mapDoc<T>(id: string, data: DocumentData) {
  return { id, ...data } as T;
}


// ---- plan/23 P2: Guide meetings ----

/** Puts a block on a date (the person's own write, so the autosave's two-tab guard recognises it). `fallbackSlots` is the day as the app opens it, used only when the date was never saved. */
export async function placeSlotOnDay(uid: string, dateKey: string, slot: ScheduleSlot, fallbackSlots: ScheduleSlot[]) {
  const ref = doc(userCollection(uid, "dailySchedules"), dateKey);
  const existing = await getDoc(ref);
  trackRead(1);
  const base = existing.exists() ? ((existing.data().slots as ScheduleSlot[] | undefined) ?? []) : fallbackSlots;
  const slots = sortedSlots([...base, slot]);
  const errors = validateSlots(slots);
  if (errors.length > 0) throw new Error(errors.join(" "));
  const updatedAt = now();
  ownScheduleStamps.set(dateKey, updatedAt);
  trackWrite();
  await setDoc(ref, withoutUndefined({ dateKey, slots, createdAt: existing.exists() ? existing.data().createdAt : updatedAt, updatedAt }), { merge: true });
}

/** Rewrites one block of a saved day (e.g. a meeting block's mirrored agenda). A date never saved has nothing to mirror to. */
export async function patchSlotOnDay(uid: string, dateKey: string, slotId: string, change: (slot: ScheduleSlot) => ScheduleSlot): Promise<boolean> {
  const ref = doc(userCollection(uid, "dailySchedules"), dateKey);
  const existing = await getDoc(ref);
  trackRead(1);
  const slots = existing.exists() ? ((existing.data().slots as ScheduleSlot[] | undefined) ?? []) : [];
  if (!slots.some((slot) => slot.id === slotId)) return false;
  const updatedAt = now();
  ownScheduleStamps.set(dateKey, updatedAt);
  trackWrite();
  await updateDoc(ref, { slots: slots.map((slot) => (slot.id === slotId ? change(slot) : slot)), updatedAt });
  return true;
}

export async function createMeeting(uid: string, meeting: Omit<Meeting, "id" | "createdAt" | "updatedAt">): Promise<string> {
  trackWrite();
  const ref = await addDoc(userCollection(uid, "meetings"), withoutUndefined(meetingDoc(meeting, now())));
  return ref.id;
}

/** Saves a meeting and keeps its block's agenda/action items in step (the document is the source). */
export async function updateMeeting(uid: string, meeting: Meeting, patch: Partial<Omit<Meeting, "id">>) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "meetings"), meeting.id), withoutUndefined({ ...patch, updatedAt: now() }));
  const next = { ...meeting, ...patch };
  if ((patch.agenda || patch.actionItems) && next.date && next.slotId) {
    await patchSlotOnDay(uid, next.date, next.slotId, (slot) => ({ ...slot, meeting: blockMirror(next, slot.meeting) })).catch(() => false);
  }
}

export async function deleteMeeting(uid: string, id: string) {
  trackWrite();
  await deleteDoc(doc(userCollection(uid, "meetings"), id));
}

export async function createFeedbackItem(uid: string, item: Pick<FeedbackItem, "meetingId" | "text" | "kind"> & Partial<FeedbackItem>): Promise<string> {
  const at = now();
  trackWrite();
  const ref = await addDoc(
    userCollection(uid, "feedbackItems"),
    withoutUndefined({ from: "guide", status: "open", dueDate: null, linkedTaskIds: [], linkedGoalId: null, linkedPaperId: null, linkedCodebaseId: null, evidence: [], source: "user", confirmed: true, proposedStatus: null, ...item, createdAt: at, updatedAt: at })
  );
  return ref.id;
}

export async function updateFeedbackItem(uid: string, id: string, patch: Partial<Omit<FeedbackItem, "id">>) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "feedbackItems"), id), withoutUndefined({ ...patch, ...(patch.status === "addressed" ? { addressedAt: now() } : {}), updatedAt: now() }));
}

export async function deleteFeedbackItem(uid: string, id: string) {
  trackWrite();
  await deleteDoc(doc(userCollection(uid, "feedbackItems"), id));
}

/** The first-enable backfill (spec §4.4): deterministic ids, so a second run changes nothing. Returns how many it created. */
export async function backfillGuideMeetings(uid: string, planned: PlannedMeeting[]): Promise<number> {
  let created = 0;
  for (const meeting of planned) {
    const ref = doc(userCollection(uid, "meetings"), meeting.id);
    const existing = await getDoc(ref);
    trackRead(1);
    if (existing.exists()) continue;
    trackWrite();
    await setDoc(ref, withoutUndefined(meetingDoc(meeting, now())));
    created += 1;
  }
  return created;
}

/** What the guide backfill reads: every session whose label starts "Meet" (a prefix range, so no index) and the tasks. */
export async function fetchGuideBackfillInputs(uid: string): Promise<{ sessions: PomodoroSession[]; tasks: Task[] }> {
  const [sessions, tasks] = await Promise.all([
    getDocs(query(userCollection(uid, "pomodoroSessions"), where("label", ">=", "Meet"), where("label", "<", "Meeu"))),
    getDocs(userCollection(uid, "tasks"))
  ]);
  trackRead(sessions.size + tasks.size);
  return { sessions: sessions.docs.map((item) => ({ id: item.id, ...item.data() }) as PomodoroSession), tasks: tasks.docs.map((item) => ({ id: item.id, ...item.data() }) as Task) };
}

// ---- plan/23 P3: check-in and weigh-in ----

/** The morning check-in on `days/{date}.checkin`; fields left out are kept. */
export async function saveCheckin(uid: string, date: string, checkin: Omit<Checkin, "source">) {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(checkin)) if (value !== undefined) fields[`checkin.${key}`] = value;
  fields["checkin.source"] = "user";
  await saveDayFields(uid, date, fields);
}

/** A weigh-in entered by hand. OpenGym stays the source of truth: its next sync replaces this day's reading. */
export async function saveManualWeighIn(uid: string, date: string, weightKg: number) {
  trackWrite();
  await setDoc(doc(userCollection(uid, "bodyMetrics"), date), { date, weightKg, source: "manual", syncedAt: now() });
}

// ---- plan/23 P4: code reading ----

export async function createCodebase(uid: string, input: Pick<Codebase, "name"> & Partial<Pick<Codebase, "repoUrl" | "ref" | "goal">>): Promise<string> {
  const at = now();
  trackWrite();
  const ref = await addDoc(userCollection(uid, "codebases"), withoutUndefined({ ...input, name: input.name.trim(), linkedPaperIds: [], status: "to_read", createdBy: "user", createdAt: at, updatedAt: at }));
  return ref.id;
}

export async function updateCodebase(uid: string, id: string, patch: Partial<Omit<Codebase, "id">>) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "codebases"), id), withoutUndefined({ ...patch, updatedAt: now() }));
}

export async function deleteCodebase(uid: string, id: string) {
  if (!db) return;
  // The subcollections go with it: a module or note with no codebase is unreachable.
  const [modules, notes] = await Promise.all([getDocs(collection(doc(userCollection(uid, "codebases"), id), "modules")), getDocs(collection(doc(userCollection(uid, "codebases"), id), "codeNotes"))]);
  const batch = writeBatch(db);
  for (const item of [...modules.docs, ...notes.docs]) batch.delete(item.ref);
  batch.delete(doc(userCollection(uid, "codebases"), id));
  trackWrite(modules.size + notes.size + 1);
  await batch.commit();
}

export async function addCodeModule(uid: string, codebaseId: string, input: Pick<CodeModule, "path"> & Partial<Pick<CodeModule, "symbol" | "question">>): Promise<string> {
  const at = now();
  trackWrite();
  const ref = await addDoc(collection(doc(userCollection(uid, "codebases"), codebaseId), "modules"), withoutUndefined({ ...input, path: input.path.trim(), status: "to_read", createdBy: "user", createdAt: at, updatedAt: at }));
  return ref.id;
}

export async function updateCodeModule(uid: string, codebaseId: string, moduleId: string, patch: Partial<Omit<CodeModule, "id">>) {
  trackWrite();
  await updateDoc(doc(collection(doc(userCollection(uid, "codebases"), codebaseId), "modules"), moduleId), withoutUndefined({ ...patch, updatedAt: now() }));
}

export async function addCodeNote(uid: string, codebaseId: string, note: Pick<CodeNote, "kind" | "body"> & Partial<Pick<CodeNote, "moduleId" | "lineRef" | "permalink" | "sessionId">>): Promise<string> {
  trackWrite();
  const ref = await addDoc(collection(doc(userCollection(uid, "codebases"), codebaseId), "codeNotes"), withoutUndefined({ ...note, body: note.body.trim(), author: "user", createdAt: now() }));
  return ref.id;
}

/** What a session or task produced (spec §5). A session's one-line finding is kept on the session as well as a finding note. */
export async function setSessionOutcome(uid: string, sessionId: string, outcome: SessionOutcome | null) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "pomodoroSessions"), sessionId), { outcome: outcome ?? deleteField() });
}

export async function setTaskArtifact(uid: string, taskId: string, artifact: SessionOutcome | null) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "tasks"), taskId), { artifact: artifact ?? deleteField(), updatedAt: now() });
}

export async function setSessionFinding(uid: string, sessionId: string, finding: string) {
  trackWrite();
  await updateDoc(doc(userCollection(uid, "pomodoroSessions"), sessionId), { finding });
}
