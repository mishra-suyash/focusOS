/**
 * plan/23 P1 — the Coach tools: module toggles, metrics, weekly targets, Coach settings, a session's
 * track, and `get_coach_week`, the one call Butler makes for the week. Butler's limits (spec §8) are
 * enforced here, on `as: "butler"`, not in the prompt.
 */
import { requireScopes, type McpServer } from "@modelcontextprotocol/server";
import { FieldValue } from "firebase-admin/firestore";
import { z } from "zod";
import { userCol } from "@/lib/admin-writes";
import { coachSettingsOf, cleanRows, gradeOf, isMonday, mondayOf, perWeekBaseline, targetRowViews, weekProgress } from "@/lib/coach";
import { addDaysToKey, zonedMinute } from "@/lib/dates";
import { CORE_MODULES, FEATURE_MODULES, moduleTogglePatch, PACK_MODULES, type ModuleId } from "@/lib/features";
import { actorInput, butlerNever, runWrite } from "@/lib/mcp/activity";
import { compact, fail, ok, type ToolContext } from "@/lib/mcp/context";
import { bucketRanges, computeMetrics, METRIC_BY_KEY, METRIC_DEFS, METRIC_KEYS, METRICS_VERSION, type MetricInputs, type MetricValue } from "@/lib/metrics";
import { TRACKS } from "@/lib/track";
import type { CoachSettings, DailySchedule, Day, Paper, PomodoroSession, Track, WeeklyTargets } from "@/types";

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const needsWrite = requireScopes("read", "write");
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "yyyy-MM-dd");
const idempotencyKey = z.string().max(200).optional().describe("Optional. Repeating a call with the same key returns the first result instead of writing twice.");
const SETTINGS_DOC = (uid: string) => userCol(uid, "meta").doc("settings");

/** Everything `computeMetrics` reads, from one person's data. Heavy (all sessions), so tools build it once per call. */
export async function metricInputs(ctx: ToolContext): Promise<MetricInputs> {
  const [frame, modules, sessions, schedules, days, papers] = await Promise.all([
    ctx.frame(),
    ctx.modules(),
    ctx.list<PomodoroSession>("pomodoroSessions"),
    ctx.list<DailySchedule>("dailySchedules"),
    ctx.list<Day>("days"),
    ctx.list<Paper>("papers")
  ]);
  return {
    sessions,
    sessionDay: (session) => frame.sessionDay(session as Pick<PomodoroSession, "dayKey" | "completedAt">),
    minuteOf: (iso) => zonedMinute(new Date(iso), frame.timeZone),
    dayOf: frame.at,
    schedules: schedules.map((schedule) => ({ dateKey: schedule.dateKey, slots: schedule.slots ?? [] })),
    days: days.map((day) => ({ date: day.date ?? day.id, dayOff: day.dayOff, review: day.review })),
    papers,
    modules,
    today: frame.today,
    scheduleDay: frame.scheduleDay,
    minute: frame.minute
  };
}

const valuesOf = (metrics: Record<string, MetricValue>) => Object.fromEntries(Object.entries(metrics).map(([key, metric]) => [key, metric.value]));
const reasonsOf = (metrics: Record<string, MetricValue>) => Object.fromEntries(Object.entries(metrics).filter(([, metric]) => metric.value === null).map(([key, metric]) => [key, metric.reason ?? "no_data"]));

/** The week's targets joined to live actuals, the previous week for `lastTarget`/`lastActual`, and a baseline from the 14 days before. */
async function weekView(ctx: ToolContext, inputs: MetricInputs, weekStart: string) {
  const settings = coachSettingsOf((await ctx.settings()).coach);
  const progress = weekProgress(weekStart, inputs.today);
  const sunday = addDaysToKey(weekStart, 6);
  const actuals = computeMetrics(inputs, weekStart, progress.elapsedThrough < weekStart ? weekStart : progress.elapsedThrough);
  const doc = await ctx.get<WeeklyTargets>("weeklyTargets", weekStart);
  const lastStart = addDaysToKey(weekStart, -7);
  const last = computeMetrics(inputs, lastStart, addDaysToKey(weekStart, -1));
  const lastDoc = await ctx.get<WeeklyTargets>("weeklyTargets", lastStart);
  const baseline = computeMetrics(inputs, addDaysToKey(weekStart, -14), addDaysToKey(weekStart, -1));
  return { settings, progress, sunday, actuals, doc, last, lastDoc, baseline };
}

export function registerCoachTools(server: McpServer, ctx: ToolContext) {
  // ---- modules (C8) ----
  server.registerTool(
    "get_modules",
    {
      title: "List FocusLab's modules",
      description: "Every module with whether it is on for this person, whether it is on by default, and whether Butler may switch it on. Core modules can't be turned off. Turn one on or off with set_module_enabled.",
      inputSchema: z.object({}),
      annotations: READ
    },
    async () => {
      const [enabled, settings] = await Promise.all([ctx.modules(), ctx.settings()]);
      const butlerMay = Boolean(settings.coach?.butlerMayEnableModules);
      return ok(
        Object.values(FEATURE_MODULES)
          .filter((module) => !module.hidden)
          .map((module) => ({
            key: module.id,
            label: module.label,
            enabled: enabled.has(module.id),
            default: Boolean(module.core || module.defaultOn || (!module.optIn && PACK_MODULES.everything.includes(module.id))),
            core: Boolean(module.core) || undefined,
            description: module.description,
            butlerMayEnable: module.id === "guideMeetings" ? butlerMay : undefined
          }))
          .map((module) => compact(module))
      );
    }
  );

  server.registerTool(
    "set_module_enabled",
    {
      title: "Turn a module on or off",
      description:
        "The person (no `as`) may turn any non-core module on or off. Butler (as: \"butler\") may do exactly one thing: turn guideMeetings ON, and only when the person has set butlerMayEnableModules in Coach settings (default off). Butler can never turn a module off. Turning a module off hides it and keeps its data; turning it on again restores everything. Every call is logged and shows a toast in the app.",
      inputSchema: z.object({ key: z.string(), enabled: z.boolean(), as: actorInput, idempotencyKey }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ key, enabled, as: actor, idempotencyKey: idem }) =>
      runWrite(
        ctx,
        "set_module_enabled",
        idem,
        async () => {
          const info = FEATURE_MODULES[key as ModuleId];
          if (!info || info.hidden) return fail(`No module "${key}". Call get_modules for the list.`);
          if (CORE_MODULES.includes(info.id)) return fail(`"${info.label}" is a core module and can't be turned off.`);
          const settings = await ctx.settings();
          if (actor === "butler") {
            if (!(info.id === "guideMeetings" && enabled)) return fail("Butler may only turn the Guide meetings module on, never off, and it can't change any other module or setting.");
            if (!settings.coach?.butlerMayEnableModules) return fail("The person hasn't allowed Butler to turn modules on (Coach settings: butlerMayEnableModules). Suggest it to them in one line instead.");
          }
          const before = (await ctx.modules()).has(info.id);
          const patch = moduleTogglePatch(settings, info.id, enabled);
          const by = actor === "butler" ? "butler" : "user";
          await SETTINGS_DOC(ctx.uid).set({ ...patch, moduleChange: { key: info.id, enabled, by, at: new Date().toISOString() }, updatedAt: new Date().toISOString() }, { merge: true });
          ctx.meter.writes += 1;
          return {
            result: { key: info.id, enabled, was: before, note: before === enabled ? "It was already that way." : `${info.label} is now ${enabled ? "on" : "off"}; the person sees a toast in the app.` },
            changes: [{ targetType: "module", targetId: info.id, title: info.label, before: { enabled: before }, after: { enabled } }]
          };
        },
        actor
      )
  );

  // ---- metrics (§1.3) ----
  server.registerTool(
    "get_metrics",
    {
      title: "Coach metrics",
      description: `The Coach metrics (metricsVersion ${METRICS_VERSION}) for a date range, by day or week. Keys: ${METRIC_KEYS.join(", ")}. A metric that can't be known returns null with a reason in \`reasons\` (module_disabled, not_built_yet, no_data), never 0. \`unclassified\` is minutes of sessions with no track: they count toward no other figure, so a large value means the others read low. Defaults to every key. At most 92 days.`,
      inputSchema: z.object({ from: dateKey, to: dateKey, keys: z.array(z.string()).max(40).optional(), granularity: z.enum(["day", "week"]).optional() }),
      annotations: READ
    },
    async ({ from, to, keys, granularity = "week" }) => {
      if (to < from) return fail("`to` must not be before `from`.");
      if (addDaysToKey(from, 92) < to) return fail("Ask for at most 92 days at a time.");
      const unknown = (keys ?? []).filter((key) => !METRIC_BY_KEY[key]);
      if (unknown.length) return fail(`Unknown metric(s): ${unknown.join(", ")}. Known: ${METRIC_KEYS.join(", ")}.`);
      const inputs = await metricInputs(ctx);
      const buckets = bucketRanges(from, to, granularity, mondayOf).map((range) => {
        const metrics = computeMetrics(inputs, range.from, range.to, keys ?? METRIC_KEYS);
        return compact({ from: range.from, to: range.to, values: valuesOf(metrics), reasons: Object.keys(reasonsOf(metrics)).length ? reasonsOf(metrics) : undefined });
      });
      return ok({ metricsVersion: METRICS_VERSION, from, to, granularity, units: Object.fromEntries(METRIC_DEFS.filter((def) => !keys || keys.includes(def.key)).map((def) => [def.key, def.unit])), buckets });
    }
  );

  // ---- a session's track ----
  server.registerTool(
    "set_session_track",
    {
      title: "Set a logged session's track",
      description: "Sets (or with track: null clears) the track of one logged focus session. The person's choice: it is never overwritten by a rule or the backfill. Refused with as: \"butler\".",
      inputSchema: z.object({ sessionId: z.string(), track: z.enum(TRACKS as [Track, ...Track[]]).nullable(), as: actorInput, idempotencyKey }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ sessionId, track, as: actor, idempotencyKey: idem }) =>
      runWrite(
        ctx,
        "set_session_track",
        idem,
        async () => {
          const refused = butlerNever(actor, "set or override a session's track");
          if (refused) return fail(refused);
          const session = await ctx.get<PomodoroSession>("pomodoroSessions", sessionId);
          if (!session) return fail(`No session ${sessionId}.`);
          await userCol(ctx.uid, "pomodoroSessions").doc(sessionId).update(track ? { track, trackSource: "user" } : { track: FieldValue.delete(), trackSource: FieldValue.delete() });
          ctx.meter.writes += 1;
          return { result: { sessionId, label: session.label, track, was: session.track ?? null }, changes: [{ targetType: "session", targetId: sessionId, title: session.label, before: { track: session.track ?? null }, after: { track } }] };
        },
        actor
      )
  );

  // ---- Coach settings ----
  server.registerTool(
    "get_coach_settings",
    {
      title: "Coach settings",
      description: "The Coach tab's settings: final targets per metric, the wake-time anchor, the ramp's step cap and advance threshold, the guide's name, whether Butler may enable the Guide meetings module, the B0 baseline snapshot and the grade rubrics (empty until the person supplies them).",
      inputSchema: z.object({}),
      annotations: READ
    },
    async () => ok(coachSettingsOf((await ctx.settings()).coach))
  );

  const criterion = z.object({ metric: z.string(), op: z.enum([">=", "<=", ">", "<"]), value: z.number(), label: z.string().max(200).optional() });
  const rubric = z.object({ grades: z.array(z.object({ grade: z.string().max(10), criteria: z.array(criterion).min(1).max(20) })).min(1).max(12) });
  server.registerTool(
    "update_coach_settings",
    {
      title: "Change Coach settings",
      description: "The person only; refused with as: \"butler\". Only the fields you pass change. finalTargets merges per metric (pass null for a metric to remove it). baselineB0 can be set once; pass replaceBaselineB0: true to overwrite it. rubrics.phd / rubrics.life list grades best-first, each with criteria on metric keys.",
      inputSchema: z.object({
        finalTargets: z.record(z.string(), z.number().nullable()).optional(),
        wakeAnchor: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
        rampMaxStepPct: z.number().min(1).max(100).optional(),
        advanceThreshold: z.number().min(0.1).max(1).optional(),
        guideName: z.string().min(1).max(60).optional(),
        butlerMayEnableModules: z.boolean().optional(),
        baselineB0: z.record(z.string(), z.number().nullable()).optional(),
        replaceBaselineB0: z.boolean().optional(),
        rubrics: z.object({ phd: rubric.optional(), life: rubric.optional() }).optional(),
        as: actorInput,
        idempotencyKey
      }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ as: actor, idempotencyKey: idem, finalTargets, baselineB0, replaceBaselineB0, rubrics, ...rest }) =>
      runWrite(
        ctx,
        "update_coach_settings",
        idem,
        async () => {
          const refused = butlerNever(actor, "change Coach settings");
          if (refused) return fail(refused);
          const current = coachSettingsOf((await ctx.settings()).coach);
          const unknownMetric = [...Object.keys(finalTargets ?? {}), ...Object.keys(baselineB0 ?? {})].filter((key) => !METRIC_BY_KEY[key]);
          if (unknownMetric.length) return fail(`Unknown metric(s): ${unknownMetric.join(", ")}.`);
          if (baselineB0 && current.baselineB0 && !replaceBaselineB0) return fail(`baselineB0 was already captured on ${current.baselineB0.capturedAt.slice(0, 10)}. Pass replaceBaselineB0: true to overwrite it.`);
          const finalsPatch = Object.fromEntries(Object.entries(finalTargets ?? {}).map(([key, value]) => [key, value === null ? FieldValue.delete() : value]));
          const plain: CoachSettings = {
            ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
            ...(baselineB0 ? { baselineB0: { capturedAt: new Date().toISOString(), values: baselineB0 } } : {}),
            ...(rubrics ? { rubrics: { ...current.rubrics, ...rubrics } } : {})
          };
          if (Object.keys(plain).length === 0 && !finalTargets) return fail("Nothing to change: pass at least one setting.");
          await SETTINGS_DOC(ctx.uid).set({ coach: { ...plain, ...(finalTargets ? { finalTargets: finalsPatch } : {}) }, updatedAt: new Date().toISOString() }, { merge: true });
          ctx.meter.writes += 1;
          const touched = [...Object.keys(plain), ...(finalTargets ? ["finalTargets"] : [])];
          const mergedFinals = { ...current.finalTargets };
          for (const [key, value] of Object.entries(finalTargets ?? {})) {
            if (value === null) delete mergedFinals[key];
            else mergedFinals[key] = value;
          }
          const after = { ...current, ...plain, ...(finalTargets ? { finalTargets: mergedFinals } : {}) };
          return {
            result: { updated: touched, settings: after },
            changes: [{ targetType: "coachSettings", targetId: "coach", title: "Coach settings", before: Object.fromEntries(touched.map((key) => [key, (current as Record<string, unknown>)[key] ?? null])), after: Object.fromEntries(touched.map((key) => [key, (after as Record<string, unknown>)[key] ?? null])) }]
          };
        },
        actor
      )
  );

  // ---- weekly targets (C5) ----
  server.registerTool(
    "get_week_targets",
    {
      title: "Weekly targets",
      description: "A week's targets (weekStart = its Monday; default this week) joined to live actuals: per metric the baseline (14 completed days before the week, as a per-week figure), last week's target and actual, this week's target, the final target, the actual so far, what's still needed and whether it is on pace. status: proposed (awaiting the person), accepted, adjusted (the person edited it) or dismissed (the person turned the proposal down). Metrics of a disabled module are left out. null if no targets exist for the week.",
      inputSchema: z.object({ weekStart: dateKey.optional() }),
      annotations: READ
    },
    async ({ weekStart }) => {
      const inputs = await metricInputs(ctx);
      const start = weekStart ?? mondayOf(inputs.today);
      if (!isMonday(start)) return fail(`${start} isn't a Monday; weekStart is the week's Monday.`);
      const view = await weekView(ctx, inputs, start);
      return ok(
        compact({
          metricsVersion: METRICS_VERSION,
          weekStart: start,
          weekEnd: view.sunday,
          daysLeft: view.progress.daysLeft,
          status: view.doc?.status ?? null,
          proposedBy: view.doc?.proposedBy,
          note: view.doc?.note,
          rows: view.doc ? targetRowViews(view.doc, view.actuals, view.settings.finalTargets, view.progress) : null,
          noTargets: view.doc ? undefined : "No targets for this week yet. propose_week_targets creates a proposal the person accepts.",
          baselineMetrics: view.doc ? undefined : Object.fromEntries(Object.entries(view.baseline).map(([key, value]) => [key, perWeekBaseline(key, value)]))
        })
      );
    }
  );

  server.registerTool(
    "propose_week_targets",
    {
      title: "Propose a week's targets",
      description:
        "Proposes targets for a week (weekStart = a Monday, this week or later): rows of {metric, target, rule?}. The baseline, last week's target and actual are filled in for you. It appears in the app as a banner the person accepts, edits or dismisses. Refused if the week is already accepted or adjusted (a dismissed or still-proposed one is replaced), except that Butler may replace its own accepted proposal with supersede: true (never one the person adjusted). Rows for a metric whose module is off are dropped and named in the result.",
      inputSchema: z.object({
        weekStart: dateKey,
        rows: z.array(z.object({ metric: z.string(), target: z.number().min(0), rule: z.string().max(300).optional() })).min(1).max(40),
        note: z.string().max(500).optional(),
        supersede: z.boolean().optional(),
        as: actorInput,
        idempotencyKey
      }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ weekStart, rows, note, supersede, as: actor, idempotencyKey: idem }) =>
      runWrite(
        ctx,
        "propose_week_targets",
        idem,
        async () => {
          const inputs = await metricInputs(ctx);
          if (!isMonday(weekStart)) return fail(`${weekStart} isn't a Monday; weekStart is the week's Monday.`);
          if (weekStart < mondayOf(inputs.today)) return fail("That week has already started and gone; propose this week or a later one.");
          const { rows: cleaned, unknown } = cleanRows(rows);
          if (unknown.length) return fail(`Unknown metric(s): ${unknown.join(", ")}. Known: ${METRIC_KEYS.join(", ")}.`);
          const view = await weekView(ctx, inputs, weekStart);
          const existing = view.doc;
          if (existing && existing.status !== "proposed" && existing.status !== "dismissed") {
            const mayReplace = actor === "butler" && existing.proposedBy === "butler" && existing.status === "accepted" && supersede === true;
            if (!mayReplace) return fail(`The targets for ${weekStart} are already ${existing.status}${existing.status === "adjusted" ? " (the person changed them)" : ""}. ${actor === "butler" ? "Butler may replace only its own accepted proposal, with supersede: true." : "Ask the person to change them in the app."}`);
          }
          const kept = cleaned.filter((row) => view.actuals[row.metric]?.reason !== "module_disabled");
          const dropped = cleaned.filter((row) => view.actuals[row.metric]?.reason === "module_disabled").map((row) => row.metric);
          if (kept.length === 0) return fail("Every metric you listed belongs to a module that is off.");
          const now = new Date().toISOString();
          const doc: Omit<WeeklyTargets, "id"> = {
            weekStart,
            status: "proposed",
            proposedBy: actor === "butler" ? "butler" : "user",
            ...(note ? { note } : {}),
            rows: kept.map((row) => ({
              ...row,
              baseline: perWeekBaseline(row.metric, view.baseline[row.metric] ?? { value: null }),
              lastTarget: view.lastDoc?.rows.find((r) => r.metric === row.metric)?.target ?? null,
              lastActual: view.last[row.metric]?.value ?? null,
              ...(view.settings.finalTargets[row.metric] !== undefined ? { final: view.settings.finalTargets[row.metric] } : {})
            })),
            createdAt: existing?.createdAt ?? now,
            updatedAt: now
          };
          await userCol(ctx.uid, "weeklyTargets").doc(weekStart).set(doc);
          ctx.meter.writes += 1;
          return {
            result: compact({ weekStart, status: "proposed", rows: doc.rows.length, dropped: dropped.length ? `Left out (module off): ${dropped.join(", ")}` : undefined, superseded: existing ? `Replaced the ${existing.status} proposal.` : undefined, note: "Not in force until the person accepts it in Coach → Week." }),
            changes: [{ targetType: "weeklyTargets", targetId: weekStart, title: `Targets for week of ${weekStart}`, before: existing ? { status: existing.status, rows: existing.rows.length } : null, after: { status: "proposed", rows: doc.rows.length } }]
          };
        },
        actor
      )
  );

  server.registerTool(
    "accept_week_targets",
    {
      title: "Accept a week's targets",
      description: "The person only; refused with as: \"butler\". Accepts the proposed targets for the week; pass edits (metric → new target) to change some first, which makes the status \"adjusted\".",
      inputSchema: z.object({ weekStart: dateKey, edits: z.record(z.string(), z.number().min(0)).optional(), as: actorInput, idempotencyKey }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ weekStart, edits, as: actor, idempotencyKey: idem }) =>
      runWrite(
        ctx,
        "accept_week_targets",
        idem,
        async () => {
          const refused = butlerNever(actor, "accept or edit weekly targets");
          if (refused) return fail(refused);
          const doc = await ctx.get<WeeklyTargets>("weeklyTargets", weekStart);
          if (!doc) return fail(`No targets for ${weekStart}.`);
          const unknown = Object.keys(edits ?? {}).filter((metric) => !doc.rows.some((row) => row.metric === metric));
          if (unknown.length) return fail(`Not in this week's targets: ${unknown.join(", ")}.`);
          const rows = doc.rows.map((row) => (edits && row.metric in edits ? { ...row, target: edits[row.metric] } : row));
          const changed = rows.some((row, i) => row.target !== doc.rows[i].target);
          const now = new Date().toISOString();
          await userCol(ctx.uid, "weeklyTargets").doc(weekStart).set({ rows, status: changed || doc.status === "adjusted" ? "adjusted" : "accepted", acceptedAt: now, updatedAt: now }, { merge: true });
          ctx.meter.writes += 1;
          return { result: { weekStart, status: changed || doc.status === "adjusted" ? "adjusted" : "accepted" }, changes: [{ targetType: "weeklyTargets", targetId: weekStart, title: `Targets for week of ${weekStart}`, before: { status: doc.status }, after: { status: changed ? "adjusted" : "accepted" } }] };
        },
        actor
      )
  );

  // ---- one call for Butler ----
  server.registerTool(
    "get_coach_week",
    {
      title: "The Coach view of a week",
      description:
        "One call for the week (weekStart = its Monday; default this week): the targets joined to actuals, every metric's value for the week and for the 14 days before it, focus minutes by track, the PhD and Life grades (null with a reason until the person has supplied the rubrics), and `modules`. Parts that aren't built yet say so (`notBuilt`) rather than showing zeros. Guide-meeting figures appear only while that module is on.",
      inputSchema: z.object({ weekStart: dateKey.optional() }),
      annotations: READ
    },
    async ({ weekStart }) => {
      const inputs = await metricInputs(ctx);
      const start = weekStart ?? mondayOf(inputs.today);
      if (!isMonday(start)) return fail(`${start} isn't a Monday; weekStart is the week's Monday.`);
      const view = await weekView(ctx, inputs, start);
      const byTrack: Record<string, number> = {};
      for (const session of inputs.sessions) {
        if (session.mode !== "work") continue;
        const day = inputs.sessionDay(session);
        if (day < start || day > view.sunday) continue;
        const key = session.track ?? "unclassified";
        byTrack[key] = (byTrack[key] ?? 0) + session.minutes;
      }
      const rubrics = view.settings.rubrics;
      const phdValues = Object.fromEntries(METRIC_DEFS.filter((d) => d.group === "phd").map((d) => [d.key, view.actuals[d.key] ?? { value: null }]));
      const lifeValues = Object.fromEntries(METRIC_DEFS.filter((d) => d.group === "life").map((d) => [d.key, view.actuals[d.key] ?? { value: null }]));
      const modules = [...inputs.modules].filter((id) => !CORE_MODULES.includes(id));
      return ok(
        compact({
          metricsVersion: METRICS_VERSION,
          weekStart: start,
          weekEnd: view.sunday,
          daysLeft: view.progress.daysLeft,
          targets: view.doc ? { status: view.doc.status, proposedBy: view.doc.proposedBy, note: view.doc.note, rows: targetRowViews(view.doc, view.actuals, view.settings.finalTargets, view.progress) } : null,
          actuals: valuesOf(view.actuals),
          reasons: reasonsOf(view.actuals),
          baseline14d: Object.fromEntries(Object.entries(view.baseline).map(([key, value]) => [key, perWeekBaseline(key, value)])),
          baselineB0: view.settings.baselineB0,
          focusByTrack: byTrack,
          grades: { phd: gradeOf(rubrics.phd, phdValues), life: gradeOf(rubrics.life, lifeValues) },
          settings: { wakeAnchor: view.settings.wakeAnchor, rampMaxStepPct: view.settings.rampMaxStepPct, advanceThreshold: view.settings.advanceThreshold, finalTargets: view.settings.finalTargets },
          modules,
          notBuilt: ["code (codebases, outcomes)", "body (training, weight)", "energy check-in (wake, sleep)", "degree term, areas and miss reasons"].concat(inputs.modules.has("guideMeetings") ? ["guide meetings"] : []),
          note: "baseline14d is the 14 completed days before the week, halved for totals so it compares with weekly targets."
        })
      );
    }
  );
}

