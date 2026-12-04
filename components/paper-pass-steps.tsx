import { clsx } from "clsx";
import { PASS_LABELS } from "@/lib/papers";
import type { Paper } from "@/types";

/**
 * A paper's three passes as three labelled steps: done, under way, or not yet. Used on the papers
 * list and a paper's own page instead of a bare progress bar, which showed 33% / 66% / 100% with
 * nothing to say which pass that meant. Deep dive is opt-in, so it reads as optional until started.
 */
export function PaperPassSteps({ paper, className }: { paper: Pick<Paper, "pass1" | "pass2" | "pass3">; className?: string }) {
  const passes = [paper.pass1, paper.pass2, paper.pass3];
  return (
    // flex-wrap + min-w-0: in a narrow row the steps wrap rather than run under whatever sits beside them (plan/22).
    <ol className={clsx("flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px]", className)} aria-label="Reading passes">
      {passes.map((pass, index) => {
        const passNo = (index + 1) as 1 | 2 | 3;
        const state = pass?.status === "done" ? "done" : pass?.status === "in_progress" ? "doing" : "todo";
        const optional = passNo === 3 && state === "todo";
        return (
          <li key={passNo} className="flex min-w-0 items-center gap-1.5">
            <span
              className={clsx(
                "h-1.5 w-6 shrink-0 rounded-full sm:w-10",
                state === "done" ? "bg-moss-600" : state === "doing" ? "bg-moss-600/45" : "bg-ink-200 dark:bg-ink-700"
              )}
              aria-hidden="true"
            />
            <span className={clsx("truncate", state === "todo" ? "text-ink-500 dark:text-ink-400" : "text-ink-600 dark:text-ink-300")}>
              {PASS_LABELS[passNo]}
              {state === "done" ? " ✓" : state === "doing" ? " …" : null}
              {optional ? <span className="hidden sm:inline"> (optional)</span> : null}
              <span className="sr-only">{state === "done" ? " done" : state === "doing" ? " in progress" : " not started"}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
