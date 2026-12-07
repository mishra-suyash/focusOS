#!/usr/bin/env tsx
/**
 * plan/23 — the MCP side of the Coach and Guide meetings phases, driven in-process against the test
 * account: every spec §8 "Butler cannot" cell has a refusal check here, and the §11 acceptance tests are
 * the first assertions of each phase. The account is restored afterwards.
 *
 *   npx tsx --env-file=.env.local --tsconfig tsconfig.json scripts/verify-coach-mcp.ts p2   (one phase per run)
 */
import { addDaysToKey } from "../lib/dates";
import { check, openHarness, summary } from "./lib/mcp-harness";

// One phase per run, and only the collections that phase writes are snapshotted: every call reads whole
// collections, and a run that does everything can use a large share of a free-tier day's reads.
const phases = new Set(process.argv.slice(2));
const PHASE_COLLECTIONS: Record<string, string[]> = {
  p2: ["meetings", "feedbackItems", "tasks", "pomodoroSessions", "dailySchedules", "meta"],
  p3: ["workouts", "bodyMetrics", "trainingPlan", "days", "dailySchedules"],
  p4: ["codebases", "pomodoroSessions", "tasks", "dailySchedules"],
  p5: ["terms", "courses", "goals", "tasks", "dailySchedules", "days"]
};
if (phases.size !== 1 || ![...phases].every((phase) => phase in PHASE_COLLECTIONS)) {
  console.error("Run one phase at a time: scripts/verify-coach-mcp.ts p2 | p3 | p4 | p5");
  process.exit(2);
}
const COLLECTIONS = PHASE_COLLECTIONS[[...phases][0]];

async function main() {
  const h = await openHarness(COLLECTIONS);
  const { call } = h;
  try {
    const overview = await call("get_overview");
    const today: string = overview.body.now.todayKey;
    if (phases.has("p2")) await p2(h, today);
    if (phases.has("p3")) await (await import("./lib/verify-p3")).p3(h, today);
    if (phases.has("p4")) await (await import("./lib/verify-p4")).p4(h, today);
    if (phases.has("p5")) await (await import("./lib/verify-p5")).p5(h, today);
  } finally {
    await h.restore();
  }
  summary("verify-coach-mcp");
}

type Harness = Awaited<ReturnType<typeof openHarness>>;

async function p2({ call, col }: Harness, today: string) {
  console.log("P2 — Guide meetings");
  // The module is off by default (§11 acceptance).
  const modules = await call("get_modules");
  check("guideMeetings is off by default", modules.body.find((m: { key: string }) => m.key === "guideMeetings")?.enabled === false);
  const offList = await call("list_meetings", { with: "guide" });
  check("list_meetings → module_disabled while off", offList.isError && offList.body.error === "module_disabled" && offList.body.enable === "set_module_enabled", offList.text);
  for (const tool of ["get_meeting", "create_meeting", "update_meeting", "add_feedback", "confirm_feedback", "update_feedback", "list_feedback", "backfill_guide_meetings"]) {
    const r = await call(tool, { id: "x", meetingId: "x", text: "x", kind: "direction", with: "guide", title: "x" });
    check(`${tool} → module_disabled while off`, r.isError && r.body?.error === "module_disabled", r.text);
  }
  const offObjective = await call("add_block", { date: addDaysToKey(today, 40), startTime: "10:00", endTime: "10:30", objective: { kind: "meeting", meetingId: "x" } });
  check("meeting objective rejected while off", offObjective.isError && offObjective.body?.error === "module_disabled", offObjective.text);
  const offFeedback = await call("add_block", { date: addDaysToKey(today, 40), startTime: "10:00", endTime: "10:30", objective: { kind: "feedback", feedbackId: "x" } });
  check("feedback objective rejected while off", offFeedback.isError && offFeedback.body?.error === "module_disabled", offFeedback.text);
  const metric = async (from: string, to: string, keys: string[]) => (await call("get_metrics", { from, to, keys, granularity: "week" })).body.buckets?.[0] as { values: Record<string, number | null>; reasons?: Record<string, string> };
  const offMetrics = await metric(today, today, ["guideMeetings", "feedbackOpen"]);
  check("guide metrics are null with module_disabled while off", offMetrics.values.guideMeetings === null && offMetrics.reasons?.guideMeetings === "module_disabled", offMetrics);

  // Seed what the backfill reads: two "Meet with NGS Sir" sessions and the open TBC task.
  for (const day of ["2026-11-18", "2026-11-25"]) {
    await col("pomodoroSessions").doc(`verify-guide-${day}`).set({ label: "Meet with NGS Sir", category: "research", mode: "work", minutes: 55, completedAt: `${day}T08:30:00.000Z`, dayKey: day, cycle: 1 });
  }
  const tbc = await col("tasks").add({ title: "Meeting with NGS Sir (time TBC, likely afternoon)", status: "todo", priority: "medium", category: "research", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

  const butlerEnable = await call("set_module_enabled", { key: "guideMeetings", enabled: true, as: "butler" });
  check("Butler can't enable guideMeetings unless the person allowed it", butlerEnable.isError, butlerEnable.text);
  const on = await call("set_module_enabled", { key: "guideMeetings", enabled: true });
  check("the person can enable guideMeetings", !on.isError, on.text);

  // Backfill: dry run, real, idempotent.
  const dry = await call("backfill_guide_meetings", { cancelledDates: ["2026-12-02"], dryRun: true });
  check("backfill dry run lists 2 held + 1 cancelled + 1 requested", dry.body.wouldCreate?.length === 4, dry.text);
  check("backfill refuses Butler", (await call("backfill_guide_meetings", { as: "butler" })).isError);
  const real = await call("backfill_guide_meetings", { cancelledDates: ["2026-12-02"] });
  check("backfill creates them", real.body.created?.length === 4, real.text);
  const again = await call("backfill_guide_meetings", { cancelledDates: ["2026-12-02"] });
  check("backfill is idempotent", again.body.created?.length === 0 && again.body.alreadyThere === 4, again.text);
  const list = await call("list_meetings", { with: "guide" });
  const dated = (list.body.meetings as { date?: string; status: string }[]).filter((m) => m.date).map((m) => `${m.date}:${m.status}`).sort();
  check("list_meetings returns 18 Nov, 25 Nov held and 2 Dec cancelled", ["2026-11-18:held", "2026-11-25:held", "2026-12-02:cancelled"].every((x) => dated.includes(x)), dated);
  const requested = (list.body.meetings as { status: string; taskId?: string }[]).find((m) => m.status === "requested");
  check("the TBC task became a requested meeting linked to it", requested?.taskId === tbc.id, requested);
  check("summary: days since the guide = days since 25 Nov", list.body.summary.daysSince !== null && list.body.summary.lastHeld === "2026-11-25", list.body.summary);
  const held = (list.body.meetings as { id: string; date?: string }[]).find((m) => m.date === "2026-11-25")!;

  // add_feedback: Butler's capture is unconfirmed and must quote the source.
  const noSource = await call("add_feedback", { meetingId: held.id, text: "Tighten the related work", kind: "critique", as: "butler" });
  check("Butler feedback without capturedFrom is refused", noSource.isError, noSource.text);
  const paraphrase = await call("add_feedback", { meetingId: held.id, text: "Rewrite related work", kind: "critique", as: "butler", capturedFrom: { date: today, field: "review", exactText: "NGS: tighten the related work section and add two baselines" } });
  check("a paraphrase is refused", paraphrase.isError, paraphrase.text);
  const captured = await call("add_feedback", { meetingId: held.id, text: "tighten the related work section", kind: "critique", as: "butler", capturedFrom: { date: today, field: "review", exactText: "NGS: tighten the related work section and add two baselines" } });
  check("Butler's capture arrives unconfirmed", !captured.isError && captured.body.added.confirmed === false && captured.body.added.source === "butler_capture", captured.text);
  const mine = await call("add_feedback", { meetingId: held.id, text: "Add two baselines", kind: "request", dueDate: addDaysToKey(today, 10) });
  check("the person's feedback is confirmed", mine.body.added?.confirmed === true && mine.body.added?.source === "user", mine.text);
  const capId: string = captured.body.added.id;
  const mineId: string = mine.body.added.id;
  check("Butler can't confirm feedback", (await call("confirm_feedback", { id: capId, as: "butler" })).isError);
  check("Butler can't act on an unconfirmed capture's status", (await call("update_feedback", { id: capId, proposedStatus: "addressed", evidence: [{ type: "task", ref: "x" }], as: "butler" })).isError);
  const confirmed = await call("confirm_feedback", { id: capId, edits: { text: "Tighten the related work section" } });
  check("the person confirms (and may edit) a capture", !confirmed.isError && confirmed.body.confirmed.confirmed === true, confirmed.text);

  // update_feedback: Butler may only propose a status with evidence and link its own tasks.
  check("Butler can't set a status", (await call("update_feedback", { id: mineId, status: "addressed", as: "butler" })).isError);
  check("Butler can't change a kind or other links", (await call("update_feedback", { id: mineId, kind: "direction", as: "butler" })).isError && (await call("update_feedback", { id: mineId, links: { goalId: "g" }, as: "butler" })).isError);
  check("a proposed status needs evidence", (await call("update_feedback", { id: mineId, proposedStatus: "addressed", as: "butler" })).isError);
  const proposed = await call("update_feedback", { id: mineId, proposedStatus: "addressed", evidence: [{ type: "artifact", ref: "results/baselines.csv", note: "two baselines run" }], as: "butler" });
  check("Butler proposes a status with evidence", !proposed.isError && proposed.body.updated.proposedStatus === "addressed" && proposed.body.updated.status === "open", proposed.text);
  const personTask = await col("tasks").add({ title: "Run baselines", status: "todo", priority: "medium", category: "research", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  check("Butler can't link a task it didn't create", (await call("update_feedback", { id: mineId, links: { taskIds: [personTask.id] }, as: "butler" })).isError);
  const butlerTask = await col("tasks").add({ title: "Butler follow-up", status: "todo", priority: "medium", category: "research", source: "butler", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  check("Butler may link its own task", !(await call("update_feedback", { id: mineId, links: { taskIds: [butlerTask.id] }, as: "butler" })).isError);
  const accepted = await call("update_feedback", { id: mineId, status: "addressed" });
  check("the person sets the status; the proposal clears", accepted.body.updated?.status === "addressed" && accepted.body.updated?.proposedStatus === null && Boolean(accepted.body.updated?.addressedAt), accepted.text);
  const openList = await call("list_feedback", { status: "open" });
  check("list_feedback open excludes addressed", !(openList.body.feedback as { id: string }[]).some((f) => f.id === mineId) && (openList.body.feedback as { id: string }[]).some((f) => f.id === capId), openList.text);
  const unconfirmed = await call("add_feedback", { meetingId: held.id, text: "Check the seed", kind: "direction", as: "butler", capturedFrom: { date: today, field: "scratchpad", exactText: "check the seed" } });
  check("list_feedback unconfirmed: true lists captures", (await call("list_feedback", { unconfirmed: true })).body.feedback.some((f: { id: string }) => f.id === unconfirmed.body.added.id));

  // Meetings: Butler's limits.
  const placeholderTimed = await call("create_meeting", { with: "guide", title: "Meeting with NGS", date: addDaysToKey(today, 40), startTime: "11:00", endTime: "12:00", as: "butler" });
  check("Butler can't create a timed meeting", placeholderTimed.isError, placeholderTimed.text);
  const placeholder = await call("create_meeting", { with: "guide", title: "Meeting with NGS (asked)", as: "butler" });
  check("Butler creates a requested placeholder", !placeholder.isError && placeholder.body.created.status === "requested" && placeholder.body.created.createdBy === "butler", placeholder.text);
  const phId: string = placeholder.body.created.id;
  const agendaOk = await call("update_meeting", { id: phId, agenda: ["Results so far", "Baselines"], as: "butler" });
  check("Butler may set the agenda before the meeting starts", !agendaOk.isError && agendaOk.body.updated.agenda.length === 2, agendaOk.text);
  for (const [label, patch] of [["notes", { notes: "x" }], ["status", { status: "held" }], ["action items", { actionItems: [{ text: "x" }] }], ["agendaSentAt", { agendaSentAt: new Date().toISOString() }]] as const) {
    check(`Butler can't set ${label}`, (await call("update_meeting", { id: phId, ...patch, as: "butler" })).isError);
  }
  check("Butler can't change a held meeting's agenda", (await call("update_meeting", { id: held.id, agenda: ["x"], as: "butler" })).isError);

  // A scheduled meeting: block + doc linked both ways; agenda mirrors; prep block links.
  const date = addDaysToKey(today, 40);
  const scheduled = await call("create_meeting", { with: "guide", title: "Meeting with NGS Sir", date, startTime: "15:00", endTime: "16:00", agenda: ["Progress"], calendar: "skip" });
  check("create_meeting with a time places the block", !scheduled.isError && scheduled.body.meeting?.status === "scheduled" && Boolean(scheduled.body.meeting?.slotId), scheduled.text);
  const mid: string = scheduled.body.meeting.id;
  const slotId: string = scheduled.body.meeting.slotId;
  const day = await call("get_day", { date });
  const block = JSON.stringify(day.body).includes(slotId);
  check("the block exists on the day and carries the meeting objective", block && JSON.stringify(day.body).includes(`"kind":"meeting"`), day.text.slice(0, 300));
  const prep = await call("add_block", { date, startTime: "16:15", endTime: "16:40", objective: { kind: "meeting", meetingId: mid }, calendar: "skip" });
  check("a prep block takes the meeting objective (admin)", !prep.isError && prep.body.added?.type === "admin", prep.text);
  const full = await call("get_meeting", { id: mid });
  check("get_meeting lists the meeting block and the prep block", (full.body.blocks as unknown[]).length === 2, full.text.slice(0, 400));
  const viaBlock = await call("update_block", { date, slotId, agenda: ["Progress", "Plan for January"], calendar: "skip" });
  check("update_block agenda follows into the meeting document", !viaBlock.isError && (await call("get_meeting", { id: mid })).body.agenda?.length === 2, viaBlock.text);
  const viaDoc = await call("update_meeting", { id: mid, agenda: ["Only this"], actionItems: [{ text: "Send the draft", createTask: true }] });
  const mirrored = await call("get_day", { date });
  check("update_meeting agenda mirrors onto the block", !viaDoc.isError && JSON.stringify(mirrored.body).includes("Only this"), viaDoc.text);
  check("an action item can become a task", Boolean((await call("get_meeting", { id: mid })).body.tasks?.length), viaDoc.text);
  const heldNow = await call("update_meeting", { id: mid, status: "held", notes: "Went well" });
  check("the person marks it held (heldAt set)", heldNow.body.updated?.status === "held" && Boolean(heldNow.body.updated?.heldAt), heldNow.text);
  const feedbackObjective = await call("add_block", { date: addDaysToKey(today, 41), startTime: "10:00", endTime: "10:50", objective: { kind: "feedback", feedbackId: capId }, calendar: "skip" });
  check("a feedback objective makes an impl block", !feedbackObjective.isError && feedbackObjective.body.added?.track === "impl", feedbackObjective.text);
  const unconfirmedObjective = await call("add_block", { date: addDaysToKey(today, 41), startTime: "12:00", endTime: "12:30", objective: { kind: "feedback", feedbackId: unconfirmed.body.added.id }, calendar: "skip" });
  check("work can't be planned against an unconfirmed capture", unconfirmedObjective.isError, unconfirmedObjective.text);

  // Reads and metrics.
  const wk = await metric("2026-11-23", "2026-11-29", ["guideMeetings", "daysSinceGuide", "feedbackOpen", "feedbackOldestOpenDays"]);
  check("get_metrics: 1 meeting held in the week of 23 Nov (25 Nov)", wk.values.guideMeetings === 1, wk);
  check("get_metrics: feedbackOpen counts the confirmed open item", (await metric(today, today, ["feedbackOpen"])).values.feedbackOpen === 1);
  const prepRead = await call("get_meeting_prep", {});
  check("get_meeting_prep adds openFeedback while the module is on", Array.isArray(prepRead.body.openFeedback) && prepRead.body.openFeedback.length === 1, prepRead.text.slice(0, 300));
  const ov = await call("get_overview");
  check("get_overview.guide is present", ov.body.guide?.feedbackOpen === 1 && ov.body.guide?.next !== undefined, ov.body.guide);
  check("get_coach_week carries the guide summary", (await call("get_coach_week", {})).body.guide?.feedbackOpen === 1);

  // Off again: hidden, not deleted.
  await call("set_module_enabled", { key: "guideMeetings", enabled: false });
  check("switching it off hides the tools again", (await call("list_meetings", {})).body?.error === "module_disabled");
  check("get_overview has no guide while off", (await call("get_overview")).body.guide === undefined);
  await call("set_module_enabled", { key: "guideMeetings", enabled: true });
  check("switching it back on restores everything", (await call("list_meetings", {})).body.meetings.length >= 5);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
