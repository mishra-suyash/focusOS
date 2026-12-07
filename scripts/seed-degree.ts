#!/usr/bin/env tsx
/**
 * plan/23 §12.7 — the degree term, the degree courses, and the existing degree task attached to its course.
 *
 *   npx tsx --env-file=.env.local --tsconfig tsconfig.json scripts/seed-degree.ts --email=<account> --start=2026-07-01 --end=2027-06-30 [--courses="TDS,MAD 2"] [--task="TDS Project P2"] [--write]
 *
 * Dry run is the default. Idempotent: a term, course or task that already matches is left alone, and a
 * `--write` re-run changes nothing. One account at a time; nothing here deletes anything.
 */
import { adminAuth } from "../lib/firebase-admin";
import { userCol } from "../lib/admin-writes";
import type { Course, Task, Term } from "../types";

const args = Object.fromEntries(process.argv.slice(2).map((arg) => { const [key, ...rest] = arg.replace(/^--/, "").split("="); return [key, rest.length ? rest.join("=") : true]; }));
const write = Boolean(args.write);
const dateOk = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

async function main() {
  const email = typeof args.email === "string" ? args.email : null;
  if (!email) throw new Error("Pass --email=<account>. This script touches one account at a time.");
  if (!dateOk(args.start) || !dateOk(args.end)) throw new Error("Pass --start=yyyy-MM-dd and --end=yyyy-MM-dd: the degree term's dates are the person's to state.");
  const uid = (await adminAuth().getUserByEmail(email)).uid;
  const names = (typeof args.courses === "string" ? args.courses : "TDS,MAD 2").split(",").map((name) => name.trim()).filter(Boolean);
  const taskTitle = typeof args.task === "string" ? args.task : "TDS Project P2";
  console.log(`${write ? "WRITE" : "DRY RUN"} for ${email}\n`);

  const now = new Date().toISOString();
  const terms = await userCol(uid, "terms").get();
  let term = terms.docs.map((d) => ({ ...(d.data() as Term), id: d.id })).find((t) => t.kind === "degree");
  if (term) console.log(`Degree term exists: ${term.name} (${term.startDate} → ${term.endDate}); left as it is.`);
  else {
    console.log(`Would create the degree term "Online degree" ${args.start} → ${args.end}.`);
    if (write) {
      const ref = await userCol(uid, "terms").add({ name: "Online degree", kind: "degree", startDate: args.start, endDate: args.end, createdAt: now, updatedAt: now });
      term = { id: ref.id, name: "Online degree", kind: "degree", startDate: args.start as string, endDate: args.end as string, createdAt: now, updatedAt: now };
    }
  }
  const courses = await userCol(uid, "courses").get();
  const existing = courses.docs.map((d) => ({ ...(d.data() as Course), id: d.id }));
  const courseIds: Record<string, string> = {};
  for (const name of names) {
    const have = existing.find((c) => c.name.toLowerCase() === name.toLowerCase() || c.code?.toLowerCase() === name.toLowerCase());
    if (have) {
      courseIds[name] = have.id;
      console.log(`Course "${name}" exists${have.termId === term?.id ? " in the degree term" : have.termId ? " in another term: NOT moved (move it in Settings if it belongs to the degree)" : " with no term: NOT moved"}.`);
      continue;
    }
    console.log(`Would create the course "${name}" in the degree term.`);
    if (write && term) {
      const ref = await userCol(uid, "courses").add({ name, code: name, termId: term.id, status: "active", startDate: term.startDate, endDate: term.endDate, sessions: [], createdAt: now, updatedAt: now });
      courseIds[name] = ref.id;
    }
  }
  const tasks = await userCol(uid, "tasks").get();
  const task = tasks.docs.map((d) => ({ ...(d.data() as Task), id: d.id })).find((t) => t.status !== "done" && t.title.toLowerCase().includes(taskTitle.toLowerCase()));
  if (!task) console.log(`No open task matching "${taskTitle}": nothing to attach.`);
  else {
    const courseId = courseIds[names[0]];
    console.log(`Task "${task.title}" (due ${task.dueDate ?? "no date"}): would set area degree${courseId && !task.courseId ? " and attach it to " + names[0] : ""}.`);
    if (write) await userCol(uid, "tasks").doc(task.id).update({ area: "degree", ...(courseId && !task.courseId ? { courseId } : {}), updatedAt: now });
  }
  if (!write) console.log("\nDry run: nothing written. Re-run with --write to apply.");
}

main().catch((error) => { console.error(error); process.exit(1); });
