"use client";

import { useRouter } from "next/navigation";
import { useAuth } from "@/components/auth-provider";
import { useFocusSession } from "@/components/focus-session-provider";
import { useToast } from "@/components/toast-host";
import { useUserSettings } from "@/hooks/use-user-settings";
import { updatePaper } from "@/lib/firestore";
import { canStartReading, DEFAULT_READING_HABIT, nextReadingPass, PASS_LABELS, sittingMinutesFor, startPassPatch } from "@/lib/papers";
import { DEFAULT_MIN_CHUNK_MINUTES } from "@/lib/timeline";
import type { Paper, PomodoroSession } from "@/types";

export type StartSittingResult = "started" | "resumed" | "needsGoal" | "busy";

/**
 * plan/17 §5.4 step 1 — starting a reading sitting is one action, wherever it's started from (the
 * Now card, a block on /plan/day, the picker, a paper's own page, the reader):
 *
 * 1. the focus timer starts, armed to the sitting's length — it is the only clock (§5.5);
 * 2. the pass the paper is owed *now* starts or resumes. Owed now, not the `passNo` frozen onto a
 *    planned block: a block planned as "Skim" for a paper you've since skimmed is a Read sitting;
 * 3. the reader is offered, not forced: starting a sitting never moves the page you are on or opens a
 *    browser tab (it used to, from every entry point, which pulled you out of the dashboard or the PiP
 *    mid-day). A toast carries "Open reader" (or "Open paper" with no PDF). `UserSettings.autoOpenReader`
 *    restores the old behaviour, and `open: true` is an explicit "take me there" (Back to the sitting).
 *
 * Refuses rather than guesses in two cases: a Skim with no reading goal (the caller asks for one —
 * the goal gate moved from planning to here, F8), and a different focus session already running.
 */
export function useReadingSitting() {
  const { user } = useAuth();
  const router = useRouter();
  const focus = useFocusSession();
  const toast = useToast();
  const { settings } = useUserSettings();
  const habitMinutes = settings.readingHabit?.minutes ?? DEFAULT_READING_HABIT.minutes;
  const minChunkMinutes = settings.minChunkMinutes ?? DEFAULT_MIN_CHUNK_MINUTES;

  async function startSitting(opts: {
    paper: Paper;
    library?: Paper[];
    sessions?: PomodoroSession[];
    /** The planned block this sitting fills, so coverage and the 60% rule credit it. */
    slotId?: string;
    /** What's left of that block — wins over the computed length when given. */
    minutes?: number;
    /** False when the caller is already on the page the sitting should show: nothing to offer. */
    navigate?: boolean;
    /** The person asked to be taken to the paper (e.g. "Back to the sitting"): open it whatever `autoOpenReader` says. */
    open?: boolean;
    /** The opt-in Deep dive: started from its own section, it is never "owed" (`nextReadingPass` is
     * null once a Read ends anything but "persevere"), so it is named here or it never begins. */
    deepDive?: boolean;
  }): Promise<StartSittingResult> {
    const { paper } = opts;
    if (!user) return "busy";
    const navigate = opts.navigate ?? true;

    // A break is not a sitting — starting one ends it. A focus session in progress (running or
    // paused) on another paper blocks; one on this paper is resumed rather than restarted.
    if (focus.focusInProgress) {
      if (focus.paperId !== paper.id) return "busy";
      if (focus.phase === "paused") focus.toggleRunning();
      if (navigate) offerPaper(paper, opts.open);
      return "resumed";
    }

    const passNo = opts.deepDive ? 3 : nextReadingPass(paper);
    if (passNo === 1 && !canStartReading(paper)) return "needsGoal";

    if (passNo !== null) {
      const patch = startPassPatch(paper, passNo, new Date().toISOString());
      if (patch) await updatePaper(user.uid, paper.id, patch);
    }

    const minutes =
      opts.minutes ??
      sittingMinutesFor({ paper, library: opts.library ?? [paper], sessions: opts.sessions ?? [], habitMinutes, minChunkMinutes });
    focus.startFocus({
      label: passNo ? `${PASS_LABELS[passNo]}: ${paper.title}` : `Reading: ${paper.title}`,
      category: "reading",
      slotId: opts.slotId,
      paperId: paper.id,
      ...(passNo ? { passNo } : {}),
      minutes
    });
    if (navigate) offerPaper(paper, opts.open);
    return "started";
  }

  /** Opens the paper now when asked to (or when the person turned auto-open on); otherwise says it is available. */
  function offerPaper(paper: Paper, open = false) {
    if (open || settings.autoOpenReader) {
      openPaper(paper);
      return;
    }
    toast({
      message: `Reading started: ${paper.title}`,
      action: { label: paper.fileId ? "Open reader" : "Open paper", onClick: () => openPaper(paper) },
      ms: 10000
    });
  }

  function openPaper(paper: Paper) {
    if (paper.fileId) {
      router.push(`/read/${paper.id}`);
      return;
    }
    if (paper.link) window.open(paper.link, "_blank", "noopener,noreferrer");
    router.push(`/papers/${paper.id}`);
  }

  /** plan/17 §5.3 — a "Find a paper" sitting: the habit's time spent choosing what to read. */
  function startFindPaper(opts: { slotId?: string; minutes?: number } = {}) {
    if (focus.focusInProgress) return "busy" as const;
    focus.startFocus({
      label: "Find a paper",
      category: "reading",
      slotId: opts.slotId,
      findPaper: true,
      minutes: opts.minutes ?? habitMinutes
    });
    return "started" as const;
  }

  /** A reading sitting on something outside the library (a book chapter, docs, a blog post): reading
   *  time for the habit and the block, with no paper or pass behind it. */
  function startOtherReading(label: string, opts: { slotId?: string; minutes?: number } = {}) {
    if (focus.focusInProgress) return "busy" as const;
    focus.startFocus({
      label: `Reading: ${label}`,
      category: "reading",
      slotId: opts.slotId,
      minutes: opts.minutes ?? habitMinutes
    });
    return "started" as const;
  }

  return { startSitting, startFindPaper, startOtherReading, openPaper, running: focus.focusInProgress, runningPaperId: focus.paperId };
}
