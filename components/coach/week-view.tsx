"use client";

import { Check, ChevronLeft, ChevronRight, Pencil, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useCoachData } from "@/hooks/use-coach-data";
import { gradeOf, mondayOf, perWeekBaseline, targetRowViews, weekProgress, type Grade, type TargetRowView } from "@/lib/coach";
import { addDaysToKey } from "@/lib/dates";
import { saveWeeklyTargets, setSessionTrack } from "@/lib/firestore";
import { computeMetrics, formatMetricValue, METRIC_BY_KEY, METRIC_DEFS, type MetricUnit, type MetricValue } from "@/lib/metrics";
import { isPhdFocusTrack, TRACK_LABELS, TRACKS } from "@/lib/track";
import type { PomodoroSession, Track } from "@/types";

const REASON_TEXT: Record<string, string> = {
  module_disabled: "That module is off.",
  not_built_yet: "Not tracked yet: its source arrives in a later phase.",
  no_data: "Nothing to measure this week yet."
};

const longDate = (key: string) => new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });

export function GradeChip({ label, grade }: { label: string; grade: Grade }) {
  const tooltip =
    grade.detail.length === 0
      ? "No rubric yet. The criteria (ledger §3 / butler-v3 §5) are set in Settings → Coach or over MCP (update_coach_settings)."
      : grade.detail.map((entry) => `${entry.grade}${entry.met ? " ✓" : ""}: ${entry.criteria.map((c) => `${c.met === null ? "?" : c.met ? "✓" : "✗"} ${c.label}`).join("; ")}`).join("\n");
  return (
    <span className="inline-flex items-center gap-2 rounded-md border border-ink-200 px-3 py-1.5 text-sm dark:border-ink-700" title={tooltip}>
      <span className="label">{label}</span>
      <span className="text-lg font-semibold">{grade.grade ?? "—"}</span>
      {grade.grade === null ? <span className="text-xs text-ink-500">{grade.reason === "no_rubric" ? "no rubric yet" : grade.reason === "missing_metric" ? "needs data" : "below the lowest grade"}</span> : null}
    </span>
  );
}

function PaceBar({ row, elapsedShare }: { row: TargetRowView; elapsedShare: number }) {
  if (row.actual === null || row.target <= 0) return <span className="text-xs text-ink-500" title={REASON_TEXT[row.reason ?? ""] ?? ""}>{row.reason ? "n/a" : "—"}</span>;
  const progress = Math.min(1, row.actual / row.target);
  return (
    <div className="min-w-[8rem]">
      <div className="relative h-2 rounded-full bg-ink-100 dark:bg-ink-800" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
        <div className={`h-2 rounded-full ${row.onPace ? "bg-moss-600" : "bg-amberline"}`} style={{ width: `${progress * 100}%` }} />
        <div className="absolute -top-0.5 h-3 w-px bg-ink-500" style={{ left: `${Math.min(1, elapsedShare) * 100}%` }} title="Where the week's pace says you'd be by now" />
      </div>
      <p className="mt-0.5 text-[11px] text-ink-500">{row.remaining === 0 ? "target met" : `need ${formatMetricValue(row.remaining, row.unit as MetricUnit)} more`}</p>
    </div>
  );
}

function Sparkline({ values, targets, marker, unit }: { values: (number | null)[]; targets: (number | null)[]; marker?: number | null; unit: MetricUnit }) {
  const all = [...values, ...targets, marker ?? null].filter((v): v is number => v !== null);
  const max = Math.max(1, ...all);
  const w = 160;
  const h = 44;
  const barW = w / values.length;
  const y = (v: number) => h - (v / max) * (h - 4) - 2;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-11 w-40" role="img" aria-label={`Last ${values.length} weeks: ${values.map((v) => formatMetricValue(v, unit)).join(", ")}`}>
      {marker != null ? <line x1={0} x2={w} y1={y(marker)} y2={y(marker)} stroke="currentColor" strokeDasharray="3 3" className="text-ink-400" /> : null}
      {values.map((v, i) => (v === null ? null : <rect key={i} x={i * barW + 2} width={barW - 4} y={y(v)} height={h - y(v)} rx={2} className={i === values.length - 1 ? "fill-moss-600" : "fill-moss-300 dark:fill-moss-700"} />))}
      {targets.map((t, i) => (t === null ? null : <line key={i} x1={i * barW + 1} x2={i * barW + barW - 1} y1={y(t)} y2={y(t)} stroke="currentColor" strokeWidth={2} className="text-amberline" />))}
    </svg>
  );
}

export function CoachWeek() {
  const { user } = useAuth();
  const { inputs, sessions, targets, activity, coach, loading } = useCoachData();
  const thisMonday = mondayOf(inputs.today);
  const [weekStart, setWeekStart] = useState(thisMonday);
  const [editing, setEditing] = useState<Record<string, string> | null>(null);
  const [openMetric, setOpenMetric] = useState<string | null>(null);

  const sunday = addDaysToKey(weekStart, 6);
  const progress = weekProgress(weekStart, inputs.today);
  const elapsedShare = (7 - progress.daysLeft) / 7;
  const actuals = useMemo(() => {
    const through = weekProgress(weekStart, inputs.today).elapsedThrough;
    return computeMetrics(inputs, weekStart, through < weekStart ? weekStart : through);
  }, [inputs, weekStart]);
  const baseline = useMemo(() => computeMetrics(inputs, addDaysToKey(weekStart, -14), addDaysToKey(weekStart, -1)), [inputs, weekStart]);
  const doc = targets.find((item) => item.id === weekStart);
  const live = doc && doc.status !== "dismissed" ? doc : undefined;
  const rows = live ? targetRowViews(live, actuals, coach.finalTargets, progress) : null;
  const grades = useMemo(() => {
    const pick = (group: "phd" | "life") => Object.fromEntries(METRIC_DEFS.filter((d) => d.group === group).map((d) => [d.key, actuals[d.key] as MetricValue]));
    return { phd: gradeOf(coach.rubrics.phd, pick("phd")), life: gradeOf(coach.rubrics.life, pick("life")) };
  }, [actuals, coach.rubrics]);

  const weekSessions = useMemo(() => sessions.filter((s) => s.mode === "work" && inputs.sessionDay(s) >= weekStart && inputs.sessionDay(s) <= sunday), [sessions, inputs, weekStart, sunday]);
  const unclassified = weekSessions.filter((s) => !s.track);
  const butlerLog = activity.filter((a) => a.actingAs === "butler" && a.at.slice(0, 10) >= weekStart && a.at.slice(0, 10) <= addDaysToKey(sunday, 1));

  const history = useMemo(() => {
    const keys = ["phdFocus", "impl", "lit", "degreeMinutes"] as const;
    const weeks = Array.from({ length: 8 }, (_, i) => addDaysToKey(thisMonday, (i - 7) * 7));
    return keys.map((key) => ({
      key,
      values: weeks.map((start) => {
        const end = addDaysToKey(start, 6);
        if (start > inputs.today) return null;
        return computeMetrics(inputs, start, end < inputs.today ? end : inputs.today, [key])[key].value;
      }),
      targets: weeks.map((start) => targets.find((t) => t.id === start && (t.status === "accepted" || t.status === "adjusted"))?.rows.find((r) => r.metric === key)?.target ?? null),
      marker: coach.baselineB0?.values[key] ?? null
    }));
  }, [inputs, targets, thisMonday, coach.baselineB0]);

  function contributing(metric: string): PomodoroSession[] {
    const match = (track?: Track) => {
      if (metric === "phdFocus") return isPhdFocusTrack(track);
      if (metric === "impl") return track === "impl" || track === "code";
      if (metric === "lit") return track === "lit";
      if (metric === "codeSessions") return track === "code";
      if (metric === "degreeMinutes") return track === "degree";
      if (metric === "toolingMinutes") return track === "tooling";
      if (metric === "loadTotal") return isPhdFocusTrack(track) || track === "degree" || track === "tooling";
      return false;
    };
    return weekSessions.filter((s) => match(s.track));
  }

  async function accept() {
    if (!user || !live) return;
    const rowsOut = live.rows.map((row) => {
      const edited = editing?.[row.metric];
      const n = edited === undefined || edited === "" ? row.target : Number(edited);
      return { ...row, target: Number.isFinite(n) && n >= 0 ? n : row.target };
    });
    const changed = rowsOut.some((row, i) => row.target !== live.rows[i].target);
    await saveWeeklyTargets(user.uid, weekStart, { rows: rowsOut, status: changed ? "adjusted" : "accepted", acceptedAt: new Date().toISOString() });
    setEditing(null);
  }

  async function dismiss() {
    if (!user) return;
    await saveWeeklyTargets(user.uid, weekStart, { status: "dismissed", dismissedAt: new Date().toISOString() });
    setEditing(null);
  }

  function renderTable(group: "phd" | "life") {
    const defs = METRIC_DEFS.filter((d) => d.group === group);
    const body = (rows ?? []).filter((r) => r.group === group);
    const withoutTarget = !rows ? defs.filter((d) => actuals[d.key]?.reason !== "module_disabled" && (actuals[d.key]?.value !== null || baseline[d.key]?.value !== null) && d.key !== "unclassified") : [];
    if (rows ? body.length === 0 : withoutTarget.length === 0) return null;
    return (
      <section key={group} className="card overflow-x-auto p-0">
        <h2 className="border-b border-ink-100 px-4 py-2 text-sm font-semibold dark:border-ink-800">{group === "phd" ? "PhD" : "Life"}</h2>
        <table className="w-full text-sm">
          <thead>
            <tr className="label text-left">
              <th className="px-4 py-2 font-semibold">Metric</th>
              <th className="px-2 py-2 text-right font-semibold" title="The 14 completed days before the week, as a per-week figure">Baseline</th>
              <th className="px-2 py-2 text-right font-semibold">Target</th>
              <th className="px-2 py-2 text-right font-semibold" title="Where the ramp is heading">Final</th>
              <th className="px-2 py-2 text-right font-semibold">So far</th>
              <th className="px-4 py-2 font-semibold">Pace</th>
            </tr>
          </thead>
          <tbody>
            {rows
              ? body.map((row) => {
                  const canExpand = contributing(row.metric).length > 0 || ["phdFocus", "impl", "lit", "degreeMinutes", "toolingMinutes", "loadTotal", "codeSessions"].includes(row.metric);
                  const unit = row.unit as MetricUnit;
                  return (
                    <RowFragment key={row.metric} open={openMetric === row.metric} detail={canExpand ? contributing(row.metric) : []} unit={unit}>
                      <tr className={`border-t border-ink-100 dark:border-ink-800 ${canExpand ? "cursor-pointer hover:bg-ink-50 dark:hover:bg-ink-800/50" : ""}`} onClick={() => canExpand && setOpenMetric(openMetric === row.metric ? null : row.metric)}>
                        <td className="px-4 py-2" title={METRIC_BY_KEY[row.metric]?.definition}>{row.label}</td>
                        <td className="px-2 py-2 text-right tabular-nums text-ink-500">{formatMetricValue(row.baseline, unit)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">
                          {editing && live?.status === "proposed" ? (
                            <input className="input w-20 py-1 text-right" inputMode="decimal" value={editing[row.metric] ?? String(row.target)} onChange={(e) => setEditing({ ...editing, [row.metric]: e.target.value })} onClick={(e) => e.stopPropagation()} aria-label={`${row.label} target`} />
                          ) : (
                            <span title={row.rule ?? ""}>{formatMetricValue(row.target, unit)}</span>
                          )}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-ink-500">{formatMetricValue(row.final, unit)}</td>
                        <td className="px-2 py-2 text-right tabular-nums" title={REASON_TEXT[row.reason ?? ""] ?? ""}>{formatMetricValue(row.actual, unit)}</td>
                        <td className="px-4 py-2"><PaceBar row={row} elapsedShare={elapsedShare} /></td>
                      </tr>
                    </RowFragment>
                  );
                })
              : withoutTarget.map((def) => (
                  <tr key={def.key} className="border-t border-ink-100 dark:border-ink-800">
                    <td className="px-4 py-2" title={def.definition}>{def.label}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-ink-500">{formatMetricValue(perWeekBaseline(def.key, baseline[def.key] ?? { value: null }), def.unit)}</td>
                    <td className="px-2 py-2 text-right text-ink-500">—</td>
                    <td className="px-2 py-2 text-right tabular-nums text-ink-500">{formatMetricValue(coach.finalTargets[def.key], def.unit)}</td>
                    <td className="px-2 py-2 text-right tabular-nums" title={REASON_TEXT[actuals[def.key]?.reason ?? ""] ?? ""}>{formatMetricValue(actuals[def.key]?.value, def.unit)}</td>
                    <td className="px-4 py-2 text-xs text-ink-500">{actuals[def.key]?.reason === "not_built_yet" ? "not tracked yet" : ""}</td>
                  </tr>
                ))}
          </tbody>
        </table>
      </section>
    );
  }

  const unclassifiedMinutes = unclassified.reduce((sum, s) => sum + s.minutes, 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1">
          <button className="btn-secondary px-2 py-1.5" onClick={() => { setWeekStart(addDaysToKey(weekStart, -7)); setEditing(null); }} aria-label="Previous week"><ChevronLeft className="h-4 w-4" /></button>
          <span className="px-2 text-sm font-medium" data-testid="coach-week-label">{longDate(weekStart)} – {longDate(sunday)}{weekStart === thisMonday ? " (this week)" : ""}</span>
          <button className="btn-secondary px-2 py-1.5" onClick={() => { setWeekStart(addDaysToKey(weekStart, 7)); setEditing(null); }} disabled={weekStart >= addDaysToKey(thisMonday, 7)} aria-label="Next week"><ChevronRight className="h-4 w-4" /></button>
        </div>
        {weekStart !== thisMonday ? <GradeChip label="PhD" grade={grades.phd} /> : null}
        {weekStart !== thisMonday ? <GradeChip label="Life" grade={grades.life} /> : null}
      </div>

      {live?.status === "proposed" ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-amberline/40 bg-amberline/10 p-3 text-sm" data-testid="proposed-banner">
          <p className="flex-1">
            <strong>{live.proposedBy === "butler" ? "Butler" : "You"}</strong> proposed these targets for the week of {longDate(weekStart)}.{live.note ? <> <span className="text-ink-600 dark:text-ink-300">{live.note}</span></> : null}
          </p>
          <button className="btn-primary py-1.5 text-xs" onClick={() => void accept()}><Check className="h-3.5 w-3.5" />{editing ? "Accept edited" : "Accept"}</button>
          {editing ? (
            <button className="btn-secondary py-1.5 text-xs" onClick={() => setEditing(null)}>Cancel edit</button>
          ) : (
            <button className="btn-secondary py-1.5 text-xs" onClick={() => setEditing({})}><Pencil className="h-3.5 w-3.5" />Edit</button>
          )}
          <button className="btn-secondary py-1.5 text-xs" onClick={() => void dismiss()}><X className="h-3.5 w-3.5" />Dismiss</button>
        </div>
      ) : live ? (
        <p className="text-xs text-ink-500">Targets {live.status}{live.acceptedAt ? ` on ${live.acceptedAt.slice(0, 10)}` : ""}{live.note ? ` · ${live.note}` : ""}. {progress.daysLeft} day{progress.daysLeft === 1 ? "" : "s"} left.</p>
      ) : (
        <p className="text-sm text-ink-500">
          No targets for this week{doc?.status === "dismissed" ? " (the last proposal was dismissed)" : ""}. Butler proposes them over MCP (<code>propose_week_targets</code>) and you accept them here. Until then, the figures below are this week so far.
        </p>
      )}

      {loading ? <p className="text-sm text-ink-500">Loading…</p> : null}
      <div className="grid gap-5 xl:grid-cols-2">
        {renderTable("phd")}
        {renderTable("life")}
      </div>

      {unclassifiedMinutes > 0 ? (
        <section className="card p-4" data-testid="unclassified-panel">
          <h2 className="mb-1 text-sm font-semibold">Unclassified: {formatMetricValue(unclassifiedMinutes, "min")} this week</h2>
          <p className="mb-3 text-xs text-ink-500">These sessions have no track, so they count toward no figure above. One tap fixes it.</p>
          <ul className="divide-y divide-ink-100 text-sm dark:divide-ink-800">
            {unclassified.slice(0, 15).map((session) => (
              <li key={session.id} className="flex flex-wrap items-center gap-2 py-1.5">
                <span className="min-w-0 flex-1 truncate">{session.label}</span>
                <span className="text-xs tabular-nums text-ink-500">{inputs.sessionDay(session).slice(5)} · {session.minutes}m</span>
                <select className="input w-auto py-1 text-xs" value="" aria-label={`Track for ${session.label}`} onChange={(e) => user && e.target.value && void setSessionTrack(user.uid, session.id, e.target.value as Track)}>
                  <option value="">Set track…</option>
                  {TRACKS.map((track) => <option key={track} value={track}>{TRACK_LABELS[track]}</option>)}
                </select>
              </li>
            ))}
          </ul>
          {unclassified.length > 15 ? <p className="mt-2 text-xs text-ink-500">…and {unclassified.length - 15} more.</p> : null}
        </section>
      ) : null}

      <section className="card p-4">
        <h2 className="mb-3 text-sm font-semibold">Last 8 weeks</h2>
        <div className="flex flex-wrap gap-6">
          {history.map((item) => {
            const def = METRIC_BY_KEY[item.key];
            return (
              <div key={item.key}>
                <p className="label mb-1">{def.label}</p>
                <Sparkline values={item.values} targets={item.targets} marker={item.marker} unit={def.unit} />
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-ink-500">Bars: what you did. Amber ticks: the accepted target. Dashed line: the B0 baseline, once set.</p>
      </section>

      {butlerLog.length > 0 ? (
        <details className="card p-4 text-sm">
          <summary className="cursor-pointer font-semibold">Butler changes this week ({butlerLog.length})</summary>
          <ul className="mt-2 space-y-1 text-xs text-ink-600 dark:text-ink-300">
            {butlerLog.slice(0, 30).map((entry) => (
              <li key={entry.id}>{entry.at.slice(5, 16).replace("T", " ")} · {entry.tool}{entry.title ? ` · ${entry.title}` : ""}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** A table row with an optional drawer under it listing the sessions behind the figure. */
function RowFragment({ children, open, detail, unit }: { children: React.ReactNode; open: boolean; detail: PomodoroSession[]; unit: MetricUnit }) {
  return (
    <>
      {children}
      {open ? (
        <tr className="bg-ink-50 dark:bg-ink-950/40">
          <td colSpan={6} className="px-4 py-2">
            {detail.length === 0 ? (
              <p className="text-xs text-ink-500">No sessions behind this figure yet this week.</p>
            ) : (
              <ul className="space-y-0.5 text-xs">
                {detail.map((session) => (
                  <li key={session.id} className="flex gap-3">
                    <span className="w-14 tabular-nums text-ink-500">{(session.dayKey ?? session.completedAt).slice(5, 10)}</span>
                    <span className="min-w-0 flex-1 truncate">{session.label}</span>
                    <span className="text-ink-500">{session.track ? TRACK_LABELS[session.track] : ""}</span>
                    <span className="w-12 text-right tabular-nums">{unit === "count" ? "1" : `${session.minutes}m`}</span>
                  </li>
                ))}
              </ul>
            )}
          </td>
        </tr>
      ) : null}
    </>
  );
}
