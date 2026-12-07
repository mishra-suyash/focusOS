/**
 * plan/23 §3 — the pure half of Coach → Week: week arithmetic, baselines, pace and grades. The Coach page
 * and the MCP tools both read the weekly targets through here, so what Butler is told is what the owner sees.
 */
import { getDay, parseISO } from "date-fns";
import { addDaysToKey } from "@/lib/dates";
import { isAdditiveMetric, METRIC_BY_KEY, type MetricValue } from "@/lib/metrics";
import type { CoachSettings, GradeRubric, WeekTargetRow, WeeklyTargets } from "@/types";

export const COACH_DEFAULTS = { wakeAnchor: "07:00", rampMaxStepPct: 10, advanceThreshold: 0.8, guideName: "NGS", butlerMayEnableModules: false } as const;

export function coachSettingsOf(coach: CoachSettings | undefined) {
  return {
    finalTargets: coach?.finalTargets ?? {},
    wakeAnchor: coach?.wakeAnchor ?? COACH_DEFAULTS.wakeAnchor,
    rampMaxStepPct: coach?.rampMaxStepPct ?? COACH_DEFAULTS.rampMaxStepPct,
    advanceThreshold: coach?.advanceThreshold ?? COACH_DEFAULTS.advanceThreshold,
    guideName: coach?.guideName ?? COACH_DEFAULTS.guideName,
    butlerMayEnableModules: coach?.butlerMayEnableModules ?? COACH_DEFAULTS.butlerMayEnableModules,
    baselineB0: coach?.baselineB0 ?? null,
    rubrics: coach?.rubrics ?? {}
  };
}

/** The Monday of the week `dateKey` is in. */
export function mondayOf(dateKey: string): string {
  const day = getDay(parseISO(dateKey)); // 0 = Sunday
  return addDaysToKey(dateKey, -((day + 6) % 7));
}

export function isMonday(dateKey: string): boolean {
  return getDay(parseISO(dateKey)) === 1;
}

/** Days of the week `weekStart` that fall in [weekStart, min(Sunday, throughDay)], and how many remain after `throughDay`. */
export function weekProgress(weekStart: string, today: string): { elapsedThrough: string; daysLeft: number } {
  const sunday = addDaysToKey(weekStart, 6);
  const elapsedThrough = today > sunday ? sunday : today < weekStart ? addDaysToKey(weekStart, -1) : today;
  const daysLeft = today >= sunday ? 0 : today < weekStart ? 7 : Math.round((parseISO(sunday).getTime() - parseISO(today).getTime()) / 86_400_000);
  return { elapsedThrough, daysLeft };
}

/** A baseline over the 14 completed days before the week, as a per-week figure so it compares with weekly targets. */
export function perWeekBaseline(metric: string, value: MetricValue): number | null {
  if (value.value === null) return null;
  return isAdditiveMetric(metric) ? Math.round((value.value / 2) * 10) / 10 : value.value;
}

export interface TargetRowView {
  metric: string;
  label: string;
  group: "phd" | "life";
  unit: string;
  baseline: number | null;
  lastTarget: number | null;
  lastActual: number | null;
  target: number;
  final: number | null;
  rule: string | null;
  actual: number | null;
  /** Why `actual` is null, when it is. */
  reason?: string;
  /** What is still needed this week; 0 when met. Null when the actual is unknown. */
  remaining: number | null;
  /** On pace to meet the target at the current share of the week gone. Null when it can't be told. */
  onPace: boolean | null;
}

/** The week's target rows joined to live actuals. A metric whose module is off (null with module_disabled) is left out. */
export function targetRowViews(doc: Pick<WeeklyTargets, "rows">, actuals: Record<string, MetricValue>, finals: Record<string, number>, progress: { daysLeft: number }): TargetRowView[] {
  const elapsedShare = (7 - progress.daysLeft) / 7;
  return doc.rows
    .filter((row) => actuals[row.metric]?.reason !== "module_disabled")
    .map((row) => {
      const def = METRIC_BY_KEY[row.metric];
      const actual = actuals[row.metric]?.value ?? null;
      const remaining = actual === null ? null : Math.max(0, Math.round((row.target - actual) * 10) / 10);
      return {
        metric: row.metric,
        label: def?.label ?? row.metric,
        group: def?.group ?? "phd",
        unit: def?.unit ?? "count",
        baseline: row.baseline ?? null,
        lastTarget: row.lastTarget ?? null,
        lastActual: row.lastActual ?? null,
        target: row.target,
        final: row.final ?? finals[row.metric] ?? null,
        rule: row.rule ?? null,
        actual,
        ...(actuals[row.metric]?.reason ? { reason: actuals[row.metric]!.reason } : {}),
        remaining,
        onPace: actual === null ? null : actual >= row.target || (progress.daysLeft < 7 && actual >= row.target * elapsedShare * 0.9)
      };
    });
}

export interface Grade {
  grade: string | null;
  /** Why there's no grade: no rubric supplied yet, or no grade's criteria hold. */
  reason?: "no_rubric" | "no_grade_met" | "missing_metric";
  /** Per-grade criteria with whether each holds, for the hover. */
  detail: { grade: string; met: boolean; criteria: { label: string; met: boolean | null }[] }[];
}

/** First grade (best first) whose every criterion holds. A criterion on an unknown metric is unmet, never assumed. */
export function gradeOf(rubric: GradeRubric | undefined, values: Record<string, MetricValue>): Grade {
  if (!rubric?.grades?.length) return { grade: null, reason: "no_rubric", detail: [] };
  const detail = rubric.grades.map((entry) => {
    const criteria = entry.criteria.map((criterion) => {
      const actual = values[criterion.metric]?.value;
      const met = actual == null ? null : criterion.op === ">=" ? actual >= criterion.value : criterion.op === "<=" ? actual <= criterion.value : criterion.op === ">" ? actual > criterion.value : actual < criterion.value;
      return { label: criterion.label ?? `${criterion.metric} ${criterion.op} ${criterion.value}`, met };
    });
    return { grade: entry.grade, met: criteria.every((c) => c.met === true), criteria };
  });
  const first = detail.find((entry) => entry.met);
  return first ? { grade: first.grade, detail } : { grade: null, reason: detail.some((d) => d.criteria.some((c) => c.met === null)) ? "missing_metric" : "no_grade_met", detail };
}

/** Rows as stored: only what a caller may set, everything else is filled in server-side. */
export function cleanRows(rows: Pick<WeekTargetRow, "metric" | "target" | "rule">[]): { rows: Pick<WeekTargetRow, "metric" | "target" | "rule">[]; unknown: string[] } {
  const seen = new Set<string>();
  const out: Pick<WeekTargetRow, "metric" | "target" | "rule">[] = [];
  const unknown: string[] = [];
  for (const row of rows) {
    if (!METRIC_BY_KEY[row.metric]) {
      unknown.push(row.metric);
      continue;
    }
    if (seen.has(row.metric)) continue;
    seen.add(row.metric);
    out.push({ metric: row.metric, target: row.target, ...(row.rule ? { rule: row.rule } : {}) });
  }
  return { rows: out, unknown };
}
