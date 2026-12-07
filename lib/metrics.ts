/**
 * plan/23 §1.3 — every Coach metric defined once, used by the Coach tab and by MCP `get_metrics`.
 *
 * A metric whose source doesn't exist yet (weigh-ins before the OpenGym sync, say) or whose module is
 * off returns `value: null` with a `reason`, never 0: a zero is a fact Butler would grade, and "we
 * don't measure that yet" is not a fact about the week.
 */
import { isScoredSitting } from "@/lib/gamify";
import { addDaysToKey } from "@/lib/dates";
import { isPhdFocusTrack, LOAD_EXCLUDED_TRACKS } from "@/lib/track";
import { sittingPlannedMinutes } from "@/lib/tracking";
import { energyRatings, sleepHoursOf, weight7dMean, wakeWithinAnchor } from "@/lib/body";
import { guideMetricValues } from "@/lib/guide";
import type { BodyMetric, Day, FeedbackItem, Meeting, Paper, PassState, PomodoroSession, ScheduleSlot, Task, Track, Workout } from "@/types";
import type { ModuleId } from "@/lib/features";

export const METRICS_VERSION = 1;

export type MetricGroup = "phd" | "life";
export type MetricUnit = "min" | "count" | "ratio" | "hours" | "rating" | "kg" | "days" | "clock";
export type NullReason = "module_disabled" | "not_built_yet" | "no_data";

export interface MetricDef {
  key: string;
  label: string;
  group: MetricGroup;
  unit: MetricUnit;
  definition: string;
  /** Needs this module on; off → null with reason module_disabled. */
  module?: ModuleId;
  /** Source not built until a later phase (plan/23 §11) → null with reason not_built_yet. */
  phase?: never;
}

export const METRIC_DEFS: MetricDef[] = [
  { key: "phdFocus", label: "PhD focus", group: "phd", unit: "min", definition: "Σ minutes with track impl, code, lit, course, ta or admin." },
  { key: "impl", label: "Implementation", group: "phd", unit: "min", definition: "impl + code minutes." },
  { key: "implShare", label: "Implementation share", group: "phd", unit: "ratio", definition: "impl ÷ (impl + lit)." },
  { key: "lit", label: "Literature", group: "phd", unit: "min", definition: "lit minutes." },
  { key: "realPasses", label: "Real passes", group: "phd", unit: "count", definition: "Paper passes closed in the period with at least 3 key points/contributions and at least 5 minutes." },
  { key: "codeSessions", label: "Code sessions", group: "phd", unit: "count", definition: "Sessions with track code." },
  { key: "implArtifacts", label: "Implementation artifacts", group: "phd", unit: "count", definition: "Sessions with an outcome, plus tasks completed in the period that carry an artifact or an outcome." },
  { key: "adherence", label: "Adherence", group: "phd", unit: "ratio", definition: "phdFocus ÷ planned PhD sitting minutes (blocks rescheduled elsewhere excluded; today counts only sittings that have ended)." },
  { key: "firstStart", label: "First start", group: "phd", unit: "clock", definition: "Mean over days of the earliest session start (completedAt − minutes), local time, as minutes after midnight." },
  { key: "guideMeetings", label: "Guide meetings held", group: "phd", unit: "count", definition: "Meetings with the guide held in the period.", module: "guideMeetings" },
  { key: "daysSinceGuide", label: "Days since guide", group: "phd", unit: "days", definition: "Days since the last guide meeting.", module: "guideMeetings" },
  { key: "feedbackOpen", label: "Open feedback", group: "phd", unit: "count", definition: "Confirmed feedback items still open.", module: "guideMeetings" },
  { key: "feedbackOldestOpenDays", label: "Oldest open feedback", group: "phd", unit: "days", definition: "Age of the oldest open feedback item.", module: "guideMeetings" },
  { key: "trainingSessions", label: "Training sessions", group: "life", unit: "count", definition: "OpenGym workouts finished." },
  { key: "weighIns", label: "Weigh-ins", group: "life", unit: "count", definition: "Body-weight readings in the period." },
  { key: "weight7dMean", label: "7-day mean weight", group: "life", unit: "kg", definition: "Mean of the last 7 days' weigh-ins." },
  { key: "wakeLogged", label: "Wake times logged", group: "life", unit: "count", definition: "Days with a wake time." },
  { key: "wakeWithinAnchor", label: "Wake within anchor", group: "life", unit: "count", definition: "Days with a wake time within ±30 minutes of the anchor." },
  { key: "sleepHoursMean", label: "Sleep hours", group: "life", unit: "hours", definition: "Mean of sleepHours." },
  { key: "energyMean", label: "Energy", group: "life", unit: "rating", definition: "Mean of every energy rating in the period: the morning check-in (energyAM) and the evening review (energyRating)." },
  { key: "restDays", label: "Rest days", group: "life", unit: "count", definition: "Completed days with phdFocus ≤ 120 minutes, or a day off." },
  { key: "degreeMinutes", label: "Degree", group: "life", unit: "min", definition: "Σ minutes with track degree." },
  { key: "toolingMinutes", label: "Tooling", group: "life", unit: "min", definition: "Σ minutes with track tooling (FocusOS/OpenGym development)." },
  { key: "loadTotal", label: "Total load", group: "life", unit: "min", definition: "phdFocus + degreeMinutes + toolingMinutes." },
  { key: "unclassified", label: "Unclassified", group: "life", unit: "min", definition: "Minutes of sessions with no track: not counted in any figure above, so a large value means the figures above are low." }
];

/** Totals and counts: a 14-day baseline of these is halved to a per-week figure (means, shares and point-in-time values are not). */
const ADDITIVE_METRICS = new Set(["phdFocus", "impl", "lit", "realPasses", "codeSessions", "implArtifacts", "guideMeetings", "trainingSessions", "weighIns", "wakeLogged", "wakeWithinAnchor", "restDays", "degreeMinutes", "toolingMinutes", "loadTotal", "unclassified"]);
export const isAdditiveMetric = (key: string) => ADDITIVE_METRICS.has(key);

export const METRIC_KEYS = METRIC_DEFS.map((def) => def.key);
export const METRIC_BY_KEY: Record<string, MetricDef> = Object.fromEntries(METRIC_DEFS.map((def) => [def.key, def]));

export interface MetricValue {
  value: number | null;
  reason?: NullReason;
}

export interface MetricInputs {
  /** Every logged session; non-work modes are ignored here. */
  sessions: Pick<PomodoroSession, "mode" | "minutes" | "completedAt" | "track" | "dayKey" | "slotId" | "slotDateKey" | "outcome" | "codebaseId" | "moduleId">[];
  /** The day a session counts for (`dayFrame.sessionDay` on the server, `sessionDayKey` in the app). */
  sessionDay: (session: { dayKey?: string; completedAt: string }) => string;
  /** Minutes past local midnight of an ISO instant. */
  minuteOf: (iso: string) => number;
  /** The local day an ISO instant falls on (`dayFrame.at`). */
  dayOf: (iso: string) => string;
  schedules: { dateKey: string; slots: Pick<ScheduleSlot, "id" | "type" | "noFocus" | "startTime" | "endTime" | "plannedMinutes" | "status" | "tentative" | "rescheduledTo" | "track">[] }[];
  days: Pick<Day, "date" | "dayOff" | "review" | "checkin">[];
  papers: Pick<Paper, "pass1" | "pass2" | "pass3">[];
  modules: ReadonlySet<ModuleId>;
  /** Tasks, for `implArtifacts` (a completed task with an artifact or an outcome counts). */
  tasks?: Pick<Task, "completedAt" | "artifact" | "outcome">[];
  /** plan/23 §6 — OpenGym's mirrors. `bodySynced` is false until a sync has ever run: then training and weigh-in figures are unknown, not zero. */
  workouts?: Workout[];
  bodyMetrics?: BodyMetric[];
  bodySynced?: boolean;
  /** "HH:mm" the wake time is measured against (Coach settings). */
  wakeAnchor?: string;
  /** Guide meetings and their feedback (plan/23 §4); only read while that module is on. */
  guide?: { meetings: Meeting[]; feedback: FeedbackItem[] };
  /** The logical day (`Workload` day) and the schedule date/minute the clock is on; for "completed day" and "sittings that have ended". */
  today: string;
  scheduleDay: string;
  minute: number;
}

function minutesWhere(inputs: MetricInputs, from: string, to: string, pick: (track: Track | undefined) => boolean): number {
  let total = 0;
  for (const session of inputs.sessions) {
    if (session.mode !== "work") continue;
    const day = inputs.sessionDay(session);
    if (day < from || day > to) continue;
    if (pick(session.track)) total += session.minutes;
  }
  return total;
}

const unavailable = (reason: NullReason): MetricValue => ({ value: null, reason });

function passIsReal(pass: PassState | undefined, from: string, to: string, dayOf: (iso: string) => string, passNo: 1 | 2 | 3): boolean {
  if (!pass?.completedAt || (pass.minutes ?? 0) < 5) return false;
  const day = dayOf(pass.completedAt);
  if (day < from || day > to) return false;
  const output = pass.output as unknown as Record<string, string[] | undefined> | undefined;
  if (!output) return false;
  // Pass 1 writes contributions, pass 2 key points; pass 3 has neither, so its strong + weak points stand in.
  const points = passNo === 1 ? output.contributions?.length ?? 0 : passNo === 2 ? output.keyPoints?.length ?? 0 : (output.strongPoints?.length ?? 0) + (output.weakPoints?.length ?? 0);
  return points >= 3;
}

function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to && days.length < 400; day = addDaysToKey(day, 1)) days.push(day);
  return days;
}

/** All metrics (or `keys`) for the inclusive range. */
export function computeMetrics(inputs: MetricInputs, from: string, to: string, keys: string[] = METRIC_KEYS): Record<string, MetricValue> {
  const phd = minutesWhere(inputs, from, to, (track) => isPhdFocusTrack(track));
  const implOnly = minutesWhere(inputs, from, to, (track) => track === "impl");
  const codeMinutes = minutesWhere(inputs, from, to, (track) => track === "code");
  const impl = implOnly + codeMinutes;
  const lit = minutesWhere(inputs, from, to, (track) => track === "lit");
  const degree = minutesWhere(inputs, from, to, (track) => track === "degree");
  const tooling = minutesWhere(inputs, from, to, (track) => track === "tooling");
  const unclassified = minutesWhere(inputs, from, to, (track) => track === undefined || track === null);
  const days = eachDay(from, to);

  const out: Record<string, MetricValue> = {};
  for (const key of keys) {
    const def = METRIC_BY_KEY[key];
    if (!def) continue;
    if (def.module && !inputs.modules.has(def.module)) {
      out[key] = unavailable("module_disabled");
      continue;
    }
    if (def.phase) {
      out[key] = unavailable("not_built_yet");
      continue;
    }
    switch (key) {
      case "phdFocus":
        out[key] = { value: phd };
        break;
      case "impl":
        out[key] = { value: impl };
        break;
      case "implShare":
        out[key] = impl + lit > 0 ? { value: Number((impl / (impl + lit)).toFixed(3)) } : unavailable("no_data");
        break;
      case "lit":
        out[key] = { value: lit };
        break;
      case "implArtifacts": {
        const fromSessions = inputs.sessions.filter((s) => s.mode === "work" && s.outcome && inputs.sessionDay(s) >= from && inputs.sessionDay(s) <= to).length;
        const fromTasks = (inputs.tasks ?? []).filter((t) => t.completedAt && inputs.dayOf(t.completedAt) >= from && inputs.dayOf(t.completedAt) <= to && (t.artifact || (t.outcome ?? "").trim())).length;
        out[key] = { value: fromSessions + fromTasks };
        break;
      }
      case "codeSessions":
        out[key] = { value: inputs.sessions.filter((s) => s.mode === "work" && s.track === "code" && inputs.sessionDay(s) >= from && inputs.sessionDay(s) <= to).length };
        break;
      case "realPasses": {
        let count = 0;
        for (const paper of inputs.papers) {
          if (passIsReal(paper.pass1, from, to, inputs.dayOf, 1)) count += 1;
          if (passIsReal(paper.pass2, from, to, inputs.dayOf, 2)) count += 1;
          if (passIsReal(paper.pass3, from, to, inputs.dayOf, 3)) count += 1;
        }
        out[key] = { value: count };
        break;
      }
      case "adherence": {
        let planned = 0;
        for (const schedule of inputs.schedules) {
          if (schedule.dateKey < from || schedule.dateKey > to || schedule.dateKey > inputs.scheduleDay) continue;
          for (const slot of schedule.slots) {
            if (!isScoredSitting(slot) || slot.tentative || slot.rescheduledTo) continue;
            if (slot.track && LOAD_EXCLUDED_TRACKS.has(slot.track)) continue;
            if (slot.track && !isPhdFocusTrack(slot.track)) continue;
            // Today counts only what has already ended, or adherence reads low all morning.
            if (schedule.dateKey === inputs.scheduleDay && Number(slot.endTime.slice(0, 2)) * 60 + Number(slot.endTime.slice(3, 5)) > inputs.minute) continue;
            planned += sittingPlannedMinutes(slot);
          }
        }
        out[key] = planned > 0 ? { value: Number((phd / planned).toFixed(3)) } : unavailable("no_data");
        break;
      }
      case "firstStart": {
        const earliest = new Map<string, number>();
        for (const session of inputs.sessions) {
          if (session.mode !== "work") continue;
          const day = inputs.sessionDay(session);
          if (day < from || day > to) continue;
          const startIso = new Date(new Date(session.completedAt).getTime() - session.minutes * 60_000).toISOString();
          const minute = inputs.minuteOf(startIso);
          earliest.set(day, Math.min(earliest.get(day) ?? Infinity, minute));
        }
        const values = [...earliest.values()];
        out[key] = values.length ? { value: Math.round(values.reduce((a, b) => a + b, 0) / values.length) } : unavailable("no_data");
        break;
      }
      case "trainingSessions":
        out[key] = inputs.bodySynced ? { value: (inputs.workouts ?? []).filter((w) => w.date >= from && w.date <= to).length } : unavailable("no_data");
        break;
      case "weighIns":
        out[key] = inputs.bodySynced ? { value: (inputs.bodyMetrics ?? []).filter((m) => m.date >= from && m.date <= to).length } : unavailable("no_data");
        break;
      case "weight7dMean": {
        const mean = inputs.bodySynced ? weight7dMean(inputs.bodyMetrics ?? [], to) : null;
        out[key] = mean === null ? unavailable("no_data") : { value: mean };
        break;
      }
      case "wakeLogged":
        out[key] = { value: inputs.days.filter((d) => d.date >= from && d.date <= to && d.checkin?.wakeTime).length };
        break;
      case "wakeWithinAnchor":
        out[key] = inputs.wakeAnchor ? { value: inputs.days.filter((d) => d.date >= from && d.date <= to && wakeWithinAnchor(d.checkin?.wakeTime, inputs.wakeAnchor!)).length } : unavailable("no_data");
        break;
      case "sleepHoursMean": {
        const hours = inputs.days.filter((d) => d.date >= from && d.date <= to).map((d) => sleepHoursOf(d.checkin)).filter((v): v is number => v !== null);
        out[key] = hours.length ? { value: Number((hours.reduce((a, b) => a + b, 0) / hours.length).toFixed(2)) } : unavailable("no_data");
        break;
      }
      case "energyMean": {
        const ratings = inputs.days.filter((d) => d.date >= from && d.date <= to).flatMap((d) => energyRatings(d));
        out[key] = ratings.length ? { value: Number((ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(2)) } : unavailable("no_data");
        break;
      }
      case "restDays": {
        const off = new Set(inputs.days.filter((d) => d.dayOff).map((d) => d.date));
        let count = 0;
        for (const day of days) {
          if (day >= inputs.today) continue; // a day still running isn't a rest day yet
          if (off.has(day) || minutesWhere(inputs, day, day, (track) => isPhdFocusTrack(track)) <= 120) count += 1;
        }
        out[key] = { value: count };
        break;
      }
      case "guideMeetings":
      case "daysSinceGuide":
      case "feedbackOpen":
      case "feedbackOldestOpenDays": {
        const guide = inputs.guide ? guideMetricValues(inputs.guide.meetings, inputs.guide.feedback, from, to, inputs.today, inputs.dayOf) : null;
        const value = guide ? guide[key] : null;
        out[key] = value === null || value === undefined ? unavailable("no_data") : { value };
        break;
      }
      case "degreeMinutes":
        out[key] = { value: degree };
        break;
      case "toolingMinutes":
        out[key] = { value: tooling };
        break;
      case "loadTotal":
        out[key] = { value: phd + degree + tooling };
        break;
      case "unclassified":
        out[key] = { value: unclassified };
        break;
      default:
        out[key] = unavailable("not_built_yet");
    }
  }
  return out;
}

/** The Monday-to-Sunday buckets (or single days) covering [from, to], each clipped to it. */
export function bucketRanges(from: string, to: string, granularity: "day" | "week", weekStartOf: (day: string) => string): { from: string; to: string }[] {
  if (granularity === "day") return eachDay(from, to).map((day) => ({ from: day, to: day }));
  const buckets: { from: string; to: string }[] = [];
  let cursor = from;
  while (cursor <= to && buckets.length < 60) {
    const weekEnd = addDaysToKey(weekStartOf(cursor), 6);
    const end = weekEnd < to ? weekEnd : to;
    buckets.push({ from: cursor, to: end });
    cursor = addDaysToKey(end, 1);
  }
  return buckets;
}

/** "07:42" for a minutes-after-midnight value, for display. */
export function formatClock(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** A metric value for display: minutes as "3h 20m", ratios as percent, clock times as "07:42". null is "—". */
export function formatMetricValue(value: number | null | undefined, unit: MetricUnit): string {
  if (value === null || value === undefined) return "—";
  switch (unit) {
    case "min": {
      const rounded = Math.round(value);
      return rounded >= 60 ? `${Math.floor(rounded / 60)}h${rounded % 60 ? ` ${rounded % 60}m` : ""}` : `${rounded}m`;
    }
    case "ratio":
      return `${Math.round(value * 100)}%`;
    case "clock":
      return formatClock(value);
    case "rating":
    case "hours":
    case "kg":
      return String(Math.round(value * 10) / 10);
    default:
      return String(Math.round(value * 10) / 10);
  }
}
