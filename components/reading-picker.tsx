"use client";

import { orderBy } from "firebase/firestore";
import { Library, Search, X } from "lucide-react";
import { createContext, useContext, useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { ReadingGoalChips } from "@/components/reading-goal-chips";
import { useReadingSitting } from "@/components/reading-sitting";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useUserSettings } from "@/hooks/use-user-settings";
import { addDaysToKey, todayKey } from "@/lib/dates";
import { createPaper, updatePaper } from "@/lib/firestore";
import { inboxPaper, looksLikeLink } from "@/lib/paper-capture";
import { harvestedSuggestions } from "@/lib/papergroups";
import {
  canDeepDive,
  canStartReading,
  cleanPaperTitle,
  paperDisplayTitle,
  DEFAULT_SHELF_DAYS,
  derivePaperStatus,
  dropPatch,
  finishedPaperLabel,
  isActivePaper,
  nextReadingPass,
  PASS_LABELS,
  paperShelfDate,
  passSessionMinutes,
  queuePatch,
  readingPickerSections,
  shelvePatch
} from "@/lib/papers";
import type { Paper, PaperGroup, PomodoroSession, ScheduleSlot } from "@/types";

type PickerOptions = {
  /** The planned sitting being filled — its coverage and 60% rule get the session. */
  slotId?: string;
  /** What's left of that sitting. */
  minutes?: number;
  /** A paper to put first (a pinned sitting whose Skim needs a goal). */
  focusPaperId?: string;
};

type ReadingPickerValue = {
  openPicker: (opts?: PickerOptions) => void;
  /**
   * plan/17 §5.4 — start a planned reading block: a sitting pinned to a paper that's still being read
   * starts straight away (timer + pass + reader); an open sitting, or one whose paper has since been
   * shelved or dropped, opens the picker.
   */
  startReadingSlot: (slot: ScheduleSlot, ctx: { papers: Paper[]; sessions: PomodoroSession[]; minutes?: number }) => Promise<void>;
};

const ReadingPickerContext = createContext<ReadingPickerValue | null>(null);

export function ReadingPickerProvider({ children }: { children: React.ReactNode }) {
  const [options, setOptions] = useState<PickerOptions | null>(null);
  const { startSitting } = useReadingSitting();

  async function startReadingSlot(slot: ScheduleSlot, ctx: { papers: Paper[]; sessions: PomodoroSession[]; minutes?: number }) {
    const ref = slot.objectiveRef;
    const paper = ref?.kind === "paper" ? ctx.papers.find((item) => item.id === ref.id) : undefined;
    if (paper && isActivePaper(paper)) {
      const result = await startSitting({ paper, library: ctx.papers, sessions: ctx.sessions, slotId: slot.id, minutes: ctx.minutes });
      if (result === "needsGoal") setOptions({ slotId: slot.id, minutes: ctx.minutes, focusPaperId: paper.id });
      return;
    }
    // A block pinned to a paper that's finished (a "Revise: …" sitting) or shelved still names the
    // paper: put it first rather than making the person hunt for it.
    setOptions({ slotId: slot.id, minutes: ctx.minutes, ...(paper ? { focusPaperId: paper.id } : {}) });
  }

  return (
    <ReadingPickerContext.Provider value={{ openPicker: (opts = {}) => setOptions(opts), startReadingSlot }}>
      {children}
      {/* Mounted only while open, so its subscriptions don't run on every page. */}
      {options ? <ReadingPickerDialog options={options} onClose={() => setOptions(null)} /> : null}
    </ReadingPickerContext.Provider>
  );
}

export function useReadingPicker() {
  const ctx = useContext(ReadingPickerContext);
  if (!ctx) throw new Error("useReadingPicker must be used within ReadingPickerProvider");
  return ctx;
}

const MAX_ROWS = 5;
/** Finished papers listed by default; the rest are a search away under "Other". */
const MAX_FINISHED = 5;
/** Finished papers shown before "Show all": always visible, never cut by MAX_ROWS. */
const FINISHED_SHOWN = 3;

/**
 * plan/17 §5.3 — "What should I read?". Asked when a sitting starts, not when it's planned, so the
 * habit never waits on the library: Continue, then Up next, then papers back from the shelf, then
 * suggestions harvested from your own reading, then papers you've finished (to revisit, or to take
 * to a Deep dive), then the inbox — and when every section is empty, the sitting becomes "Find a
 * paper", a first-class way to spend reading time. "Other" reaches anything else: any paper in the
 * library by search, or reading that isn't a paper at all.
 */
function ReadingPickerDialog({ options, onClose }: { options: PickerOptions; onClose: () => void }) {
  const { user } = useAuth();
  const { settings } = useUserSettings();
  const { startSitting, startFindPaper, startOtherReading, running } = useReadingSitting();
  const { items: papers, loading: papersLoading } = useUserCollection<Paper>("papers", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: sessions } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [orderBy("completedAt", "desc")], []));
  const { items: groups } = useUserCollection<PaperGroup>("paperGroups", useMemo(() => [], []));
  // The goal chips open on a row only when a Start asked for them; the pinned "This sitting" row
  // shows them by itself when its Skim needs a goal (PaperRow's needsGoal), never for a finished paper.
  const [goalFor, setGoalFor] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | undefined>(options.focusPaperId);
  const [mode, setMode] = useState<"pick" | "find" | "other">("pick");
  const [showAll, setShowAll] = useState(false);
  const [message, setMessage] = useState("");
  const today = todayKey();

  const sections = readingPickerSections(papers, sessions, today);
  const suggestions = harvestedSuggestions(papers, groups).slice(0, 3);
  const focus = focusId ? papers.find((paper) => paper.id === focusId) : undefined;
  type Row = { section: string; paper?: Paper; suggestion?: (typeof suggestions)[number] };
  const rows: Row[] = [
    ...(focus ? [{ section: "This sitting", paper: focus }] : []),
    ...sections.continueReading.filter((paper) => paper.id !== focus?.id).map((paper) => ({ section: "Continue", paper })),
    ...sections.upNext.filter((paper) => paper.id !== focus?.id).map((paper) => ({ section: "Up next", paper })),
    ...sections.backFromShelf.map((paper) => ({ section: "Back from the shelf", paper })),
    ...suggestions.map((suggestion) => ({ section: "Suggested from your reading", suggestion })),
    ...sections.inbox.map((paper) => ({ section: "Inbox", paper }))
  ];
  // Finished papers sit after the rest and outside MAX_ROWS, so a full Continue list can't push them
  // behind "Show all".
  const finished = sections.finished.filter((paper) => paper.id !== focus?.id).slice(0, MAX_FINISHED);
  const finishedRows: Row[] = finished.slice(0, showAll ? MAX_FINISHED : FINISHED_SHOWN).map((paper) => ({ section: "Finished — revisit", paper }));
  const visible = [...(showAll ? rows : rows.slice(0, MAX_ROWS)), ...finishedRows];
  const total = rows.length + finished.length;
  const canExpand = rows.length > MAX_ROWS || finished.length > FINISHED_SHOWN;
  const empty = !papersLoading && rows.length === 0 && finished.length === 0;

  async function start(paper: Paper, opts: { deepDive?: boolean } = {}) {
    setMessage("");
    const result = await startSitting({ paper, library: papers, sessions, slotId: options.slotId, minutes: options.minutes, deepDive: opts.deepDive });
    if (result === "needsGoal") {
      // Picked from "Other": bring it back to the list as this sitting's paper, where the goal chips are.
      setFocusId(paper.id);
      setGoalFor(paper.id);
      setMode("pick");
      return;
    }
    if (result === "busy") {
      setMessage("Another focus session is in progress — finish it first.");
      return;
    }
    onClose();
  }

  async function readFromShelf(paper: Paper) {
    if (!user) return;
    const patch = queuePatch(paper, new Date().toISOString());
    await updatePaper(user.uid, paper.id, patch);
    await start({ ...paper, ...patch } as Paper);
  }

  async function triage(paper: Paper) {
    if (!user) return;
    const patch = queuePatch(paper, new Date().toISOString());
    await updatePaper(user.uid, paper.id, patch);
    await start({ ...paper, ...patch } as Paper);
  }

  /** "Other": start on any paper, whatever state it's in, the way its own section would. */
  function startAny(paper: Paper) {
    const status = derivePaperStatus(paper);
    if (status === "shelved") return readFromShelf(paper);
    if (status === "inbox") return triage(paper);
    return start(paper);
  }

  function readOther(label: string) {
    setMessage("");
    const result = startOtherReading(label, { slotId: options.slotId, minutes: options.minutes });
    if (result === "busy") {
      setMessage("Another focus session is in progress — finish it first.");
      return;
    }
    onClose();
  }

  /** plan/17 §5.3 — a suggestion becomes a paper and a Skim sitting on it at once ("find and skim"). */
  async function startSuggestion(suggestion: (typeof suggestions)[number]) {
    if (!user) return;
    const fields = { ...inboxPaper({ title: suggestion.ref, source: { kind: "citation", fromPaperId: suggestion.citedByPaperIds[0] } }), inbox: undefined, status: "to_read" as const, queuedAt: new Date().toISOString() };
    const id = await createPaper(user.uid, fields);
    const now = new Date().toISOString();
    await start({ ...fields, id, progress: 0, groupIds: [], createdAt: now, updatedAt: now } as Paper);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-16" role="dialog" aria-modal="true" aria-label="What should I read?">
      <div className="card w-full max-w-lg p-5">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">{mode === "find" || empty ? "Find a paper" : mode === "other" ? "Read something else" : "What should I read?"}</h2>
            {options.minutes ? <p className="text-xs text-ink-500">A {options.minutes}-minute sitting.</p> : null}
          </div>
          <button className="btn-secondary px-2 py-1" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        {mode === "other" ? (
          <OtherReadingPanel papers={papers} onPick={(paper) => void startAny(paper)} onReadOther={readOther} onBack={() => setMode("pick")} />
        ) : mode === "find" || empty ? (
          <FindPaperPanel
            sources={settings.readingHabit?.sources ?? []}
            libraryEmpty={empty}
            onStart={() => {
              const result = startFindPaper({ slotId: options.slotId, minutes: options.minutes });
              if (result === "busy") setMessage("Another focus session is in progress — finish it first.");
            }}
            running={running}
            onBack={empty ? undefined : () => setMode("pick")}
          />
        ) : (
          <>
            <div className="space-y-1">
              {visible.map((row, index) => {
                const header = index === 0 || visible[index - 1].section !== row.section ? <p className="label mb-1 mt-3 first:mt-0">{row.section}</p> : null;
                if (row.suggestion) {
                  const suggestion = row.suggestion;
                  const citedBy = papers.find((paper) => paper.id === suggestion.citedByPaperIds[0]);
                  return (
                    <div key={`s:${suggestion.ref}`}>
                      {header}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md bg-ink-50 px-3 py-2 text-sm dark:bg-ink-800">
                        <span className="min-w-[10rem] flex-1">
                          <span className="block truncate font-medium">{suggestion.ref}</span>
                          <span className="block truncate text-xs text-ink-500">
                            {suggestion.citedByPaperIds.length > 1 ? `Cited by ${suggestion.citedByPaperIds.length} of your papers` : `From ${citedBy?.title ?? "your reading"}`}
                          </span>
                        </span>
                        <button className="btn-secondary ml-auto px-2 py-1 text-xs" onClick={() => startSuggestion(suggestion)} title="Adds it to your papers and starts a sitting to find and skim it">
                          Find &amp; skim
                        </button>
                      </div>
                    </div>
                  );
                }
                const paper = row.paper!;
                return (
                  <div key={`${row.section}:${paper.id}`}>
                    {header}
                    <PaperRow
                      paper={paper}
                      section={row.section}
                      sessions={sessions}
                      askGoal={goalFor === paper.id}
                      onStart={() => (row.section === "Back from the shelf" ? readFromShelf(paper) : row.section === "Inbox" ? triage(paper) : row.section === "This sitting" ? startAny(paper) : start(paper))}
                      onDeepDive={() => start(paper, { deepDive: true })}
                      onGoal={(goalKind, goal) => {
                        setGoalFor(null);
                        void start({ ...paper, goal, goalKind });
                      }}
                      onShelveAgain={() => user && updatePaper(user.uid, paper.id, shelvePatch(paper, addDaysToKey(today, DEFAULT_SHELF_DAYS)))}
                      onDrop={() => user && updatePaper(user.uid, paper.id, dropPatch(paper, new Date().toISOString()))}
                    />
                  </div>
                );
              })}
            </div>
            {canExpand ? (
              <button className="mt-2 text-xs text-ink-500 underline" onClick={() => setShowAll((v) => !v)}>
                {showAll ? "Show fewer" : `Show all ${total}`}
              </button>
            ) : null}
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <button className="btn-secondary flex-1 py-1.5 text-xs" onClick={() => setMode("other")}>
                <Library className="h-3.5 w-3.5" />
                Other paper or reading
              </button>
              <button className="btn-secondary flex-1 py-1.5 text-xs" onClick={() => setMode("find")}>
                <Search className="h-3.5 w-3.5" />
                None of these — find a paper
              </button>
            </div>
          </>
        )}
        {message ? <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">{message}</p> : null}
      </div>
    </div>
  );
}

function PaperRow({
  paper,
  section,
  sessions,
  askGoal,
  onStart,
  onDeepDive,
  onGoal,
  onShelveAgain,
  onDrop
}: {
  paper: Paper;
  section: string;
  sessions: PomodoroSession[];
  askGoal: boolean;
  onStart: () => void;
  onDeepDive: () => void;
  onGoal: (goalKind: NonNullable<Paper["goalKind"]>, goal: string) => void;
  onShelveAgain: () => void;
  onDrop: () => void;
}) {
  const passNo = nextReadingPass(paper);
  const pass = passNo === 1 ? paper.pass1 : passNo === 2 ? paper.pass2 : passNo === 3 ? paper.pass3 : undefined;
  const logged = passNo && pass?.status === "in_progress" ? passSessionMinutes(sessions, paper.id, passNo, pass.startedAt) : 0;
  const detail =
    section === "Back from the shelf"
      ? `Shelved until ${paperShelfDate(paper)}`
      : section === "Inbox"
        ? "Captured, not looked at yet"
        : derivePaperStatus(paper) === "read"
          ? `${finishedPaperLabel(paper)} · a sitting to revisit it${!paper.fileId ? " · link only" : ""}`
          : derivePaperStatus(paper) === "shelved"
            ? `Shelved until ${paperShelfDate(paper)} · starting takes it off the shelf`
            : derivePaperStatus(paper) === "dropped"
              ? "Dropped · a sitting to read it anyway"
              : derivePaperStatus(paper) === "inbox"
                ? "In your inbox · starting queues it"
                : passNo
          ? `${PASS_LABELS[passNo]}${logged > 0 ? ` · ${logged}m in` : " next"}${pass?.lastPage ? ` · from p. ${pass.lastPage}` : ""}${!paper.fileId ? " · link only" : ""}`
          : "";
  const needsGoal = passNo === 1 && !canStartReading(paper);
  return (
    <div className="rounded-md bg-ink-50 px-3 py-2 text-sm dark:bg-ink-800">
      {/* plan/22 P1 — the title keeps at least 10rem; when the actions don't fit beside it on a phone
          they wrap under it as one group, instead of squeezing the title to "https://…". */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="min-w-[10rem] flex-1">
          <span className="block truncate font-medium" title={paper.title}>
            {paperDisplayTitle(paper.title)}
          </span>
          <span className="block truncate text-xs text-ink-500">{detail}</span>
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
        {section === "Back from the shelf" ? (
          <>
            <button className="px-1 py-2 text-xs text-ink-500 underline" onClick={onShelveAgain}>
              Shelve again
            </button>
            <button className="px-1 py-2 text-xs text-ink-500 underline" onClick={onDrop}>
              Drop
            </button>
          </>
        ) : null}
        {derivePaperStatus(paper) === "read" && canDeepDive(paper) ? (
          <button className="px-1 py-2 text-xs text-ink-500 underline" onClick={onDeepDive} title="Start a Deep dive (pass 3) on this paper">
            Deep dive
          </button>
        ) : null}
        <button className="btn-primary px-2 py-1 text-xs" onClick={onStart}>
          {section === "Back from the shelf" ? "Read now" : section === "Inbox" ? "Queue & start" : derivePaperStatus(paper) === "read" ? "Revisit" : "Start"}
        </button>
        </span>
      </div>
      {askGoal || (needsGoal && section === "This sitting") ? (
        <div className="mt-2 space-y-1">
          <p className="text-xs text-ink-500">Why are you reading this? One tap starts the Skim.</p>
          <ReadingGoalChips paper={paper} size="xs" onPicked={onGoal} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * plan/17 §5.3 — when there's nothing to read, finding something is the sitting. A short checklist,
 * your saved sources, and a box that drops candidates into the inbox; its minutes count toward the
 * habit (one a week toward the streak).
 */
function FindPaperPanel({
  sources,
  libraryEmpty,
  onStart,
  running,
  onBack
}: {
  sources: { label: string; url: string }[];
  libraryEmpty: boolean;
  onStart: () => void;
  running: boolean;
  onBack?: () => void;
}) {
  const { user } = useAuth();
  const [text, setText] = useState("");
  const [added, setAdded] = useState<string[]>([]);

  async function add() {
    const value = text.trim();
    if (!user || !value) return;
    const link = looksLikeLink(value);
    await createPaper(user.uid, inboxPaper({ title: link ? undefined : value, link: link ? value : undefined, source: { kind: link ? "link" : "manual" } }));
    setAdded((current) => [...current, value]);
    setText("");
  }

  return (
    <div className="space-y-3 text-sm">
      {libraryEmpty ? <p className="text-ink-500">Nothing is waiting to be read — so this sitting is for finding something.</p> : null}
      <ol className="list-inside list-decimal space-y-1 text-ink-600 dark:text-ink-300">
        <li>Open a source you trust{sources.length === 0 ? " (save your usual ones in Settings → Reading)" : ""}.</li>
        <li>Add 1–3 candidates to your inbox below.</li>
        <li>Skim one.</li>
      </ol>
      {sources.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {sources.map((source) => (
            <a key={source.url} href={source.url} target="_blank" rel="noreferrer" className="btn-secondary px-2 py-1 text-xs">
              {source.label}
            </a>
          ))}
        </div>
      ) : null}
      <div className="flex gap-2">
        <input
          className="input flex-1 py-1 text-xs"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder="Paste a link (arXiv, DOI…) or a title"
        />
        <button className="btn-secondary px-2 py-1 text-xs" onClick={add} disabled={!text.trim()}>
          Add to inbox
        </button>
      </div>
      {added.length > 0 ? <p className="text-xs text-moss-700 dark:text-moss-400">Added: {added.join(" · ")}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-primary py-1.5 text-xs" onClick={onStart} disabled={running}>
          {running ? "A sitting is in progress" : "Start a Find-a-paper sitting"}
        </button>
        {onBack ? (
          <button className="text-xs text-ink-500 underline" onClick={onBack}>
            Back to the list
          </button>
        ) : null}
      </div>
    </div>
  );
}

const STATUS_WORDS: Record<string, string> = {
  reading: "Reading",
  to_read: "To read",
  inbox: "Inbox",
  shelved: "Shelved",
  dropped: "Dropped",
  read: "Finished"
};

/**
 * "Other": anything the list above didn't offer. Search the whole library (finished, shelved and
 * dropped papers included; picking one starts it the way its own section would), or name something
 * that isn't a paper and spend the sitting on it as reading time.
 */
function OtherReadingPanel({
  papers,
  onPick,
  onReadOther,
  onBack
}: {
  papers: Paper[];
  onPick: (paper: Paper) => void;
  onReadOther: (label: string) => void;
  onBack: () => void;
}) {
  const [query, setQuery] = useState("");
  const [other, setOther] = useState("");
  const q = query.trim().toLowerCase();
  const matches = papers
    .filter((paper) => !q || [paper.title, paper.citation, paper.venue, ...(paper.authors ?? [])].some((field) => field?.toLowerCase().includes(q)))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .slice(0, 30);
  return (
    <div className="space-y-3 text-sm">
      <input className="input w-full py-1.5 text-sm" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search your papers" autoFocus />
      <div className="max-h-72 space-y-1 overflow-y-auto">
        {matches.length === 0 ? <p className="text-xs text-ink-500">{papers.length === 0 ? "Your library is empty." : "No paper matches."}</p> : null}
        {matches.map((paper) => {
          const status = derivePaperStatus(paper);
          const pass = nextReadingPass(paper);
          const detail =
            status === "read" ? finishedPaperLabel(paper) : status === "shelved" ? `Shelved until ${paperShelfDate(paper)}` : pass ? `${STATUS_WORDS[status]} · ${PASS_LABELS[pass]} next` : STATUS_WORDS[status];
          return (
            <div key={paper.id} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md bg-ink-50 px-3 py-2 dark:bg-ink-800">
              <span className="min-w-[10rem] flex-1">
                <span className="block truncate font-medium">{paperDisplayTitle(cleanPaperTitle(paper))}</span>
                <span className="block truncate text-xs text-ink-500">{detail}</span>
              </span>
              <button className="btn-primary ml-auto shrink-0 px-2 py-1 text-xs" onClick={() => onPick(paper)}>
                {status === "shelved" ? "Read now" : status === "inbox" ? "Queue & start" : status === "read" ? "Revisit" : "Start"}
              </button>
            </div>
          );
        })}
      </div>
      <div className="border-t border-ink-100 pt-3 dark:border-ink-800">
        <p className="mb-1 text-xs text-ink-500">Not a paper in your library? Name it and the sitting counts as reading.</p>
        <div className="flex gap-2">
          <input
            className="input min-w-0 flex-1 py-1 text-xs"
            value={other}
            onChange={(e) => setOther(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && other.trim() && onReadOther(other.trim())}
            placeholder="A book chapter, docs, a blog post…"
          />
          <button className="btn-primary shrink-0 px-2 py-1 text-xs" onClick={() => onReadOther(other.trim())} disabled={!other.trim()}>
            Start
          </button>
        </div>
      </div>
      <button className="text-xs text-ink-500 underline" onClick={onBack}>
        Back to the list
      </button>
    </div>
  );
}
