"use client";

import { orderBy } from "firebase/firestore";
import { ExternalLink, Plus, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { EmptyState, focusSection } from "@/components/empty-state";
import { InfoHint } from "@/components/info-hint";
import { PaperForm } from "@/components/paper-form";
import { PaperGroupsPanel } from "@/components/paper-groups-panel";
import { PaperPassSteps } from "@/components/paper-pass-steps";
import { SectionHeader } from "@/components/section-header";
import { useAuth } from "@/components/auth-provider";
import { useFeatures } from "@/hooks/use-features";
import { useUserCollection } from "@/hooks/use-user-collection";
import { createPaper, deletePaper, subscribeBlobUsage } from "@/lib/firestore";
import { formatBytes, isNearSoftCap, isOverSoftCap } from "@/lib/files";
import { useReadingPicker } from "@/components/reading-picker";
import { addDaysToKey, todayKey } from "@/lib/dates";
import { updatePaper } from "@/lib/firestore";
import {
  DEFAULT_SHELF_DAYS,
  derivePaperStatus,
  dropPatch,
  nextReadingPass,
  PASS_LABELS,
  pass1DropRate,
  paperStatusLabels,
  queuePatch,
  readingOrder,
  paperDisplayTitle,
  shelvePatch,
  totalReadingMinutes,
  unqueuePatch
} from "@/lib/papers";
import { useUserTier } from "@/lib/tiers";
import type { Course, Paper, PaperStatus, PomodoroSession } from "@/types";

function formatReadingMinutes(minutes: number): string {
  if (minutes <= 0) return "";
  if (minutes < 60) return `${minutes}m reading time`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hours}h${rest ? ` ${rest}m` : ""} reading time`;
}

/** "Levine, Kumar, Tucker et al." — the list row has one line for the byline. */
function shortAuthors(authors: string[]): string {
  if (authors.length === 0) return "";
  const last = (name: string) => name.trim().split(/\s+/).pop() ?? name;
  return authors.length > 3 ? `${authors.slice(0, 3).map(last).join(", ")} et al.` : authors.join(", ");
}

/** Status colours, so a long list can be scanned by state. */
const STATUS_CHIP: Record<PaperStatus, string> = {
  inbox: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  to_read: "bg-ink-100 text-ink-700 dark:bg-ink-800 dark:text-ink-200",
  reading: "bg-moss-600/15 text-moss-700 dark:text-moss-300",
  shelved: "bg-amberline/15 text-amber-700 dark:text-amber-300",
  read: "bg-moss-600 text-white dark:bg-moss-700",
  dropped: "bg-ink-100 text-ink-400 line-through dark:bg-ink-800 dark:text-ink-500",
  archived: "bg-ink-100 text-ink-500 dark:bg-ink-800 dark:text-ink-400"
};

const statusOrder: PaperStatus[] = ["inbox", "to_read", "reading", "shelved", "read", "dropped"];

export default function PapersPage() {
  const { user } = useAuth();
  const { isEnabled } = useFeatures();
  const { items: papers } = useUserCollection<Paper>("papers", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: courses } = useUserCollection<Course>("courses", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: sessions } = useUserCollection<PomodoroSession>("pomodoroSessions", useMemo(() => [], []));
  const [statusFilter, setStatusFilter] = useState<PaperStatus | "all">("all");
  const [tagFilter, setTagFilter] = useState("all");
  // plan/17 F11 — delete removes the paper, its notes and highlights; it used to do so in one click.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [blobBytes, setBlobBytes] = useState(0);
  const { limits: tierLimits } = useUserTier();
  const { openPicker } = useReadingPicker();
  const [inboxSelected, setInboxSelected] = useState<Set<string>>(new Set());
  // The add form used to sit above everything, pushing the library a screen down on a phone. It
  // opens on demand now (and on its own for an empty library, where adding is the only thing to do).
  const [addOpen, setAddOpen] = useState(false);
  const inbox = papers.filter((paper) => derivePaperStatus(paper) === "inbox");
  const upNext = papers.filter((paper) => paper.queuedAt && derivePaperStatus(paper) === "to_read").sort(readingOrder);
  const nowIso = () => new Date().toISOString();

  /** Swap two neighbours' `queuedAt` — the order key Up next sorts by (plan/17 §5.1). */
  async function moveInQueue(index: number, by: -1 | 1) {
    const a = upNext[index];
    const b = upNext[index + by];
    if (!user || !a?.queuedAt || !b?.queuedAt) return;
    await updatePaper(user.uid, a.id, { queuedAt: b.queuedAt });
    await updatePaper(user.uid, b.id, { queuedAt: a.queuedAt });
  }

  async function triage(ids: string[], action: "queue" | "shelve" | "drop") {
    if (!user) return;
    for (const id of ids) {
      const paper = papers.find((item) => item.id === id);
      if (!paper) continue;
      const patch =
        action === "queue"
          ? queuePatch(paper, nowIso())
          : action === "shelve"
            ? shelvePatch(paper, addDaysToKey(todayKey(), DEFAULT_SHELF_DAYS))
            : dropPatch(paper, nowIso());
      await updatePaper(user.uid, id, patch);
    }
    setInboxSelected(new Set());
  }

  useEffect(() => {
    if (!user) return;
    return subscribeBlobUsage(user.uid, setBlobBytes);
  }, [user]);

  const tags = Array.from(new Set(papers.flatMap((paper) => paper.tags)));
  const filtered = papers.filter(
    (paper) => (statusFilter === "all" || derivePaperStatus(paper) === statusFilter) && (tagFilter === "all" || paper.tags.includes(tagFilter))
  );
  const dropRate = pass1DropRate(papers);
  const blobQuotaMb = tierLimits.blobQuotaMb;

  return (
    // plan/22 PA2 — the header sits inside the same max-w-5xl column as the cards; spanning the full
    // width it put the buttons ~200px right of the cards' edge on a wide screen.
    <div className="mx-auto max-w-5xl">
      <SectionHeader title="Papers" eyebrow="Reading list">
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-secondary py-1.5 text-xs" onClick={() => setAddOpen((open) => !open)} aria-expanded={addOpen || papers.length === 0}>
            {addOpen ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {addOpen ? "Close" : "Add a paper"}
          </button>
          <button className="btn-primary py-1.5 text-xs" onClick={() => openPicker()}>
            Read something
          </button>
        </div>
      </SectionHeader>
      {isNearSoftCap(blobBytes, blobQuotaMb) ? (
        <div className={`mb-4 rounded-md border p-3 text-sm ${isOverSoftCap(blobBytes, blobQuotaMb) ? "border-red-300 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200" : "border-amberline/30 bg-amberline/10 text-ink-700 dark:text-ink-200"}`}>
          {formatBytes(blobBytes)} of {blobQuotaMb} MB used for attached PDFs. Consider removing a PDF and keeping just its notes for papers you no longer need the file for.
        </div>
      ) : null}
      {papers.length > 0 ? (
        <p className="-mt-2 mb-4 flex flex-wrap items-center gap-x-1 text-sm text-ink-500">
          <span>
            <span className="font-semibold text-ink-800 dark:text-ink-100">{papers.length}</span> paper{papers.length === 1 ? "" : "s"}
          </span>
          <span aria-hidden="true">·</span>
          <span title="Below 50% means you're probably over-reading.">
            Skim drop/park rate <span className="font-semibold text-ink-800 dark:text-ink-100">{dropRate}%</span>
            {dropRate < 50 ? <span className="text-xs"> (below 50%: probably over-reading)</span> : null}
          </span>
        </p>
      ) : null}
      <div className="space-y-6">
        {addOpen || papers.length === 0 ? (
          <section id="paper-add" className="card p-4 sm:p-5">
            <h2 className="mb-4 text-lg font-semibold">Add a paper</h2>
            <PaperForm
              onCreate={async (paper) => {
                await createPaper(user!.uid, paper);
                setAddOpen(false);
              }}
              courses={courses}
            />
          </section>
        ) : null}
        <section className="space-y-6">
          {inbox.length > 0 || upNext.length > 0 ? (
          <div className={`grid grid-cols-[minmax(0,1fr)] gap-4 ${inbox.length > 0 && upNext.length > 0 ? "lg:grid-cols-2" : ""}`}>
          {inbox.length > 0 ? (
            <div className="card p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold">Inbox · {inbox.length} to triage</h2>
                {inboxSelected.size > 0 ? (
                  <span className="flex gap-2">
                    <button className="btn-secondary px-2 py-1 text-xs" onClick={() => triage([...inboxSelected], "queue")}>
                      Queue {inboxSelected.size}
                    </button>
                    <button className="btn-secondary px-2 py-1 text-xs" onClick={() => triage([...inboxSelected], "shelve")}>
                      Shelve {inboxSelected.size}
                    </button>
                    <button className="btn-secondary px-2 py-1 text-xs text-red-600" onClick={() => triage([...inboxSelected], "drop")}>
                      Drop {inboxSelected.size}
                    </button>
                  </span>
                ) : null}
              </div>
              <p className="mb-2 text-xs text-ink-500">Captured, not looked at yet. Queue it to read, shelve it for {DEFAULT_SHELF_DAYS} days, or drop it.</p>
              <div className="space-y-1">
                {inbox.map((paper) => (
                  <div key={paper.id} className="flex flex-wrap items-center gap-2 rounded-md bg-ink-50 px-2 py-1.5 text-sm dark:bg-ink-800">
                    <input
                      type="checkbox"
                      aria-label={`Select ${paper.title}`}
                      checked={inboxSelected.has(paper.id)}
                      onChange={(e) =>
                        setInboxSelected((current) => {
                          const next = new Set(current);
                          if (e.target.checked) next.add(paper.id);
                          else next.delete(paper.id);
                          return next;
                        })
                      }
                    />
                    <Link href={`/papers/${paper.id}`} className="min-w-0 flex-1 basis-40 truncate hover:underline" title={paper.title}>
                      {paperDisplayTitle(paper.title)}
                    </Link>
                    <span className="ml-auto flex shrink-0 gap-1">
                    <button className="btn-secondary px-2 py-1 text-xs" onClick={() => triage([paper.id], "queue")}>
                      Queue
                    </button>
                    <button className="btn-secondary px-2 py-1 text-xs" onClick={() => triage([paper.id], "shelve")}>
                      Shelve
                    </button>
                    <button className="btn-secondary px-2 py-1 text-xs text-red-600" onClick={() => triage([paper.id], "drop")}>
                      Drop
                    </button>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {upNext.length > 0 ? (
            <div className="card p-4">
              <h2 className="mb-2 text-base font-semibold">Up next</h2>
              <p className="mb-2 text-xs text-ink-500">What a reading sitting offers first, in this order.</p>
              <ol className="space-y-1">
                {upNext.map((paper, index) => {
                  const passNo = nextReadingPass(paper);
                  return (
                    <li key={paper.id} className="flex flex-wrap items-center gap-2 rounded-md bg-ink-50 px-2 py-1.5 text-sm dark:bg-ink-800">
                      <span className="w-5 text-xs text-ink-500">{index + 1}.</span>
                      <Link href={`/papers/${paper.id}`} className="min-w-0 flex-1 basis-40 truncate hover:underline" title={paper.title}>
                        {paperDisplayTitle(paper.title)}
                      </Link>
                      <span className="ml-auto flex shrink-0 items-center gap-1">
                      {passNo ? <span className="mr-1 text-xs text-ink-500">{PASS_LABELS[passNo]}</span> : null}
                      <button className="btn-secondary px-1.5 py-0.5 text-xs" onClick={() => moveInQueue(index, -1)} disabled={index === 0} aria-label={`Move ${paper.title} up`}>
                        ↑
                      </button>
                      <button className="btn-secondary px-1.5 py-0.5 text-xs" onClick={() => moveInQueue(index, 1)} disabled={index === upNext.length - 1} aria-label={`Move ${paper.title} down`}>
                        ↓
                      </button>
                      <button className="px-1 text-xs text-ink-500 underline" onClick={() => user && updatePaper(user.uid, paper.id, unqueuePatch(paper))}>
                        Remove
                      </button>
                      </span>
                    </li>
                  );
                })}
              </ol>
            </div>
          ) : null}
          </div>
          ) : null}
          {papers.length === 0 ? (
            <EmptyState
              sentence="Papers you want to read, are reading, or have read."
              primary={{ label: "Add a paper", onClick: () => focusSection("paper-add") }}
            />
          ) : (
          <div className="card p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">
                Library <span className="font-normal text-ink-500">· {filtered.length === papers.length ? papers.length : `${filtered.length} of ${papers.length}`}</span>
              </h2>
              <div className="flex w-full gap-2 sm:w-auto">
                <select className="input min-w-0 flex-1 py-1 text-xs sm:w-36 sm:flex-none" aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as PaperStatus | "all")}>
                  <option value="all">All statuses</option>
                  {statusOrder.map((status) => (
                    <option key={status} value={status}>
                      {paperStatusLabels[status]}
                    </option>
                  ))}
                </select>
                {tags.length > 0 ? (
                  <select className="input min-w-0 flex-1 py-1 text-xs sm:w-36 sm:flex-none" aria-label="Filter by tag" value={tagFilter} onChange={(e) => setTagFilter(e.target.value)}>
                    <option value="all">All tags</option>
                    {tags.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            </div>
            <ul className="divide-y divide-ink-100 dark:divide-ink-800">
              {filtered.map((paper) => {
                const status = derivePaperStatus(paper);
                const minutes = totalReadingMinutes(sessions, paper.id);
                const byline = [shortAuthors(paper.authors), paper.venue, paper.year].filter(Boolean).join(" · ");
                return (
                  <li key={paper.id} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <Link href={`/papers/${paper.id}`} className="line-clamp-2 break-words font-medium hover:underline" title={paper.title}>
                          {paperDisplayTitle(paper.title)}
                        </Link>
                        {byline ? <p className="truncate text-xs text-ink-500 dark:text-ink-400">{byline}</p> : null}
                      </div>
                      <span className={`shrink-0 rounded-md px-2 py-0.5 text-xs font-medium ${STATUS_CHIP[status]}`}>{paperStatusLabels[status]}</span>
                    </div>
                    {/* plan/22 PA1 — the icons have their own column: in the same wrapping row they ended up
                        alone on a line whenever the steps and tags wrapped on a phone. */}
                    <div className="mt-2 flex items-start gap-3">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
                      <PaperPassSteps paper={paper} />
                      {minutes > 0 ? (
                        <span className="flex items-center gap-1 text-xs text-ink-500 dark:text-ink-400">
                          {formatReadingMinutes(minutes)}
                          <InfoHint term="readingTime" />
                        </span>
                      ) : null}
                      {paper.tags.map((tag) => (
                        <span key={tag} className="rounded-md bg-ink-50 px-1.5 py-0.5 text-[11px] text-ink-600 dark:bg-ink-800 dark:text-ink-300">
                          {tag}
                        </span>
                      ))}
                    </div>
                      <span className="-my-1 flex shrink-0 items-center gap-1">
                        {paper.link ? (
                          <a className="rounded-md p-2 text-ink-500 hover:bg-ink-50 hover:text-ink-800 dark:hover:bg-ink-800 dark:hover:text-ink-100" href={paper.link} target="_blank" rel="noreferrer" aria-label="Open link" title="Open link">
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        ) : null}
                        {confirmDeleteId === paper.id ? (
                          <>
                            <button
                              className="btn-secondary px-2 py-1 text-xs text-red-600"
                              onClick={async () => {
                                await deletePaper(user!.uid, paper.id);
                                setConfirmDeleteId(null);
                              }}
                            >
                              Delete paper, notes &amp; highlights
                            </button>
                            <button className="px-1 text-xs text-ink-500 underline" onClick={() => setConfirmDeleteId(null)}>
                              Keep
                            </button>
                          </>
                        ) : (
                          <button
                            className="rounded-md p-2 text-ink-400 hover:bg-ink-50 hover:text-red-600 dark:hover:bg-ink-800"
                            onClick={() => setConfirmDeleteId(paper.id)}
                            aria-label="Delete paper"
                            title="Delete — to stop reading it, use Drop on its page instead"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
            {filtered.length === 0 ? <p className="py-6 text-center text-sm text-ink-500 dark:text-ink-400">No papers match these filters.</p> : null}
          </div>
          )}
          {isEnabled("paperTools") ? <PaperGroupsPanel papers={papers} /> : null}
        </section>
      </div>
    </div>
  );
}
