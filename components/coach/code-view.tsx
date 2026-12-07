"use client";

import { clsx } from "clsx";
import { orderBy } from "firebase/firestore";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { PlaceBlockDialog, type PlaceBlockRequest } from "@/components/plan/place-block-dialog";
import { useCodeWork } from "@/hooks/use-work-data";
import { useUserCollection } from "@/hooks/use-user-collection";
import { addCodeModule, addCodeNote, createCodebase, deleteCodebase, setSessionOutcome, setTaskArtifact, updateCodebase, updateCodeModule } from "@/lib/firestore";
import { CODEBASE_STATUS_LABELS, codeMinutes, codebaseProgress, effectiveModuleStatus, isValidOutcome, MODULE_STATUS_LABELS, NOTE_KIND_LABELS, noteSource, OUTCOME_TYPES, understoodRefusal } from "@/lib/code";
import { refersToCodebase, slotRefsWhere } from "@/lib/slotrefs";
import { sessionDayKey } from "@/lib/dates";
import { formatMetricValue } from "@/lib/metrics";
import type { Codebase, CodeModule, CodeNote, SessionOutcome } from "@/types";

function CodebaseCard({ codebase, selected, onSelect, minutes }: { codebase: Codebase; selected: boolean; onSelect: () => void; minutes: number }) {
  return (
    <button onClick={onSelect} className={clsx("card w-full p-3 text-left text-sm", selected && "ring-2 ring-moss-500")}>
      <p className="font-medium">{codebase.name}</p>
      <p className="text-xs text-ink-500">{CODEBASE_STATUS_LABELS[codebase.status]} · {formatMetricValue(minutes, "min")} read</p>
    </button>
  );
}

function CodebaseDetail({ codebase }: { codebase: Codebase }) {
  const { user } = useAuth();
  const { codeSessions: sessions, slotInputs } = useCodeWork();
  const { items: modules } = useUserCollection<CodeModule>(`codebases/${codebase.id}/modules`, useMemo(() => [orderBy("createdAt", "asc")], []));
  const { items: notes } = useUserCollection<CodeNote>(`codebases/${codebase.id}/codeNotes`, useMemo(() => [orderBy("createdAt", "desc")], []));
  const [placing, setPlacing] = useState<PlaceBlockRequest | null>(null);
  const [path, setPath] = useState("");
  const [question, setQuestion] = useState("");
  const [noteFor, setNoteFor] = useState<string>("");
  const [noteKind, setNoteKind] = useState<CodeNote["kind"]>("finding");
  const [noteBody, setNoteBody] = useState("");
  const [noteLines, setNoteLines] = useState("");
  const [notePermalink, setNotePermalink] = useState("");
  const [error, setError] = useState<string | null>(null);
  const progress = codebaseProgress(codebase, modules, sessions);
  const blocks = slotRefsWhere(slotInputs, refersToCodebase(codebase.id));

  async function guarded(work: () => Promise<unknown>) {
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That didn't save.");
    }
  }

  function schedule(codeModule?: CodeModule) {
    setPlacing({
      heading: codeModule ? `Read ${codeModule.path}` : `Read ${codebase.name}`,
      title: `Code: ${codebase.name}${codeModule ? ` · ${codeModule.path}` : ""}`,
      type: "deep_work",
      objective: { kind: "codebase", id: codebase.id, ...(codeModule ? { moduleId: codeModule.id } : {}) },
      minutes: 40,
      range: { min: 25, max: 55 }
    });
  }

  return (
    <div className="space-y-5">
      {error ? <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">{error}</p> : null}
      <section className="card space-y-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-semibold">{codebase.name}</h2>
          {codebase.createdBy === "butler" ? <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">Butler</span> : null}
          <select className="input ml-auto w-auto py-1 text-sm" value={codebase.status} aria-label="Codebase status" onChange={(event) => user && void guarded(() => updateCodebase(user.uid, codebase.id, { status: event.target.value as Codebase["status"] }))}>
            {(Object.keys(CODEBASE_STATUS_LABELS) as Codebase["status"][]).map((status) => <option key={status} value={status}>{CODEBASE_STATUS_LABELS[status]}</option>)}
          </select>
          <button className="text-ink-400 hover:text-red-600" aria-label="Delete this codebase" onClick={() => user && void guarded(() => deleteCodebase(user.uid, codebase.id))}><Trash2 className="h-4 w-4" /></button>
        </div>
        {codebase.goal ? <p className="text-sm">{codebase.goal}</p> : null}
        <p className="text-xs text-ink-500">
          {codebase.repoUrl ? <a className="underline" href={codebase.repoUrl} target="_blank" rel="noreferrer">{codebase.repoUrl.replace(/^https?:\/\//, "")}</a> : null}
          {codebase.ref ? ` @ ${codebase.ref}` : ""} · {progress.understood} of {progress.modulesTotal} modules understood · {formatMetricValue(progress.minutes, "min")} read
        </p>
        {codebase.status === "proposed" ? (
          <div className="flex items-center gap-2 rounded-md bg-amber-50 p-2 text-sm dark:bg-amber-900/20">
            <span>Butler proposed this. Accept it to plan reading against it.</span>
            <button className="btn-primary py-0.5 text-xs" onClick={() => user && void guarded(() => updateCodebase(user.uid, codebase.id, { status: "to_read" }))}>Accept</button>
          </div>
        ) : (
          <button className="btn-secondary w-fit py-1 text-xs" onClick={() => schedule()}>Schedule reading</button>
        )}
      </section>

      <section className="card p-4" aria-label="Modules">
        <h3 className="mb-2 font-semibold">Modules</h3>
        <ul className="space-y-2">
          {modules.map((codeModule) => {
            const minutes = codeMinutes(sessions, codebase.id, codeModule.id);
            const status = effectiveModuleStatus(codeModule, minutes);
            const refs = blocks.filter((ref) => ref.objective?.kind === "codebase" && ref.objective.moduleId === codeModule.id);
            return (
              <li key={codeModule.id} className="rounded-md border border-ink-200 p-2 text-sm dark:border-ink-700">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="text-xs">{codeModule.path}{codeModule.symbol ? ` · ${codeModule.symbol}` : ""}</code>
                  {codeModule.createdBy === "butler" ? <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">Butler</span> : null}
                  <span className="text-xs text-ink-500">{formatMetricValue(minutes, "min")}</span>
                  {codeModule.status === "proposed" ? (
                    <button className="btn-primary ml-auto py-0.5 text-xs" onClick={() => user && void guarded(() => updateCodeModule(user.uid, codebase.id, codeModule.id, { status: "to_read" }))}>Accept</button>
                  ) : (
                    <>
                      <select className="input ml-auto w-auto py-0.5 text-xs" value={status} aria-label="Module status" onChange={(event) => user && void guarded(async () => {
                        const next = event.target.value as CodeModule["status"];
                        const refused = next === "understood" ? understoodRefusal(notes, codeModule.id) : null;
                        if (refused) throw new Error(refused);
                        await updateCodeModule(user.uid, codebase.id, codeModule.id, { status: next });
                      })}>
                        {(Object.keys(MODULE_STATUS_LABELS) as CodeModule["status"][]).filter((value) => value !== "proposed").map((value) => <option key={value} value={value}>{MODULE_STATUS_LABELS[value]}</option>)}
                      </select>
                      <button className="btn-secondary py-0.5 text-xs" onClick={() => schedule(codeModule)}>Schedule</button>
                    </>
                  )}
                </div>
                {codeModule.question ? <p className="mt-1 text-xs text-ink-500">? {codeModule.question}</p> : null}
                {refs.length ? <p className="mt-1 text-[11px] text-ink-500">Blocks: {refs.map((ref) => `${ref.date} ${ref.startTime}${ref.coveredMinutes ? " ✓" : ""}`).join(", ")}</p> : null}
              </li>
            );
          })}
          {modules.length === 0 ? <li className="text-sm text-ink-500">No modules yet. Add the file or symbol you will read, and the question reading it should answer.</li> : null}
        </ul>
        <form className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]" onSubmit={(event) => { event.preventDefault(); if (!user || !path.trim()) return; void guarded(() => addCodeModule(user.uid, codebase.id, { path, question: question.trim() || undefined })); setPath(""); setQuestion(""); }}>
          <input className="input py-1 text-sm" placeholder="vllm/worker/cache_engine.py" value={path} onChange={(event) => setPath(event.target.value)} />
          <input className="input py-1 text-sm" placeholder="The question reading it should answer" value={question} onChange={(event) => setQuestion(event.target.value)} />
          <button className="btn-secondary py-1 text-sm">Add module</button>
        </form>
      </section>

      <section className="card p-4" aria-label="Notes">
        <h3 className="mb-2 font-semibold">Notes</h3>
        <ul className="mb-3 space-y-2 text-sm">
          {notes.map((note) => {
            const source = noteSource(note);
            const codeModule = modules.find((item) => item.id === note.moduleId);
            return (
              <li key={note.id} className="rounded-md bg-ink-50 p-2 dark:bg-ink-800">
                <p><span className="mr-2 rounded bg-ink-100 px-1.5 py-0.5 text-[11px] dark:bg-ink-700">{NOTE_KIND_LABELS[note.kind]}</span>{note.author === "butler" ? <span className="mr-2 text-[11px] text-amber-700 dark:text-amber-300">Butler</span> : null}{note.body}</p>
                <p className="mt-0.5 text-[11px] text-ink-500">{codeModule ? `${codeModule.path} · ` : ""}{note.lineRef ?? ""}{source ? (source.startsWith("http") ? <> · <a className="underline" href={source} target="_blank" rel="noreferrer">permalink</a></> : ` · ${source}`) : null}</p>
              </li>
            );
          })}
          {notes.length === 0 ? <li className="text-ink-500">No notes yet.</li> : null}
        </ul>
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); if (!user || !noteBody.trim()) return; void guarded(() => addCodeNote(user.uid, codebase.id, { kind: noteKind, body: noteBody, moduleId: noteFor || undefined, lineRef: noteLines.trim() || undefined, permalink: notePermalink.trim() || undefined })); setNoteBody(""); setNoteLines(""); setNotePermalink(""); }}>
          <select className="input py-1 text-sm" value={noteFor} onChange={(event) => setNoteFor(event.target.value)} aria-label="Module"><option value="">Whole codebase</option>{modules.filter((m) => m.status !== "proposed").map((codeModule) => <option key={codeModule.id} value={codeModule.id}>{codeModule.path}</option>)}</select>
          <select className="input py-1 text-sm" value={noteKind} onChange={(event) => setNoteKind(event.target.value as CodeNote["kind"])} aria-label="Kind">{(Object.keys(NOTE_KIND_LABELS) as CodeNote["kind"][]).map((kind) => <option key={kind} value={kind}>{NOTE_KIND_LABELS[kind]}</option>)}</select>
          <textarea className="input min-h-16 text-sm sm:col-span-2" placeholder="What you found, asked or want to try" value={noteBody} onChange={(event) => setNoteBody(event.target.value)} />
          <input className="input py-1 text-sm" placeholder="Lines: L120-L188" value={noteLines} onChange={(event) => setNoteLines(event.target.value)} />
          <input className="input py-1 text-sm" placeholder="Permalink (GitHub link to those lines)" value={notePermalink} onChange={(event) => setNotePermalink(event.target.value)} />
          <button className="btn-secondary py-1 text-sm sm:col-span-2">Add note</button>
        </form>
      </section>

      {placing ? <PlaceBlockDialog request={placing} onClose={() => setPlacing(null)} /> : null}
    </div>
  );
}

/** IMPL and CODE sessions and tasks: what each produced (file, commit, link, number). Counts as an implementation artifact. */
function Outcomes() {
  const { user } = useAuth();
  const { implSessions, tasks } = useCodeWork();
  const [draft, setDraft] = useState<{ id: string; kind: "session" | "task"; type: SessionOutcome["type"]; ref: string; note: string } | null>(null);
  const recent = implSessions.filter((s) => s.mode === "work").slice(0, 12);
  const doneTasks = tasks.filter((t) => t.status === "done" && t.completedAt).sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? "")).slice(0, 8);
  async function save() {
    if (!user || !draft) return;
    const outcome = { type: draft.type, ref: draft.ref.trim(), ...(draft.note.trim() ? { note: draft.note.trim() } : {}) };
    if (!isValidOutcome(outcome)) return;
    await (draft.kind === "session" ? setSessionOutcome(user.uid, draft.id, outcome) : setTaskArtifact(user.uid, draft.id, outcome));
    setDraft(null);
  }
  const row = (id: string, kind: "session" | "task", title: string, when: string, outcome?: SessionOutcome) => (
    <li key={`${kind}-${id}`} className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-0 flex-1 truncate">{title} <span className="text-xs text-ink-500">{when}</span></span>
      {outcome ? <span className="text-xs text-moss-700 dark:text-moss-300">{outcome.type}: {outcome.ref}</span> : null}
      <button className="btn-secondary px-1.5 py-0 text-[11px]" onClick={() => setDraft({ id, kind, type: outcome?.type ?? "commit", ref: outcome?.ref ?? "", note: outcome?.note ?? "" })}>{outcome ? "Edit" : "Log outcome"}</button>
    </li>
  );
  return (
    <section className="card p-4" aria-label="Outcomes">
      <h3 className="mb-1 font-semibold">Outcomes</h3>
      <p className="mb-2 text-xs text-ink-500">What an implementation or code session, or a finished task, produced. Each one counts as an implementation artifact.</p>
      <ul className="space-y-1.5">
        {recent.map((s) => row(s.id, "session", s.label, `${sessionDayKey(s)} · ${s.minutes} min`, s.outcome))}
        {doneTasks.map((t) => row(t.id, "task", t.title, "task", t.artifact))}
        {recent.length + doneTasks.length === 0 ? <li className="text-sm text-ink-500">No implementation or code sessions yet.</li> : null}
      </ul>
      {draft ? (
        <form className="mt-3 flex flex-wrap items-end gap-2 text-sm" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <select className="input w-auto py-1" value={draft.type} onChange={(event) => setDraft({ ...draft, type: event.target.value as SessionOutcome["type"] })} aria-label="Outcome type">{OUTCOME_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}</select>
          <input className="input min-w-48 flex-1 py-1" placeholder="Path, commit hash, link or number" value={draft.ref} onChange={(event) => setDraft({ ...draft, ref: event.target.value })} />
          <input className="input min-w-40 flex-1 py-1" placeholder="Note (optional)" value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
          <button className="btn-primary py-1">Save</button>
          <button type="button" className="btn-secondary py-1" onClick={() => setDraft(null)}>Cancel</button>
        </form>
      ) : null}
    </section>
  );
}

export function CoachCode() {
  const { user } = useAuth();
  const { items: codebases } = useUserCollection<Codebase>("codebases", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { codeSessions: sessions } = useCodeWork();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [repo, setRepo] = useState("");
  const [ref, setRef] = useState("");
  const [goal, setGoal] = useState("");
  const selected = codebases.find((item) => item.id === selectedId) ?? codebases[0];

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <p className="text-sm text-ink-500">Read a codebase on purpose: modules with a question each, notes with permalinks, and the minutes spent.</p>
        <button className="btn-primary ml-auto py-1.5 text-sm" onClick={() => setAdding((value) => !value)}>Add a codebase</button>
      </div>
      {adding ? (
        <form className="card grid gap-2 p-4 sm:grid-cols-2" onSubmit={async (event) => { event.preventDefault(); if (!user || !name.trim()) return; const id = await createCodebase(user.uid, { name, repoUrl: repo.trim() || undefined, ref: ref.trim() || undefined, goal: goal.trim() || undefined }); setSelectedId(id); setAdding(false); setName(""); setRepo(""); setRef(""); setGoal(""); }}>
          <input className="input py-1 text-sm" placeholder="Name (vLLM)" value={name} onChange={(event) => setName(event.target.value)} />
          <input className="input py-1 text-sm" placeholder="Repo URL" value={repo} onChange={(event) => setRepo(event.target.value)} />
          <input className="input py-1 text-sm" placeholder="Tag or commit (v0.34.0)" value={ref} onChange={(event) => setRef(event.target.value)} />
          <input className="input py-1 text-sm" placeholder="What reading it should answer" value={goal} onChange={(event) => setGoal(event.target.value)} />
          <button className="btn-primary py-1 text-sm sm:col-span-2">Add</button>
        </form>
      ) : null}
      {codebases.length === 0 && !adding ? <p className="card p-5 text-sm text-ink-500">No codebases yet. Add one, or let Butler propose one.</p> : null}
      <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
        <ul className="space-y-2">
          {codebases.map((codebase) => <li key={codebase.id}><CodebaseCard codebase={codebase} selected={selected?.id === codebase.id} onSelect={() => setSelectedId(codebase.id)} minutes={codeMinutes(sessions, codebase.id)} /></li>)}
        </ul>
        {selected ? <CodebaseDetail key={selected.id} codebase={selected} /> : <div />}
      </div>
      <Outcomes />
      <p className="text-xs text-ink-500">A block planned from here starts a timer that shows the module&apos;s question, and asks for a one-line finding when it ends. <Link className="underline" href="/plan/day">Open the day planner</Link>.</p>
    </div>
  );
}
