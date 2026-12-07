import { resolveDashboardWidgets, type DashboardWidgetId } from "@/lib/dashboard-widgets";
import type { PackId } from "@/types";

/**
 * The feature module registry (plan §9.1) — one entry per module, the same
 * pattern as `lib/ai/tasks.ts`'s AI task registry. U0 only defines the data;
 * nothing gates on it yet (that's U4). Building it now means every module id
 * referenced by starter packs (U3) and the built-in catalog (U1) already has
 * a single source of truth for its label and core-ness.
 */
export type ModuleId =
  | "today"
  | "tasks"
  | "plan"
  | "focus"
  | "wrapup"
  | "readingList"
  | "stagedReading"
  | "paperTools"
  | "courses"
  | "revise"
  | "goals"
  | "weeklyCheckin"
  | "workload"
  | "analytics"
  | "insights"
  | "dayScore"
  | "planDayTimeline"
  | "coach"
  | "guideMeetings";

export interface FeatureModule {
  id: ModuleId;
  label: string;
  description: string;
  /** Cannot be disabled — always present regardless of pack or custom selection. */
  core?: boolean;
  /** Another module this one depends on being enabled (e.g. paperTools needs stagedReading). */
  requires?: ModuleId[];
  /** A rollout flag rather than a user-facing feature — excluded from `/settings/features`'s toggle list and from the "everything" pack's implicit membership, so it's only ever on for a settings doc that explicitly names it. */
  hidden?: boolean;
  /** Shown in `/settings/features` like any other module, but never auto-included by a pack (including "everything") — a deliberate, permanent choice the user makes for themselves rather than a default anyone gets by picking a pack. */
  optIn?: boolean;
  /** plan/23 — on for everyone, including accounts whose explicit `enabledModules` list predates the module, until the person turns it off (`UserSettings.modulesOff`). */
  defaultOn?: boolean;
}

export const FEATURE_MODULES: Record<ModuleId, FeatureModule> = {
  today: { id: "today", label: "Today", description: "Your day at a glance.", core: true },
  tasks: { id: "tasks", label: "Tasks", description: "Everything you need to get done.", core: true },
  plan: { id: "plan", label: "Plan", description: "Your day, block by block.", core: true },
  focus: { id: "focus", label: "Focus timer", description: "Timed focus sessions.", core: true },
  wrapup: { id: "wrapup", label: "Daily wrap-up", description: "Close out the day and carry things to tomorrow.", core: true },
  readingList: { id: "readingList", label: "Papers", description: "Papers you want to read, are reading, or have read.", core: true },
  /**
   * Deliberately `core: true` rather than pack-gated, deviating from plan §8.1's table (which
   * lists it as a Research-pack addition). §9.1 describes a condensed "Start reading" / "Mark as
   * read" fallback for when this is off, but flags its own [ASSUMPTION] that collapsing pass1/
   * pass2 output that way would distort drop-rate statistics. Rather than ship that unresolved
   * mapping, staged reading stays on for every pack — the alternative is a Coursework/Writing-up
   * reading list with no way to ever finish a paper, which is a worse first-week experience than
   * one extra always-on module.
   */
  stagedReading: {
    id: "stagedReading",
    label: "Staged reading",
    description: "Skim / Read / Deep dive — read a paper in stages.",
    core: true,
    requires: ["readingList"]
  },
  paperTools: {
    id: "paperTools",
    label: "Paper tools",
    description: "Paper sets, PDF highlights, layered summaries.",
    requires: ["stagedReading"]
  },
  courses: { id: "courses", label: "Courses", description: "Your classes, assessments, and what each lecture covered." },
  revise: { id: "revise", label: "Revise", description: "Topics and papers come back at growing intervals." },
  goals: { id: "goals", label: "Goals", description: "Long-term aims like a chapter, an exam, or a submission." },
  weeklyCheckin: { id: "weeklyCheckin", label: "Weekly check-in", description: "A short weekly review of long-running goals." },
  workload: { id: "workload", label: "Workload", description: "How much you've done today compared with what today asked for." },
  analytics: { id: "analytics", label: "Analytics", description: "Trends across tasks, focus sessions, and load." },
  insights: { id: "insights", label: "AI Insights", description: "AI-generated daily insight summaries." },
  /**
   * plan/16 §5.6 — gamification as a readout of what the app already measures: a day score, the
   * existing on-track streak, and how many sittings actually closed. Gated like `analytics` and
   * `workload` so it can be turned off entirely, because "how did today score" is a genuinely
   * optional way to relate to a day's work and some people will not want to be given one.
   */
  dayScore: { id: "dayScore", label: "Day score", description: "How today went, scored from your own logged minutes and finished sittings." },
  /**
   * plan/05.FocusOS-v2-Plan-Day-Timeline.md §7.3 registered this as a `hidden` rollout flag through
   * DP0–DP5 while the new editor was being built. DP5 shipped it; the user has since chosen to
   * keep both editors permanently rather than sunset the old one, so this is now `optIn` instead
   * of `hidden` — a normal toggle in `/settings/features`, just never turned on for anyone by
   * default (including the "everything" pack) since switching a user's editor out from under them
   * without asking is worse than leaving it off until they opt in.
   */
  planDayTimeline: { id: "planDayTimeline", label: "Plan — Day timeline", description: "Drag-and-drop day editor with an editable time grid, instead of the simple block list.", optIn: true },
  /** plan/23 — weekly targets, code reading, body, energy and the degree. On by default, including for accounts with an explicit module list. */
  coach: { id: "coach", label: "Coach", description: "Weekly targets against what you actually did: focus by track, training, sleep, energy, the degree.", defaultOn: true },
  /** plan/23 §4 — off by default and never in a pack: a deliberate choice, switched on from Settings or over MCP. */
  guideMeetings: { id: "guideMeetings", label: "Guide meetings", description: "Track meetings with your guide: agenda, notes, feedback, follow-up.", optIn: true }
};

export const CORE_MODULES: ModuleId[] = Object.values(FEATURE_MODULES)
  .filter((module) => module.core)
  .map((module) => module.id);

/** Additive modules each starter pack turns on beyond the core set (plan §8.1) — stagedReading is core (see above), so it's not listed here even for Research. Hidden (rollout-flag) modules are excluded even from "everything": see `FeatureModule.hidden`. */
export const PACK_MODULES: Record<PackId, ModuleId[]> = {
  coursework: ["courses", "revise"],
  research: ["revise", "goals"],
  writing: ["goals", "weeklyCheckin"],
  everything: (Object.keys(FEATURE_MODULES) as ModuleId[]).filter((id) => !FEATURE_MODULES[id].hidden && !FEATURE_MODULES[id].optIn),
  core: []
};

/** Resolves the effective module set for a settings doc: an explicit `enabledModules` list wins; otherwise it's derived from `packId` (default "everything" so pre-U3/pre-pack accounts see every module, matching the migration default). */
export function resolveEnabledModules(settings: { packId?: PackId; enabledModules?: string[]; modulesOff?: string[] }): Set<ModuleId> {
  const base = settings.enabledModules ? new Set([...CORE_MODULES, ...(settings.enabledModules as ModuleId[])]) : new Set([...CORE_MODULES, ...PACK_MODULES[settings.packId ?? "everything"]]);
  // A default-on module is on unless the person turned it off; this is what lets an account whose
  // explicit list predates the module still get it, without a migration that could race a later "off".
  const off = new Set(settings.modulesOff ?? []);
  for (const entry of Object.values(FEATURE_MODULES)) if (entry.defaultOn && !off.has(entry.id)) base.add(entry.id);
  return base;
}

export function isModuleEnabled(settings: { packId?: PackId; enabledModules?: string[]; modulesOff?: string[] }, moduleId: ModuleId): boolean {
  return resolveEnabledModules(settings).has(moduleId);
}

/**
 * Turns one module on/off — from a disabled-route prompt ("Revise is turned off. Turn it on?",
 * §9.2) or from the `/settings/features` toggle list (U5). Returns the `enabledModules` array to
 * write. Once a settings doc has an explicit list, every future resolution reads from it instead
 * of the pack, so this seeds the list with the pack's current additive set (not just the one
 * module) to avoid silently dropping every other module the pack had already turned on.
 * Enabling a module also enables whatever it `requires`; disabling one also disables whatever
 * currently-enabled module `requires` it, so the set never contains a dangling dependency.
 */
export function withModuleToggled(settings: { packId?: PackId; enabledModules?: string[]; modulesOff?: string[] }, moduleId: ModuleId, enabled: boolean): ModuleId[] {
  const current = resolveEnabledModules(settings);
  if (enabled) {
    current.add(moduleId);
    for (const dep of FEATURE_MODULES[moduleId].requires ?? []) current.add(dep);
  } else {
    current.delete(moduleId);
    for (const other of Object.values(FEATURE_MODULES)) {
      if (other.requires?.includes(moduleId)) current.delete(other.id);
    }
  }
  return Array.from(current).filter((id) => !CORE_MODULES.includes(id));
}

/**
 * Everything one module toggle writes: the `enabledModules` list, the default-on modules left off, and
 * Workload's dashboard widget. The one place the toggle screens, the disabled-route prompt, the nudge
 * banner and MCP's `set_module_enabled` all go through, so they can't disagree about what "off" means.
 */
export function moduleTogglePatch(
  settings: { packId?: PackId; enabledModules?: string[]; modulesOff?: string[]; dashboardWidgets?: string[] },
  moduleId: ModuleId,
  enabled: boolean
): { enabledModules: ModuleId[]; modulesOff: ModuleId[]; dashboardWidgets?: DashboardWidgetId[] } {
  const enabledModules = withModuleToggled(settings, moduleId, enabled);
  // A default-on module stays in `modulesOff` until it is turned back on; the toggled one joins or leaves it.
  const wanted = new Set(enabledModules);
  const modulesOff = Object.values(FEATURE_MODULES)
    .filter((module) => module.defaultOn)
    .filter((module) => (module.id === moduleId ? !enabled : (settings.modulesOff ?? []).includes(module.id) && !wanted.has(module.id)))
    .map((module) => module.id);
  const dashboardWidgets = dashboardWidgetsAfterModuleToggle(settings, moduleId, enabled);
  return { enabledModules, modulesOff, ...(dashboardWidgets ? { dashboardWidgets } : {}) };
}

/**
 * "Workload" is presented to users as one on/off concept, but it's actually backed by two
 * independent settings: this module flag (`enabledModules`, gates the heads-up banner/nav) and a
 * separate dashboard-widget flag (`dashboardWidgets`, lib/dashboard-widgets.ts — gates whether the
 * card actually renders on the Dashboard). Every place that lets someone "turn Workload on/off"
 * (the nudge banner, Settings → Features, `ModuleGate`'s disabled-route prompt) needs to flip both,
 * or the module toggle changes nothing anyone can see (plan/13 C1). A no-op for every other module,
 * which has no matching dashboard widget to sync.
 */
export function dashboardWidgetsAfterModuleToggle(
  settings: { packId?: PackId; dashboardWidgets?: string[] },
  moduleId: ModuleId,
  enabled: boolean
): DashboardWidgetId[] | undefined {
  if (moduleId !== "workload") return undefined;
  const widgets = resolveDashboardWidgets(settings);
  if (enabled) widgets.add("workload");
  else widgets.delete("workload");
  return Array.from(widgets);
}

/** Which module each alert's source concept belongs to (plan §9.2: the heads-up banner only shows alerts whose source module is enabled). */
export const ALERT_TYPE_MODULE: Record<string, ModuleId> = {
  "checkpoint.prep_overdue": "courses",
  "checkpoint.prep_not_started": "courses",
  "class.unlogged": "courses",
  "revision.backlog": "revise",
  "load_index.low_streak": "workload",
  "load_index.off_track": "workload",
  "paper.stale": "readingList",
  "goal.milestone_overdue": "goals",
  "task.external_due": "tasks"
};
