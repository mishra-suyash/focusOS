#!/usr/bin/env tsx
/**
 * Pure-function checks for plan/23 P1 (track, metrics, module defaults, weekly targets, Workload exclusion).
 * Same pattern as scripts/verify-butler.ts: no Firestore, no rendering. The MCP tools and the Coach page
 * are checked in-process and in the browser.
 */
import { coachSettingsOf, gradeOf, isMonday, mondayOf, perWeekBaseline, weekProgress } from "../lib/coach";
import { moduleTogglePatch, resolveEnabledModules } from "../lib/features";
import { computeDayScore } from "../lib/gamify";
import { bucketRanges, computeMetrics, type MetricInputs } from "../lib/metrics";
import { isPlannedSitting, plannedWorkOf } from "../lib/planned-work";
import { createSlot } from "../lib/schedule";
import { backfillRuleFor, backfillTrackFor, defaultTrackForSlot, isLoadExcluded, resolveSlotTrack, sessionsToRetag, trackFromLabel } from "../lib/track";
import { energyRatings, matchWorkouts, sleepHoursOf, weight7dMean, weightTrendPerWeek, wakeWithinAnchor } from "../lib/body";
import { codebaseProgress, understoodRefusal } from "../lib/code";
import { adminItems, degreeItems, isAtRisk } from "../lib/degree";
import { actionItemsFromTexts, blockMirror, feedbackAgeDays, guideMetricValues, guideSummary, isOpenFeedback, isStaleFeedback, planGuideBackfill } from "../lib/guide";
import { computeRequiredMinutes } from "../lib/loadindex";
import { routineSlotsForDate } from "../lib/routine";
import { refOutcome, slotRefsWhere } from "../lib/slotrefs";
import { isPlannerMade } from "../lib/weekplan";
import { degreeCourseIds, getActiveTerm, getDegreeTerms, isBreakMode } from "../lib/terms";
import { trackContextOf } from "../lib/track";
import type { Course, FeedbackItem, Meeting, PomodoroSession, ScheduleSlot, Term, Workout } from "../types";

const failures: string[] = [];
function check(label: string, ok: boolean, detail?: string) {
  if (!ok) failures.push(detail ? `${label}: ${detail}` : label);
}

// ---- track: defaults from what a block is for ----
check("paper objective → lit", defaultTrackForSlot({ type: "reading", objectiveRef: { kind: "paper", id: "p" } }) === "lit");
check("readingHabit → lit", defaultTrackForSlot({ type: "reading", objectiveRef: { kind: "readingHabit" } }) === "lit");
check("checkpoint → course", defaultTrackForSlot({ type: "deep_work", objectiveRef: { kind: "checkpoint", id: "c" } }) === "course");
check("meeting block → meeting", defaultTrackForSlot({ type: "meeting" }) === "meeting");
check("gym → fitness", defaultTrackForSlot({ type: "gym" }) === "fitness");
check("meal → personal", defaultTrackForSlot({ type: "meal" }) === "personal");
check("plain deep work → null (unclassified, never a guess)", defaultTrackForSlot({ type: "deep_work" }) === null);
check("admin-category task → admin", defaultTrackForSlot({ type: "admin", assignedTaskIds: ["t"] }, { taskCategory: () => "admin" }) === "admin");
check("degree term course → degree", defaultTrackForSlot({ type: "deep_work", courseId: "c" }, { courseTermKind: () => "degree" }) === "degree");
check("semester course → course", defaultTrackForSlot({ type: "deep_work", courseId: "c" }, { courseTermKind: () => "semester" }) === "course");
check("an explicit track wins over the default and keeps its source", (() => { const r = resolveSlotTrack({ type: "reading", objectiveRef: { kind: "paper", id: "p" }, track: "impl", trackSource: "user" }); return r.track === "impl" && r.trackSource === "user"; })());

// ---- track survives a rebuild (the noFocus trap) ----
const tagged = createSlot({ title: "TDS", track: "degree", trackSource: "user" });
check("createSlot keeps track", tagged.track === "degree" && tagged.trackSource === "user");
check("createSlot defaults an explicit track's source to user", createSlot({ track: "impl" }).trackSource === "user");
check("createSlot adds no track key when there is none", !("track" in createSlot({ title: "x" })));

// ---- backfill rules ----
const s = (label: string, extra: Partial<PomodoroSession> = {}) => ({ label, ...extra }) as Pick<PomodoroSession, "label" | "paperId" | "courseId" | "track" | "trackSource">;
check("IMPL label → impl", trackFromLabel(s("IMPL: profile vLLM")) === "impl");
check("CODE: label → code", trackFromLabel(s("CODE: swap path")) === "code");
check("paperId → lit", trackFromLabel(s("Read: X", { paperId: "p" })) === "lit");
check("TDS → degree", trackFromLabel(s("TDS Project 2: tasks")) === "degree");
check("MAD 2 → degree", trackFromLabel(s("MAD 2 lecture")) === "degree");
check("a TDS label beats a courseId", trackFromLabel(s("TDS", { courseId: "c" })) === "degree");
check("Gym → fitness", trackFromLabel(s("Gym: legs")) === "fitness");
check("NGS → meeting", trackFromLabel(s("Meet with NGS Sir")) === "meeting");
check("courseId → course", trackFromLabel(s("PRML — Revision", { courseId: "c" })) === "course");
check("no rule → null", trackFromLabel(s("Progress report")) === null);
check("rule name", backfillRuleFor(s("TDS")) === "degree-label");
check("backfill is idempotent: an existing track is left alone", backfillTrackFor(s("TDS", { track: "impl" })) === null);
check("backfill never overwrites the person's choice", backfillTrackFor(s("TDS", { trackSource: "user" })) === null);
check("backfill result", JSON.stringify(backfillTrackFor(s("IMPL x"))) === JSON.stringify({ track: "impl", trackSource: "rule" }));

// ---- re-tag: recurring slot ids repeat daily, so the date must match ----
const slotDay = (x: { slotDateKey?: string; completedAt: string }) => x.slotDateKey ?? x.completedAt.slice(0, 10);
const sess = (slotId: string, date: string, over: Partial<PomodoroSession> = {}) => ({ slotId, slotDateKey: date, completedAt: `${date}T10:00:00Z`, ...over }) as Pick<PomodoroSession, "slotId" | "slotDateKey" | "completedAt" | "track" | "trackSource">;
const retag = sessionsToRetag([sess("routine-gym", "2026-12-06"), sess("routine-gym", "2026-12-07"), sess("routine-gym", "2026-12-06", { track: "personal", trackSource: "user" })], { slotId: "routine-gym", dateKey: "2026-12-06" }, "fitness", slotDay);
check("re-tag touches only that date's sessions, never the person's own", retag.length === 1 && retag[0].slotDateKey === "2026-12-06" && retag[0].trackSource !== "user", String(retag.length));

// ---- modules ----
check("an explicit module list still gets coach (default on)", resolveEnabledModules({ enabledModules: ["courses"] }).has("coach"));
check("guideMeetings is off for an explicit list", !resolveEnabledModules({ enabledModules: ["courses"] }).has("guideMeetings"));
check("guideMeetings is not in the everything pack", !resolveEnabledModules({ packId: "everything" }).has("guideMeetings"));
check("coach is on in the everything pack", resolveEnabledModules({ packId: "everything" }).has("coach"));
const off = moduleTogglePatch({ enabledModules: ["courses"] }, "coach", false);
check("turning coach off sticks across a resolve", !resolveEnabledModules(off).has("coach"), JSON.stringify(off));
check("turning another module on keeps coach off", !resolveEnabledModules({ ...off, ...moduleTogglePatch(off, "goals", true) }).has("coach"));
check("turning coach back on clears modulesOff", resolveEnabledModules({ ...off, ...moduleTogglePatch(off, "coach", true) }).has("coach"));
const gm = moduleTogglePatch({ enabledModules: ["courses"] }, "guideMeetings", true);
check("guideMeetings turns on and coach stays on", resolveEnabledModules(gm).has("guideMeetings") && resolveEnabledModules(gm).has("coach"));
check("turning guideMeetings off removes it", !resolveEnabledModules({ ...gm, ...moduleTogglePatch(gm, "guideMeetings", false) }).has("guideMeetings"));

// ---- Workload exclusion: both sides, null track unchanged ----
const slot = (over: Partial<ScheduleSlot>): ScheduleSlot => createSlot({ type: "deep_work", startTime: "09:00", endTime: "09:50", plannedMinutes: 50, ...over });
check("unclassified sitting is planned (as before)", isPlannedSitting(slot({})));
check("impl sitting is planned", isPlannedSitting(slot({ track: "impl" })));
for (const track of ["degree", "fitness", "personal", "tooling"] as const) check(`${track} sitting is not planned work`, !isPlannedSitting(slot({ track })));
check("plannedWorkOf leaves a degree block out", plannedWorkOf([slot({ track: "degree" }), slot({ track: "impl", id: "b" })]).minutes === 50);
check("isLoadExcluded false for no track", !isLoadExcluded({}) && !isLoadExcluded({ track: undefined }));
const scoreSlots = [slot({ id: "a" }), slot({ id: "b", track: "degree" })];
const score = computeDayScore({ slots: scoreSlots, sessions: [{ slotId: "a", mode: "work", minutes: 50 }, { slotId: "b", mode: "work", minutes: 50 }] });
check("day score ignores a degree block on both sides", score.sittingsPlanned === 1 && score.minutesPlanned === 50 && score.minutesLogged === 50, JSON.stringify(score));

// ---- metrics ----
const D = (n: number) => `2026-12-${String(n).padStart(2, "0")}`;
const sessions = [
  { mode: "work", minutes: 59, completedAt: "2026-12-02T10:00:00Z", dayKey: D(2), track: "impl" },
  { mode: "work", minutes: 100, completedAt: "2026-12-03T10:00:00Z", dayKey: D(3), track: "lit" },
  { mode: "work", minutes: 43, completedAt: "2026-12-06T09:00:00Z", dayKey: D(6), track: "degree" },
  { mode: "work", minutes: 30, completedAt: "2026-12-06T11:00:00Z", dayKey: D(6), track: "code" },
  { mode: "work", minutes: 20, completedAt: "2026-12-06T12:00:00Z", dayKey: D(6) },
  { mode: "short_break", minutes: 5, completedAt: "2026-12-06T12:10:00Z", dayKey: D(6), track: "impl" }
] as MetricInputs["sessions"];
const inputs: MetricInputs = {
  sessions,
  sessionDay: (x) => x.dayKey ?? x.completedAt.slice(0, 10),
  minuteOf: (iso) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)),
  dayOf: (iso) => iso.slice(0, 10),
  schedules: [],
  days: [{ date: D(5), review: { energyRating: 4 } }, { date: D(6), review: { energyRating: 2 } }, { date: D(4), dayOff: { markedAt: "x" } }],
  papers: [],
  modules: new Set(["coach"] as never[]),
  today: D(6),
  scheduleDay: D(6),
  minute: 1200
};
const m = computeMetrics(inputs, D(1), D(6));
check("phdFocus = impl + code + lit (not degree, not unclassified)", m.phdFocus.value === 59 + 100 + 30, String(m.phdFocus.value));
check("impl = impl + code", m.impl.value === 89);
check("implShare = impl ÷ (impl + lit)", m.implShare.value === Number((89 / 189).toFixed(3)), String(m.implShare.value));
check("degreeMinutes shows the TDS 43 min", m.degreeMinutes.value === 43);
check("loadTotal = phd + degree + tooling", m.loadTotal.value === 189 + 43);
check("unclassified is reported, not hidden", m.unclassified.value === 20);
check("codeSessions counts sessions with track code", m.codeSessions.value === 1);
check("breaks never count", m.toolingMinutes.value === 0 && m.phdFocus.value === 189);
check("energyMean from the evening ratings", m.energyMean.value === 3);
check("restDays counts a day off and a thin completed day, not today", m.restDays.value === 5, String(m.restDays.value));
// P3/P4 built their sources: with nothing synced, body figures stay unknown (null), never 0.
for (const key of ["trainingSessions", "weighIns", "weight7dMean"]) check(`${key} is null (nothing synced), never 0`, m[key].value === null && m[key].reason === "no_data");
for (const key of ["guideMeetings", "daysSinceGuide", "feedbackOpen", "feedbackOldestOpenDays"]) check(`${key} is null while guideMeetings is off`, m[key].value === null && m[key].reason === "module_disabled");
const withGuide = computeMetrics({ ...inputs, modules: new Set(["coach", "guideMeetings"] as never[]) }, D(1), D(6), ["guideMeetings"]);
check("guide metrics with the module on but no meetings loaded are unknown (null), not 0", withGuide.guideMeetings.value === null && withGuide.guideMeetings.reason === "no_data");
check("a day with no sessions gives 0 minutes, not null", computeMetrics(inputs, D(20), D(20), ["phdFocus"]).phdFocus.value === 0);
check("implShare with nothing is null/no_data", computeMetrics(inputs, D(20), D(20), ["implShare"]).implShare.reason === "no_data");
check("firstStart is the earliest start (completedAt − minutes)", computeMetrics(inputs, D(6), D(6), ["firstStart"]).firstStart.value === 9 * 60 - 43, String(computeMetrics(inputs, D(6), D(6), ["firstStart"]).firstStart.value));

// ---- weeks ----
check("mondayOf a Sunday", mondayOf("2026-12-06") === "2026-11-30");
check("mondayOf a Monday", mondayOf("2026-12-07") === "2026-12-07");
check("isMonday", isMonday("2026-12-07") && !isMonday("2026-12-06"));
check("weekProgress mid-week", weekProgress("2026-11-30", "2026-12-02").daysLeft === 4);
check("weekProgress on Sunday", weekProgress("2026-11-30", "2026-12-06").daysLeft === 0);
check("weekProgress before the week", weekProgress("2026-12-07", "2026-12-06").daysLeft === 7);
check("bucketRanges weeks clip to the range", JSON.stringify(bucketRanges("2026-12-02", "2026-12-09", "week", mondayOf)) === JSON.stringify([{ from: "2026-12-02", to: "2026-12-06" }, { from: "2026-12-07", to: "2026-12-09" }]));
check("14-day totals are halved to a per-week baseline", perWeekBaseline("phdFocus", { value: 2906 }) === 1453);
check("means are not halved", perWeekBaseline("energyMean", { value: 3.5 }) === 3.5);
check("null baseline stays null", perWeekBaseline("phdFocus", { value: null, reason: "no_data" }) === null);

// ---- grades ----
check("no rubric → no grade, with a reason", gradeOf(undefined, {}).reason === "no_rubric");
const rubric = { grades: [{ grade: "A", criteria: [{ metric: "phdFocus", op: ">=" as const, value: 1500 }] }, { grade: "B", criteria: [{ metric: "phdFocus", op: ">=" as const, value: 1000 }] }] };
check("best grade whose criteria all hold", gradeOf(rubric, { phdFocus: { value: 1200 } }).grade === "B");
check("an unknown metric is unmet, not assumed", gradeOf(rubric, { phdFocus: { value: null, reason: "no_data" } }).grade === null);
check("coach settings default", coachSettingsOf(undefined).wakeAnchor === "07:00" && coachSettingsOf(undefined).butlerMayEnableModules === false && coachSettingsOf(undefined).advanceThreshold === 0.8);

// ================= P2 — Guide meetings =================
const meet = (over: Partial<Meeting>): Meeting => ({ id: "m", with: "guide", title: "Meeting", date: null, slotId: null, status: "held", agenda: [], actionItems: [], createdBy: "user", createdAt: "x", updatedAt: "x", ...over });
const fb = (over: Partial<FeedbackItem>): FeedbackItem => ({ id: "f", meetingId: "m1", from: "guide", text: "t", kind: "direction", status: "open", linkedTaskIds: [], evidence: [], source: "user", confirmed: true, createdAt: "2026-11-25T10:00:00Z", updatedAt: "x", ...over });
const meetings = [meet({ id: "m1", date: "2026-11-25" }), meet({ id: "m0", date: "2026-11-18" }), meet({ id: "mc", date: "2026-12-02", status: "cancelled" }), meet({ id: "mn", date: "2026-12-09", status: "scheduled", agendaSentAt: "2026-12-07T00:00:00Z" }), meet({ id: "mr", status: "requested" }), meet({ id: "mp", with: "peer", date: "2026-12-01" })];
const summary = guideSummary(meetings, [fb({ id: "f1" }), fb({ id: "f2", status: "in_progress", meetingId: "m0" }), fb({ id: "f3", status: "addressed" }), fb({ id: "f4", confirmed: false, source: "butler_capture" })], "2026-12-07");
check("days since the last HELD guide meeting (a cancelled one and a peer meeting don't count)", summary.daysSince === 12 && summary.lastHeld === "2026-11-25", JSON.stringify(summary));
check("the next meeting is the soonest scheduled/requested one on or after today", summary.next?.id === "mn" && summary.agendaSent === true);
check("open feedback = confirmed and open or in progress; unconfirmed captures are counted apart", summary.feedbackOpen === 2 && summary.unconfirmed === 1);
check("oldest open item is aged from its meeting's date", summary.oldestOpenDays === 19, String(summary.oldestOpenDays));
check("isOpenFeedback ignores an unconfirmed capture", !isOpenFeedback(fb({ confirmed: false })));
check("stale = over a week with no task or block", isStaleFeedback(8, 0, 0) && !isStaleFeedback(8, 1, 0) && !isStaleFeedback(7, 0, 0));
check("feedback age falls back to its creation day", feedbackAgeDays(fb({ meetingId: "none" }), meetings, "2026-12-07") === 12);
const guideValues = guideMetricValues(meetings, [fb({})], "2026-11-23", "2026-11-29", "2026-12-07");
check("guide metrics: held in range, days-since as of the range end", guideValues.guideMeetings === 1 && guideValues.daysSinceGuide === 4, JSON.stringify(guideValues));
check("action items keep the task link by text", actionItemsFromTexts(["a", "b"], [{ text: "a", taskId: "t1" }])[0].taskId === "t1");
check("the block mirror carries agenda and action item texts", JSON.stringify(blockMirror({ agenda: ["x"], actionItems: [{ text: "y", taskId: "t" }] }, { attendees: ["NGS"] })) === JSON.stringify({ attendees: ["NGS"], agenda: ["x"], actionItems: ["y"] }));
const planned = planGuideBackfill({
  guideName: "NGS",
  sessions: [
    { label: "Meet with NGS Sir", minutes: 55, completedAt: "2026-11-18T08:00:00Z", dayKey: "2026-11-18", mode: "work" },
    { label: "Meet with NGS Sir", minutes: 55, completedAt: "2026-11-25T08:00:00Z", dayKey: "2026-11-25", mode: "work" },
    { label: "Meet with NGS Sir", minutes: 20, completedAt: "2026-11-25T10:00:00Z", dayKey: "2026-11-25", mode: "work" },
    { label: "Gym", minutes: 55, completedAt: "2026-11-26T08:00:00Z", dayKey: "2026-11-26", mode: "work" }
  ],
  sessionDay: (s) => s.dayKey ?? s.completedAt.slice(0, 10),
  tasks: [{ id: "t9", title: "Meeting with NGS Sir (time TBC, likely afternoon)", status: "todo" }, { id: "t8", title: "Meeting with NGS Sir", status: "done" }],
  cancelledDates: ["2026-12-02", "2026-11-18"],
  now: "x"
});
check("backfill: one held meeting per day (two sessions on 25 Nov make one), a cancelled one, and the open TBC task", planned.map((m) => `${m.status}:${m.date ?? "-"}`).join(",") === "held:2026-11-18,held:2026-11-25,cancelled:2026-12-02,requested:-", planned.map((m) => m.id).join(","));
check("backfill ids are deterministic (idempotent) and a done task is not requested", planned[0].id === "backfill-held-2026-11-18" && !planned.some((m) => m.taskId === "t8"));
check("a day held and named cancelled stays held", !planned.some((m) => m.id === "backfill-cancelled-2026-11-18"));
const slotInputs = { schedules: [{ dateKey: "2026-12-09", slots: [createSlot({ id: "s1", title: "Prep", type: "admin", startTime: "10:00", endTime: "10:25", objectiveRef: { kind: "meeting", id: "mn" } }), createSlot({ id: "s2", title: "Other", type: "admin", startTime: "11:00", endTime: "11:25" })] }], sessions: [{ slotId: "s1", slotDateKey: "2026-12-09", completedAt: "2026-12-09T05:00:00Z", mode: "work" as const, minutes: 30, dayKey: "2026-12-09" }], slotDateOf: (s: { slotDateKey?: string; completedAt: string }) => s.slotDateKey ?? s.completedAt.slice(0, 10), today: "2026-12-10" };
const refs = slotRefsWhere(slotInputs, (slot) => slot.objectiveRef?.kind === "meeting" && slot.objectiveRef.id === "mn");
check("slotRefs: derived from objectives, covered minutes clamped to the block length", refs.length === 1 && refs[0].coveredMinutes === 25 && refOutcome(refs[0]) === "done");
check("an objective of another meeting is not a ref", slotRefsWhere(slotInputs, (slot) => slot.objectiveRef?.kind === "meeting" && slot.objectiveRef.id === "zz").length === 0);
// the new objective kinds' default tracks
check("meeting block → meeting; its prep (admin) → admin", defaultTrackForSlot({ type: "meeting", objectiveRef: { kind: "meeting", id: "m" } }) === "meeting" && defaultTrackForSlot({ type: "admin", objectiveRef: { kind: "meeting", id: "m" } }) === "admin");
check("feedback block → impl, or admin when its task is admin", defaultTrackForSlot({ type: "deep_work", objectiveRef: { kind: "feedback", id: "f" } }) === "impl" && defaultTrackForSlot({ type: "deep_work", assignedTaskIds: ["t"], objectiveRef: { kind: "feedback", id: "f" } }, { taskCategory: () => "admin" }) === "admin");
check("codebase → code, workout → fitness", defaultTrackForSlot({ type: "deep_work", objectiveRef: { kind: "codebase", id: "c" } }) === "code" && defaultTrackForSlot({ type: "gym", objectiveRef: { kind: "workout", routineRef: "opengym:x" } }) === "fitness");
check("lifeTask → its area's track", defaultTrackForSlot({ type: "admin", objectiveRef: { kind: "lifeTask", id: "t" } }, { taskArea: () => "degree" }) === "degree" && defaultTrackForSlot({ type: "admin", objectiveRef: { kind: "lifeTask", id: "t" } }, { taskArea: () => "personal" }) === "personal" && defaultTrackForSlot({ type: "admin", objectiveRef: { kind: "lifeTask", id: "t" } }) === null);
const ctxGoal = trackContextOf({ goals: [{ id: "g1", title: "Implement the KV cache swap", area: "research", milestones: [{ id: "ms", title: "Build prototype" }] }, { id: "g2", title: "Read the survey", area: "research" }, { id: "g3", title: "Implement dashboards", area: "personal" }] });
check("a research goal milestone marked implementation → impl; reading, or another area, is not", defaultTrackForSlot({ type: "deep_work", objectiveRef: { kind: "goal", id: "g1", milestoneId: "ms" } }, ctxGoal) === "impl" && defaultTrackForSlot({ type: "deep_work", objectiveRef: { kind: "goal", id: "g2" } }, ctxGoal) === null && defaultTrackForSlot({ type: "deep_work", objectiveRef: { kind: "goal", id: "g3" } }, ctxGoal) === null);
check("none of the new kinds is planner-made", isPlannerMade({ objectiveRef: { kind: "codebase", id: "c" } }, "2026-12-07") === false && isPlannerMade({ objectiveRef: { kind: "paper", id: "p" } }, "2026-12-07") === true);

// ================= P3 — body and check-in =================
const wk = (over: Partial<Workout>): Workout => ({ id: "w", date: "2026-12-04", startedAt: "2026-12-04T12:15:00Z", durationMin: 60, syncedAt: "x", ...over });
const minuteOfUtcPlus530 = (iso: string) => (new Date(iso).getUTCHours() * 60 + new Date(iso).getUTCMinutes() + 330) % 1440;
const dayOfUtcPlus530 = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 10);
const gymDay = { dateKey: "2026-12-04", slots: [createSlot({ id: "g", title: "Gym", type: "gym", startTime: "17:30", endTime: "18:30" }), createSlot({ id: "g2", title: "Gym", type: "gym", startTime: "07:00", endTime: "07:30" })] };
const matched = matchWorkouts({ schedules: [gymDay], workouts: [wk({ id: "w1" }), wk({ id: "w2", date: "2026-12-06", startedAt: "2026-12-06T03:30:00Z" })], minuteOf: minuteOfUtcPlus530, dayOf: dayOfUtcPlus530, scheduleDay: "2026-12-07", minute: 600 });
check("a workout inside a gym block (±60 min) completes it; the other block that day is missed", matched.blocks.find((b) => b.slotId === "g")?.state === "done" && matched.blocks.find((b) => b.slotId === "g2")?.state === "missed", JSON.stringify(matched.blocks.map((b) => [b.slotId, b.state])));
check("a workout with no gym block is unplanned (a ghost block)", matched.unplanned.map((w) => w.id).join() === "w2");
const edge = matchWorkouts({ schedules: [gymDay], workouts: [wk({ id: "late", startedAt: "2026-12-04T14:30:00Z" })], minuteOf: minuteOfUtcPlus530, dayOf: dayOfUtcPlus530, scheduleDay: "2026-12-07", minute: 600 });
check("a workout 2h after the block ends does not match it", edge.blocks.find((b) => b.slotId === "g")?.state === "missed" && edge.unplanned.length === 1);
check("a block later today is upcoming, not missed", matchWorkouts({ schedules: [{ dateKey: "2026-12-07", slots: [createSlot({ id: "g", type: "gym", startTime: "17:30", endTime: "18:30" })] }], workouts: [], minuteOf: minuteOfUtcPlus530, dayOf: dayOfUtcPlus530, scheduleDay: "2026-12-07", minute: 600 }).blocks[0].state === "upcoming");
const day = (n: number) => `2026-11-${String(10 + n).padStart(2, "0")}`;
check("weight trend is null under 14 days and about the slope after", weightTrendPerWeek(Array.from({ length: 10 }, (_, i) => ({ date: day(i), weightKg: 84 - i * 0.05 }))) === null && Math.abs((weightTrendPerWeek(Array.from({ length: 16 }, (_, i) => ({ date: day(i), weightKg: 84 - i * 0.05 }))) ?? 0) + 0.35) < 0.01);
check("7-day mean uses only the last 7 days", weight7dMean([{ date: "2026-11-29", weightKg: 90 }, { date: "2026-12-05", weightKg: 80 }, { date: "2026-12-06", weightKg: 82 }], "2026-12-06") === 81);
check("sleep hours from bed and wake across midnight", sleepHoursOf({ bedTime: "23:15", wakeTime: "07:10" }) === 7.92 && sleepHoursOf({ sleepHours: 6 }) === 6 && sleepHoursOf({}) === null);
check("wake within ±30 min of the anchor, across midnight too", wakeWithinAnchor("07:30", "07:00") && !wakeWithinAnchor("07:31", "07:00") && wakeWithinAnchor("00:10", "23:50") && !wakeWithinAnchor(undefined, "07:00"));
check("energy ratings: morning and evening both count", energyRatings({ checkin: { energyAM: 4 }, review: { energyRating: 2 } }).join() === "4,2");
const bodyBase = { sessions: [], sessionDay: () => "2026-12-04", minuteOf: () => 0, dayOf: (iso: string) => iso.slice(0, 10), schedules: [], papers: [], modules: new Set<never>(), today: "2026-12-07", scheduleDay: "2026-12-07", minute: 0 };
check("no sync ever → training and weigh-ins are unknown (null), not zero", computeMetrics({ ...bodyBase, days: [] }, "2026-11-30", "2026-12-06", ["trainingSessions", "weighIns"]).trainingSessions.value === null);
const synced = computeMetrics({ ...bodyBase, days: [{ date: "2026-12-04", checkin: { wakeTime: "07:10", sleepHours: 8, energyAM: 4, source: "user" } }, { date: "2026-12-05", checkin: { wakeTime: "08:30", sleepHours: 6, source: "user" } }], workouts: [wk({})], bodyMetrics: [{ id: "a", date: "2026-12-04", weightKg: 82, source: "opengym", syncedAt: "x" }], bodySynced: true, wakeAnchor: "07:00" }, "2026-11-30", "2026-12-06", ["trainingSessions", "weighIns", "wakeLogged", "wakeWithinAnchor", "sleepHoursMean", "energyMean", "weight7dMean"]);
check("synced figures: 1 workout, 1 weigh-in, 2 wake times, 1 within the anchor, 7h sleep, energy 4", synced.trainingSessions.value === 1 && synced.weighIns.value === 1 && synced.wakeLogged.value === 2 && synced.wakeWithinAnchor.value === 1 && synced.sleepHoursMean.value === 7 && synced.energyMean.value === 4 && synced.weight7dMean.value === 82, JSON.stringify(synced));
const gymRoutine = routineSlotsForDate([{ id: "gym", label: "Gym", type: "gym", startTime: "17:30", endTime: "18:30", enabled: true }], "2026-12-11", { days: { "5": { routineId: "leg", routineName: "Leg Day · Squat & Core" } } });
check("a routine gym block takes the weekday's planned routine, linked as a workout objective", gymRoutine[0].title === "Gym: Leg Day · Squat & Core" && gymRoutine[0].objectiveRef?.kind === "workout" && (gymRoutine[0].objectiveRef as { routineRef: string }).routineRef === "opengym:leg");
check("with no plan the gym block is as it was", routineSlotsForDate([{ id: "gym", label: "Gym", type: "gym", startTime: "17:30", endTime: "18:30", enabled: true }], "2026-12-11")[0].title === "Gym");

// ================= P4 — code =================
check("a module is understood only with a finding note", understoodRefusal([{ moduleId: "m", kind: "question" }], "m") !== null && understoodRefusal([{ moduleId: "m", kind: "finding" }], "m") === null && understoodRefusal([{ moduleId: "other", kind: "finding" }], "m") !== null);
const prog = codebaseProgress({ id: "c" }, [{ status: "understood" }, { status: "to_read" }, { status: "proposed" }], [{ mode: "work", minutes: 40, codebaseId: "c", moduleId: "m" }, { mode: "work", minutes: 25, codebaseId: "x" }, { mode: "short_break", minutes: 5, codebaseId: "c" }]);
check("progress: proposed modules don't count; minutes only from work sessions in this codebase", prog.modulesTotal === 2 && prog.understood === 1 && prog.minutes === 40, JSON.stringify(prog));
const art = computeMetrics({ ...bodyBase, days: [], sessions: [{ mode: "work", minutes: 30, completedAt: "2026-12-04T10:00:00Z", outcome: { type: "commit", ref: "abc" } }], tasks: [{ completedAt: "2026-12-05T10:00:00Z", artifact: { type: "file", ref: "a.py" } }, { completedAt: "2026-12-05T10:00:00Z", outcome: "CSV of runs" }, { completedAt: "2026-12-05T10:00:00Z" }, { completedAt: "2026-11-01T10:00:00Z", artifact: { type: "file", ref: "old" } }] }, "2026-11-30", "2026-12-06", ["implArtifacts"]);
check("implArtifacts: a session outcome + completed tasks with an artifact or outcome text, in range", art.implArtifacts.value === 3, JSON.stringify(art));

// ================= P5 — degree, areas =================
const terms: Term[] = [{ id: "sem", name: "Sem 3", kind: "semester", startDate: "2026-08-01", endDate: "2026-12-31", createdAt: "x", updatedAt: "x" }, { id: "deg", name: "Online degree", kind: "degree", startDate: "2026-01-01", endDate: "2027-06-30", createdAt: "x", updatedAt: "x" }];
check("a degree term is never the active term, even when it started later than the semester", getActiveTerm([...terms, { ...terms[1], id: "deg2", startDate: "2026-11-01" }], "2026-12-07")?.id === "sem");
check("a degree term alone leaves the day in break mode (no class blocks)", isBreakMode([terms[1]], "2026-12-07") && getActiveTerm([terms[1]], "2026-12-07") === undefined);
check("getDegreeTerms lists concurrent degree terms", getDegreeTerms(terms, "2026-12-07").map((t) => t.id).join() === "deg");
const courses: Pick<Course, "id" | "name" | "termId">[] = [{ id: "tds", name: "TDS", termId: "deg" }, { id: "phd", name: "Systems", termId: "sem" }];
check("degreeCourseIds picks courses in a degree term", [...degreeCourseIds(courses, terms)].join() === "tds");
const ctx = trackContextOf({ courses, terms });
check("a course in a degree term reads degree, one in a semester course", defaultTrackForSlot({ type: "deep_work", courseId: "tds" }, ctx) === "degree" && defaultTrackForSlot({ type: "deep_work", courseId: "phd" }, ctx) === "course");
check("backfill: a session in a degree course is degree, in a semester course is course", backfillTrackFor({ label: "Revise", courseId: "tds" }, ctx)?.track === "degree" && backfillTrackFor({ label: "Revise", courseId: "phd" }, ctx)?.track === "course" && backfillRuleFor({ label: "Revise", courseId: "tds" }, ctx) === "degree-course");
check("at risk: two or more sittings left and under three days", isAtRisk(2, 2) && !isAtRisk(1, 2) && !isAtRisk(2, 3) && !isAtRisk(null, 0));
const deg = degreeItems({
  courses, terms,
  checkpoints: [{ id: "q1", courseId: "tds", title: "TDS quiz", dueAt: "2026-12-12T10:00:00Z", status: "upcoming" } as never, { id: "q2", courseId: "phd", title: "Systems midsem", dueAt: "2026-12-12T10:00:00Z", status: "upcoming" } as never, { id: "q3", courseId: "tds", title: "Done quiz", dueAt: "2026-12-10T10:00:00Z", status: "done" } as never],
  tasks: [{ id: "t1", title: "TDS Project P2", status: "todo", dueDate: "2026-12-21", courseId: "tds", estimatedPomodoros: 6, completedPomodoros: 1 }, { id: "t2", title: "Visa form", status: "todo", dueDate: "2026-12-09", category: "admin", area: "admin" } as never, { id: "t3", title: "Degree reading", status: "todo", dueDate: "2026-12-08", area: "degree", estimatedPomodoros: 3 }, { id: "t4", title: "Far away", status: "todo", dueDate: "2027-02-01", area: "degree" }],
  slotRefInputs: { schedules: [{ dateKey: "2026-12-15", slots: [createSlot({ id: "b", title: "TDS", type: "admin", startTime: "10:00", endTime: "10:50", assignedTaskIds: ["t1"] })] }], sessions: [], slotDateOf: () => "2026-12-15", today: "2026-12-07" },
  today: "2026-12-07", horizonDays: 21
});
check("degree items: only degree courses/tasks, open, inside the horizon, soonest first", deg.map((d) => d.id).join() === "t3,q1,t1", deg.map((d) => d.id).join());
check("degree task: sittings left from its estimate, planned blocks counted, at-risk only when short on time", deg.find((d) => d.id === "t1")?.sittingsLeft === 5 && deg.find((d) => d.id === "t1")?.blocksPlanned === 1 && deg.find((d) => d.id === "t3")?.atRisk === true && deg.find((d) => d.id === "t1")?.atRisk === false);
check("admin items: admin and personal by area, else by category, due in the horizon", adminItems({ tasks: [{ id: "a", title: "Visa", status: "todo", dueDate: "2026-12-09", area: "admin", category: "research" }, { id: "b", title: "Degree thing", status: "todo", dueDate: "2026-12-09", area: "degree", category: "admin" }, { id: "c", title: "Old", status: "todo", dueDate: "2026-12-01", category: "personal" }], today: "2026-12-07", horizonDays: 21 }).map((i) => i.id).join() === "c,a");
// Workload leaves degree work out of "required", as it leaves it out of "actual"
const loadBase = { planned: plannedWorkOf([], []), revisionDueCount: 0, revisionsCompletedCount: 0, focusedMinutes: 0, todayKey: "2026-12-07", terms, goals: [] };
const degCourse = { id: "tds", name: "TDS", termId: "deg", status: "active", targetMinutesPerWeek: 600, startDate: "2026-01-01", endDate: "2027-06-30" } as unknown as Course;
const phdCourse = { id: "phd", name: "Systems", termId: "sem", status: "active", targetMinutesPerWeek: 600, startDate: "2026-08-01", endDate: "2026-12-31" } as unknown as Course;
const quiz = { id: "q1", courseId: "tds", title: "quiz", type: "quiz", dueAt: "2026-12-09T10:00:00Z", status: "upcoming" } as never;
check("Workload: a degree course's weekly share and assessment prep are not required", computeRequiredMinutes({ ...loadBase, courses: [degCourse], checkpoints: [quiz] }) === 0 && computeRequiredMinutes({ ...loadBase, courses: [phdCourse], checkpoints: [] }) > 0);
const degSlot = createSlot({ id: "d", title: "TDS", type: "deep_work", startTime: "10:00", endTime: "10:50", courseId: "tds", bucket: "assignment" });
check("Workload: a sitting in a degree course leaves the planned minutes", plannedWorkOf([degSlot], [], degreeCourseIds(courses, terms)).minutes === 0 && plannedWorkOf([degSlot], []).minutes > 0);

if (failures.length) {
  console.error(`FAILED (${failures.length}):\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("verify-coach: all checks passed");
