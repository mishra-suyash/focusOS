#!/usr/bin/env tsx
/**
 * plan/23 §1.1 / §12.1 — one-off, idempotent backfill of `track` on logged sessions and on blocks.
 *
 *   npx tsx --env-file=.env.local --tsconfig tsconfig.json scripts/backfill-track.ts --email=<account>            # dry run
 *   npx tsx --env-file=.env.local --tsconfig tsconfig.json scripts/backfill-track.ts --email=<account> --write    # apply
 *
 * Dry run is the default: it prints the counts per rule and writes nothing. `--write` first saves a JSON
 * backup of every document it will change to .migration-backups/. Re-running changes nothing: a session or
 * block that already has a track (from a block, a rule, or the person) is never touched, and a
 * `trackSource: "user"` is never overwritten. One account at a time, on purpose.
 *
 * Rules: label starts "IMPL" → impl; "CODE:" → code; paperId → lit; "TDS"/"MAD"/"BS" → degree; "Gym" →
 * fitness; "NGS"/"TA Meeting"/"Meet with" → meeting; courseId → course; else left unclassified.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adminAuth } from "../lib/firebase-admin";
import { userCol } from "../lib/admin-writes";
import { backfillRuleFor, backfillTrackFor, trackContextOf } from "../lib/track";
import type { Course, DailySchedule, PomodoroSession, ScheduleSlot, Term } from "../types";

const args = Object.fromEntries(process.argv.slice(2).map((arg) => { const [key, value] = arg.replace(/^--/, "").split("="); return [key, value ?? true]; }));
const write = Boolean(args.write);

async function main() {
  const email = typeof args.email === "string" ? args.email : null;
  const uidArg = typeof args.uid === "string" ? args.uid : null;
  if (!email && !uidArg) throw new Error("Pass --email=<account> or --uid=<uid>. This script touches one account at a time.");
  const uid = uidArg ?? (await adminAuth().getUserByEmail(email!)).uid;
  console.log(`${write ? "WRITE" : "DRY RUN"} for uid ${uid}${email ? ` (${email})` : ""}\n`);

  // A course in a degree term is degree work: the rule needs the person's courses and terms.
  const [courseSnap, termSnap] = await Promise.all([userCol(uid, "courses").get(), userCol(uid, "terms").get()]);
  const context = trackContextOf({ courses: courseSnap.docs.map((d) => ({ ...(d.data() as Course), id: d.id })), terms: termSnap.docs.map((d) => ({ ...(d.data() as Term), id: d.id })) });

  // ---- sessions ----
  const sessionSnap = await userCol(uid, "pomodoroSessions").get();
  const counts: Record<string, number> = {};
  const minutesByRule: Record<string, number> = {};
  const skipped = { alreadyTracked: 0, none: 0, notWork: 0 };
  const sessionChanges: { id: string; before: Record<string, unknown>; after: Record<string, unknown>; label: string; minutes: number }[] = [];
  for (const doc of sessionSnap.docs) {
    const session = doc.data() as PomodoroSession;
    if (session.mode !== "work") { skipped.notWork += 1; continue; }
    if (session.track || session.trackSource === "user") { skipped.alreadyTracked += 1; continue; }
    const patch = backfillTrackFor(session, context);
    if (!patch) { skipped.none += 1; continue; }
    const rule = backfillRuleFor(session, context);
    counts[rule] = (counts[rule] ?? 0) + 1;
    minutesByRule[rule] = (minutesByRule[rule] ?? 0) + session.minutes;
    sessionChanges.push({ id: doc.id, before: { track: session.track ?? null, trackSource: session.trackSource ?? null }, after: patch, label: session.label, minutes: session.minutes });
  }
  console.log(`Sessions: ${sessionSnap.size} total`);
  console.table(Object.entries(counts).map(([rule, n]) => ({ rule, sessions: n, minutes: minutesByRule[rule] ?? 0 })));
  console.log(`  skipped: ${skipped.alreadyTracked} already tracked, ${skipped.none} matched no rule (left unclassified), ${skipped.notWork} breaks\n`);
  const byTrack: Record<string, number> = {};
  for (const c of sessionChanges) byTrack[(c.after as { track: string }).track] = (byTrack[(c.after as { track: string }).track] ?? 0) + 1;
  console.log("  would set, by track:", byTrack);
  const examples = sessionChanges.slice(0, 12).map((c) => `    ${(c.after as { track: string }).track.padEnd(7)} ${String(c.minutes).padStart(3)} min  ${c.label}`);
  if (examples.length) console.log("  examples:\n" + examples.join("\n"));

  // ---- blocks ----
  const scheduleSnap = await userCol(uid, "dailySchedules").get();
  const blockChanges: { dateKey: string; slots: ScheduleSlot[]; templateId?: string; touched: string[] }[] = [];
  const blockCounts: Record<string, number> = {};
  for (const doc of scheduleSnap.docs) {
    const schedule = doc.data() as DailySchedule;
    let touched: string[] = [];
    const slots = (schedule.slots ?? []).map((slot) => {
      if (slot.track || slot.locked || slot.type === "class" || slot.type === "external") return slot;
      const paperId = slot.objectiveRef?.kind === "paper" ? slot.objectiveRef.id : undefined;
      const patch = backfillTrackFor({ label: slot.title, paperId, courseId: slot.courseId });
      if (!patch) return slot;
      const rule = backfillRuleFor({ label: slot.title, paperId, courseId: slot.courseId });
      // A paper or course objective already implies its track live; only label rules need storing.
      if (rule === "paper" || rule === "course") return slot;
      blockCounts[rule] = (blockCounts[rule] ?? 0) + 1;
      touched = [...touched, slot.id];
      return { ...slot, track: patch.track, trackSource: patch.trackSource };
    });
    if (touched.length) blockChanges.push({ dateKey: doc.id, slots, templateId: schedule.templateId, touched });
  }
  console.log(`\nBlocks: ${scheduleSnap.size} day documents; ${blockChanges.reduce((n, c) => n + c.touched.length, 0)} blocks on ${blockChanges.length} days would get an explicit track (label rules only; paper and course blocks are derived live)`);
  console.table(blockCounts);

  if (!write) {
    console.log("\nDry run: nothing written. Re-run with --write to apply.");
    return;
  }
  const dir = join(process.cwd(), ".migration-backups");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `backfill-track-${uid}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify({ uid, sessions: sessionChanges, blocks: blockChanges.map((c) => ({ dateKey: c.dateKey, touched: c.touched, originalSlots: (scheduleSnap.docs.find((d) => d.id === c.dateKey)!.data() as DailySchedule).slots })) }, null, 2));
  console.log(`\nBackup written: ${file}`);
  for (const change of sessionChanges) await userCol(uid, "pomodoroSessions").doc(change.id).update(change.after);
  // A fresh updatedAt, so a /plan/day tab open on one of these dates raises its conflict instead of autosaving over the change.
  for (const change of blockChanges) await userCol(uid, "dailySchedules").doc(change.dateKey).update({ slots: change.slots, updatedAt: new Date().toISOString() });
  console.log(`Wrote ${sessionChanges.length} sessions and ${blockChanges.length} day documents.`);
}

main().catch((error) => { console.error(error); process.exit(1); });
