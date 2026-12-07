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
import type { PomodoroSession, ScheduleSlot } from "../types";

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
for (const key of ["trainingSessions", "weighIns", "weight7dMean", "wakeLogged", "wakeWithinAnchor", "sleepHoursMean", "implArtifacts"]) check(`${key} is null (not built), never 0`, m[key].value === null && m[key].reason === "not_built_yet");
for (const key of ["guideMeetings", "daysSinceGuide", "feedbackOpen", "feedbackOldestOpenDays"]) check(`${key} is null while guideMeetings is off`, m[key].value === null && m[key].reason === "module_disabled");
const withGuide = computeMetrics({ ...inputs, modules: new Set(["coach", "guideMeetings"] as never[]) }, D(1), D(6), ["guideMeetings"]);
check("guide metrics are null/not_built_yet (not 0) even when the module is on, until P2", withGuide.guideMeetings.value === null && withGuide.guideMeetings.reason === "not_built_yet");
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

if (failures.length) {
  console.error(`FAILED (${failures.length}):\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("verify-coach: all checks passed");
