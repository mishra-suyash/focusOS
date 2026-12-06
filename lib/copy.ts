/**
 * The one plain-language vocabulary (plan §5, decision D3). Every new screen
 * built from U1 onward pulls its labels from here instead of inventing its
 * own copy, so the eventual app-wide rename (U4) only has to migrate screens
 * that predate this file — nothing built after it needs to change words twice.
 *
 * Scope: UI labels, headings, buttons, toasts, empty states. NOT renamed:
 * TypeScript identifiers, Firestore field names, routes, export keys — see
 * plan §5 for the full boundary. Each entry's `label` is the word shown to
 * users; `hint` is the one-line ⓘ explanation from the plan's table.
 */
export interface CopyEntry {
  label: string;
  hint?: string;
}

export const copy = {
  workload: {
    label: "Workload",
    hint: "How much you've done today compared with what today asked for. While the day is running it shows pace: what you've done against the planned sittings that have already ended, so a morning that keeps to the plan reads on pace. The bar's tick marks where the plan says you'd be by now. When the day closes, the full-day number is what's recorded."
  },
  planned: { label: "Planned" },
  done: { label: "Done" },
  catchUpHours: { label: "Catch-up hours", hint: "Planned work you didn't get to over the last two weeks (since you last cleared it)" },
  onTrackStreak: { label: "On-track streak", hint: "Days in a row your Workload reached your streak threshold (Settings). Days off don't count or break it, and every 7 days you earn one forgiven slip: a long streak survives an isolated bad day." },
  dayScore: {
    label: "Day score",
    hint: "0-100 from your own logged minutes, finished sittings, and workload band. While the day is still running it shows pace instead — how you're doing against the sittings that have already ended. A day with nothing planned isn't scored, and neither is a day off."
  },
  sitting: {
    label: "Sitting",
    hint: "One block of work, capped at your longest-sitting setting. Work bigger than that is split into several, each planned and timed separately."
  },
  topicsRevised: { label: "Topics revised", hint: "Share of a course's topics you've revised at least once" },
  upNext: { label: "Up next", hint: "The single most useful thing to do right now" },
  assessment: { label: "Assessment", hint: "A quiz, lab, assignment, presentation, or exam with a due date" },
  logAClass: { label: "Log a class", hint: "Record attendance, topics covered, and how well you understood them" },
  understanding: { label: "Understanding", hint: "1-5, how well you know this topic" },
  revisionCard: { label: "Revision card" },
  revisionSchedule: { label: "Revision schedule" },
  todaysRevision: { label: "Today's revision" },
  revisePage: { label: "Revise" },
  revisionHoursPerWeek: {
    label: "Revision hours/week",
    hint: "How much revision this course asks for each week. Weekly planning proposes it as sittings you place; it only auto-creates a weekly \"Revise\" task if you switch that on for the course. Counts toward this course's share of your daily workload either way."
  },
  bucketAssignmentBacklog: {
    label: "Assignment / Backlog",
    hint: "Bookkeeping only — tracked here and shown below, but (unlike Revision) doesn't create a task or count toward your daily workload."
  },
  bucketGoal: {
    label: "Goal",
    hint: "Hours from a Goal linked to this course — edit the target on the Goals page, not here."
  },
  weeklyTargetDay: {
    label: "Target day",
    hint: "Splits this reading or task across the days leading up to your chosen weekday instead of dropping one floating block wherever there's room."
  },
  classTime: {
    label: "Class time",
    hint: "Minutes from attended or self-studied classes this week — not a focus bucket, so it has no target. Log a class to count it; an unlogged class counts zero."
  },
  weeklyBucket: {
    label: "Weekly bucket",
    hint: "Which of the course's weekly buckets this task counts toward. Only Revision affects your daily workload or auto-creates anything — Assignment and Backlog are just for tracking on the course page."
  },
  readingTime: {
    label: "Reading time",
    hint: "Total focus-sitting time on this paper — one clock, the focus timer. Separate from Progress, which only tracks Skim/Read/Deep dive completion. Time spent doesn't move the bar."
  },
  paperProgress: {
    label: "Progress",
    hint: "Tracks only Skim/Read/Deep dive completion, not time spent reading — see Reading time for that."
  },
  skim: { label: "Skim", hint: "Read a paper in stages (Keshav's three-pass method); stop whenever you have enough" },
  skimDropParkRate: {
    label: "Skim drop/park rate",
    hint: "All-time share of Skim-verdict papers you chose to drop or shelve, rather than continue to Read — not filtered to this week."
  },
  read: { label: "Read", hint: "Grasp the content — Pass 2 of Keshav's three-pass method, after Skim decides this paper is worth it" },
  deepDive: { label: "Deep dive", hint: "Re-implement or reproduce the core idea — opt-in; most papers never need this pass" },
  keepReading: { label: "Keep reading" },
  saveForLater: { label: "Shelve", hint: "Puts the paper on the shelf until the date you pick (30 days by default); it comes back in \"What should I read?\" on that day" },
  notRelevant: { label: "Not relevant" },
  whyAmIReadingThis: { label: "Why am I reading this?" },
  paperSet: { label: "Paper set", hint: "Compare related papers together" },
  literatureSurvey: { label: "Literature survey", hint: "A paper set that also finds shared citations" },
  whatConnectsThesePapers: { label: "What connects these papers?" },
  layeredSummary: { label: "Layered summary", hint: "One-line gist down to reproduction details, generated from the PDF" },
  suggestedHighlights: { label: "Suggested highlights" },
  block: { label: "Block", hint: "A chunk of time on your plan" },
  dayTemplate: { label: "Day template" },
  workdayTemplate: { label: "Workday template", hint: "The template Start day uses" },
  breakDayTemplate: { label: "Break-day template", hint: "Used on days in a semester break" },
  semester: { label: "Semester" },
  semesterBreak: { label: "Semester break" },
  noTerm: { label: "No term" },
  yourDay: { label: "Your day", hint: "Starting it builds today's plan and turns on reminders" },
  focusSession: { label: "Focus session" },
  focusCycle: {
    label: "Cycle",
    hint: "Which focus session you're on since your last long break — every 4th cycle earns a long break instead of a short one."
  },
  focusTimer: { label: "Focus timer" },
  howDidThatGo: { label: "How did that go?" },
  dailyWrapUp: { label: "Daily wrap-up" },
  weeklyCheckin: { label: "Weekly check-in" },
  morningOverview: { label: "Morning overview" },
  suggestionsForTomorrow: { label: "Suggestions for tomorrow", hint: "Nothing is added until you accept it" },
  headsUp: { label: "Heads-up" },
  hardDeadline: { label: "Hard deadline", hint: "Forms, visas, fees — not counted in your workload plan" },
  browseTemplates: { label: "Browse templates" },
  useForToday: { label: "Use for today" },
  previewOnToday: { label: "Preview on today" },
  makeWorkdayTemplate: { label: "Make workday template" },
  yourTemplates: { label: "Your templates" },
  fromYourGroup: { label: "From your group" },
  builtIn: { label: "Built-in" }
} as const satisfies Record<string, CopyEntry>;

export type CopyKey = keyof typeof copy;

export function label(key: CopyKey) {
  return copy[key].label;
}
