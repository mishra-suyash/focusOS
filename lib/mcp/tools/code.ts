/**
 * plan/23 P4 — code reading and outcomes (spec §5). Butler's limits (§8), enforced here:
 *   codebases / modules — read; propose (status "proposed", which the person accepts); add question notes.
 *   Never findings, never a status, never a delete.   Outcomes — read only.
 * A codebase's minutes are derived from the sessions logged in its blocks, never stored.
 */
import { requireScopes, type McpServer } from "@modelcontextprotocol/server";
import { FieldValue } from "firebase-admin/firestore";
import { z } from "zod";
import { userCol } from "@/lib/admin-writes";
import { codeMinutes, codebaseProgress, isValidOutcome, understoodRefusal } from "@/lib/code";
import { actorInput, butlerNever, diff, runWrite } from "@/lib/mcp/activity";
import { compact, fail, ok, type ToolContext } from "@/lib/mcp/context";
import { refersToCodebase, slotRefsWhere } from "@/lib/slotrefs";
import type { Codebase, CodeModule, CodeNote, DailySchedule, PomodoroSession, Task } from "@/types";

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const needsWrite = requireScopes("read", "write");
const idempotencyKey = z.string().max(200).optional().describe("Optional. Repeating a call with the same key returns the first result instead of writing twice.");
const now = () => new Date().toISOString();
const CODEBASES = (uid: string) => userCol(uid, "codebases");

const codebaseStatus = z.enum(["proposed", "to_read", "reading", "paused", "done"]);
const moduleStatus = z.enum(["proposed", "to_read", "reading", "understood"]);
const outcomeInput = z.object({ type: z.enum(["file", "commit", "link", "number"]), ref: z.string().min(1).max(500), note: z.string().max(500).optional() });

function clean<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

const moduleView = (codeModule: CodeModule, minutes: number, notes: number, blocks: number) =>
  compact({ id: codeModule.id, path: codeModule.path, symbol: codeModule.symbol, question: codeModule.question, status: codeModule.status, minutesSpent: minutes, notes: notes || undefined, blocks: blocks || undefined, createdBy: codeModule.createdBy === "butler" ? "butler" : undefined });

export function registerCodeTools(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    "list_codebases",
    {
      title: "List codebases",
      description: "The codebases being read, with progress: modules understood of total and focus minutes spent (derived from the sessions logged in blocks with a codebase objective). `proposed` ones are Butler's suggestions waiting for the person.",
      inputSchema: z.object({ status: codebaseStatus.optional() }),
      annotations: READ
    },
    async ({ status }) => {
      const [codebases, sessions] = await Promise.all([ctx.list<Codebase>("codebases"), ctx.list<PomodoroSession>("pomodoroSessions")]);
      const picked = codebases.filter((codebase) => !status || codebase.status === status);
      const views = await Promise.all(
        picked.map(async (codebase) => {
          const modules = await ctx.sub<CodeModule>("codebases", codebase.id, "modules");
          return compact({ id: codebase.id, name: codebase.name, repoUrl: codebase.repoUrl, ref: codebase.ref, goal: codebase.goal, status: codebase.status, createdBy: codebase.createdBy === "butler" ? "butler" : undefined, progress: codebaseProgress(codebase, modules, sessions) });
        })
      );
      return ok({ codebases: views });
    }
  );

  server.registerTool(
    "get_codebase",
    {
      title: "One codebase, in full",
      description: "A codebase with its modules (path, question, status, minutes, blocks that read it), its notes (findings, questions, ideas, todos with permalinks) and its past and upcoming blocks.",
      inputSchema: z.object({ id: z.string() }),
      annotations: READ
    },
    async ({ id }) => {
      const codebase = await ctx.get<Codebase>("codebases", id);
      if (!codebase) return fail(`No codebase with id ${id}.`);
      const [modules, notes, sessions, schedules, frame] = await Promise.all([ctx.sub<CodeModule>("codebases", id, "modules"), ctx.sub<CodeNote>("codebases", id, "codeNotes"), ctx.list<PomodoroSession>("pomodoroSessions"), ctx.list<DailySchedule>("dailySchedules"), ctx.frame()]);
      const inputs = { schedules: schedules.map((schedule) => ({ dateKey: schedule.dateKey ?? schedule.id, slots: schedule.slots ?? [] })), sessions, slotDateOf: frame.slotDay, today: frame.scheduleDay };
      const blocks = slotRefsWhere(inputs, refersToCodebase(id));
      return ok(
        compact({
          ...codebase,
          id,
          progress: codebaseProgress(codebase, modules, sessions),
          modules: modules.map((codeModule) => moduleView(codeModule, codeMinutes(sessions, id, codeModule.id), notes.filter((note) => note.moduleId === codeModule.id).length, blocks.filter((ref) => ref.objective?.kind === "codebase" && ref.objective.moduleId === codeModule.id).length)),
          notes: notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
          blocks: blocks.map((ref) => ({ date: ref.date, slotId: ref.slotId, title: ref.title, time: `${ref.startTime}–${ref.endTime}`, status: ref.status, coveredMinutes: ref.coveredMinutes, timing: ref.timing }))
        })
      );
    }
  );

  server.registerTool(
    "create_codebase",
    {
      title: "Add a codebase to read",
      description: "The person adds a codebase (status to_read). Butler (as: \"butler\") may only propose one: it is saved as `proposed` and the person accepts it (update_codebase) before any block can be planned against it.",
      inputSchema: z.object({ name: z.string().min(1).max(120), repoUrl: z.string().url().max(300).optional(), ref: z.string().max(120).optional().describe("A tag, branch or commit."), goal: z.string().max(500).optional().describe("What reading it should answer."), goalId: z.string().optional(), linkedPaperIds: z.array(z.string()).max(20).optional(), as: actorInput, idempotencyKey }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ name, repoUrl, ref, goal, goalId, linkedPaperIds, as: actor, idempotencyKey: key }) =>
      runWrite(ctx, "create_codebase", key, async () => {
        const at = now();
        const data = clean({ name: name.trim(), repoUrl, ref, goal, goalId, linkedPaperIds: linkedPaperIds ?? [], status: (actor === "butler" ? "proposed" : "to_read") as Codebase["status"], createdBy: (actor === "butler" ? "butler" : "user") as Codebase["createdBy"], createdAt: at, updatedAt: at });
        const doc = await CODEBASES(ctx.uid).add(data);
        ctx.meter.writes += 1;
        return { result: { created: { id: doc.id, ...data }, note: actor === "butler" ? "Saved as a proposal; the person accepts it in Coach → Code." : undefined }, changes: [{ targetType: "codebase", targetId: doc.id, title: data.name, before: null, after: { status: data.status } }] };
      }, actor)
  );

  server.registerTool(
    "update_codebase",
    {
      title: "Update a codebase",
      description: "The person changes a codebase's name, ref, goal, links or status (accepting a proposal is setting it to to_read). Butler can't.",
      inputSchema: z.object({ id: z.string(), name: z.string().min(1).max(120).optional(), repoUrl: z.string().url().max(300).nullable().optional(), ref: z.string().max(120).nullable().optional(), goal: z.string().max(500).nullable().optional(), status: codebaseStatus.optional(), as: actorInput, idempotencyKey }),
      annotations: { ...WRITE, idempotentHint: true },
      scopeChallenge: needsWrite
    },
    async ({ id, name, repoUrl, ref, goal, status, as: actor, idempotencyKey: key }) => {
      const never = butlerNever(actor, "change a codebase: accepting or editing one is the person's call");
      if (never) return fail(never);
      return runWrite(ctx, "update_codebase", key, async () => {
        const codebase = await ctx.get<Codebase>("codebases", id);
        if (!codebase) return fail(`No codebase with id ${id}.`);
        const patch: Record<string, unknown> = {};
        if (name) patch.name = name.trim();
        for (const [field, value] of [["repoUrl", repoUrl], ["ref", ref], ["goal", goal]] as const) if (value !== undefined) patch[field] = value === null ? undefined : value;
        if (status) patch.status = status;
        if (Object.keys(patch).length === 0) return fail("Nothing to change.");
        const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
        const cleared = Object.entries(patch).filter(([, v]) => v === undefined).map(([k]) => k);
        await CODEBASES(ctx.uid).doc(id).update({ ...set, ...Object.fromEntries(cleared.map((k) => [k, FieldValue.delete()])), updatedAt: now() });
        ctx.meter.writes += 1;
        return { result: { updated: { ...codebase, ...set } }, changes: [{ targetType: "codebase", targetId: id, title: codebase.name, ...diff(codebase, { ...codebase, ...set }, Object.keys(patch)) }] };
      }, actor);
    }
  );

  server.registerTool(
    "add_module",
    {
      title: "Add a module to read",
      description: "Adds a file or symbol to a codebase with the question reading it should answer (e.g. \"Where are swap-out blocks copied, and in what batch size?\"). The person's modules start `to_read`; Butler's are `proposed` until the person accepts them.",
      inputSchema: z.object({ codebaseId: z.string(), path: z.string().min(1).max(300), symbol: z.string().max(200).optional(), question: z.string().max(500).optional(), as: actorInput, idempotencyKey }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ codebaseId, path, symbol, question, as: actor, idempotencyKey: key }) =>
      runWrite(ctx, "add_module", key, async () => {
        const codebase = await ctx.get<Codebase>("codebases", codebaseId);
        if (!codebase) return fail(`No codebase with id ${codebaseId}.`);
        const at = now();
        const data = clean({ path: path.trim(), symbol, question, status: (actor === "butler" ? "proposed" : "to_read") as CodeModule["status"], createdBy: (actor === "butler" ? "butler" : "user") as CodeModule["createdBy"], createdAt: at, updatedAt: at });
        const doc = await CODEBASES(ctx.uid).doc(codebaseId).collection("modules").add(data);
        ctx.meter.writes += 1;
        return { result: { added: { id: doc.id, ...data } }, changes: [{ targetType: "codeModule", targetId: `${codebaseId}/${doc.id}`, title: data.path, before: null, after: { status: data.status } }] };
      }, actor)
  );

  server.registerTool(
    "update_module",
    {
      title: "Update a module",
      description: "The person sets a module's status (to_read, reading, understood), question, symbol or path. `understood` needs at least one finding note on the codeModule. Butler can't.",
      inputSchema: z.object({ codebaseId: z.string(), moduleId: z.string(), status: moduleStatus.optional(), question: z.string().max(500).optional(), symbol: z.string().max(200).optional(), path: z.string().min(1).max(300).optional(), as: actorInput, idempotencyKey }),
      annotations: { ...WRITE, idempotentHint: true },
      scopeChallenge: needsWrite
    },
    async ({ codebaseId, moduleId, status, question, symbol, path, as: actor, idempotencyKey: key }) => {
      const never = butlerNever(actor, "change a module: its status is the person's call");
      if (never) return fail(never);
      return runWrite(ctx, "update_module", key, async () => {
        const modules = await ctx.sub<CodeModule>("codebases", codebaseId, "modules");
        const codeModule = modules.find((item) => item.id === moduleId);
        if (!codeModule) return fail(`No module ${moduleId} in codebase ${codebaseId}.`);
        if (status === "understood") {
          const refused = understoodRefusal(await ctx.sub<CodeNote>("codebases", codebaseId, "codeNotes"), moduleId);
          if (refused) return fail(refused);
        }
        const patch = clean({ status, question, symbol, path: path?.trim() });
        if (Object.keys(patch).length === 0) return fail("Nothing to change.");
        await CODEBASES(ctx.uid).doc(codebaseId).collection("modules").doc(moduleId).update({ ...patch, updatedAt: now() });
        ctx.meter.writes += 1;
        return { result: { updated: { ...codeModule, ...patch } }, changes: [{ targetType: "codeModule", targetId: `${codebaseId}/${moduleId}`, title: codeModule.path, ...diff(codeModule, { ...codeModule, ...patch }, Object.keys(patch)) }] };
      }, actor);
    }
  );

  server.registerTool(
    "add_code_note",
    {
      title: "Add a code note",
      description: "A note on a codebase or one of its modules: finding, question, idea or todo, with an optional lineRef (\"L120-L188\") and permalink (a GitHub link to those lines) and the sessionId it came from. The person may add any kind. Butler (as: \"butler\") may add only `question` notes, which are marked as Butler's; findings are what the person found.",
      inputSchema: z.object({ codebaseId: z.string(), moduleId: z.string().optional(), kind: z.enum(["finding", "question", "idea", "todo"]), body: z.string().min(1).max(4000), lineRef: z.string().max(60).optional(), permalink: z.string().url().max(500).optional(), sessionId: z.string().optional(), as: actorInput, idempotencyKey }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ codebaseId, moduleId, kind, body, lineRef, permalink, sessionId, as: actor, idempotencyKey: key }) =>
      runWrite(ctx, "add_code_note", key, async () => {
        if (actor === "butler" && kind !== "question") return fail("Butler may add only question notes. Findings, ideas and todos are the person's.");
        const codebase = await ctx.get<Codebase>("codebases", codebaseId);
        if (!codebase) return fail(`No codebase with id ${codebaseId}.`);
        if (moduleId && !(await ctx.sub<CodeModule>("codebases", codebaseId, "modules")).some((item) => item.id === moduleId)) return fail(`No module ${moduleId} in codebase ${codebaseId}.`);
        const data = clean({ moduleId, kind, body: body.trim(), lineRef, permalink, sessionId, author: (actor === "butler" ? "butler" : "user") as CodeNote["author"], createdAt: now() });
        const doc = await CODEBASES(ctx.uid).doc(codebaseId).collection("codeNotes").add(data);
        ctx.meter.writes += 1;
        return { result: { added: { id: doc.id, ...data } }, changes: [{ targetType: "codeNote", targetId: `${codebaseId}/${doc.id}`, title: data.body.slice(0, 80), before: null, after: { kind, moduleId: moduleId ?? null } }] };
      }, actor)
  );

  server.registerTool(
    "log_outcome",
    {
      title: "Record what a session or task produced",
      description: "Attaches an outcome ({type: file | commit | link | number, ref, note?}) to an implementation or code session (sessionId) or to a task (taskId). Outcomes count as implementation artifacts in get_metrics (implArtifacts). The person only: Butler can read them but can't write them.",
      inputSchema: z.object({ sessionId: z.string().optional(), taskId: z.string().optional(), outcome: outcomeInput, as: actorInput, idempotencyKey }),
      annotations: { ...WRITE, idempotentHint: true },
      scopeChallenge: needsWrite
    },
    async ({ sessionId, taskId, outcome, as: actor, idempotencyKey: key }) => {
      const never = butlerNever(actor, "log an outcome: it is the person's own record");
      if (never) return fail(never);
      if (Boolean(sessionId) === Boolean(taskId)) return fail("Pass exactly one of sessionId or taskId.");
      if (!isValidOutcome(outcome)) return fail("An outcome needs a type and a ref.");
      return runWrite(ctx, "log_outcome", key, async () => {
        const record = { type: outcome.type, ref: outcome.ref.trim(), ...(outcome.note ? { note: outcome.note } : {}) };
        if (sessionId) {
          const session = await ctx.get<PomodoroSession>("pomodoroSessions", sessionId);
          if (!session) return fail(`No session with id ${sessionId}.`);
          if (session.mode !== "work") return fail("Only work sessions produce outcomes.");
          await userCol(ctx.uid, "pomodoroSessions").doc(sessionId).update({ outcome: record });
          ctx.meter.writes += 1;
          return { result: { session: sessionId, outcome: record }, changes: [{ targetType: "session", targetId: sessionId, title: session.label, before: { outcome: session.outcome ?? null }, after: { outcome: record } }] };
        }
        const task = await ctx.get<Task>("tasks", taskId!);
        if (!task) return fail(`No task with id ${taskId}.`);
        await userCol(ctx.uid, "tasks").doc(taskId!).update({ artifact: record, updatedAt: now() });
        ctx.meter.writes += 1;
        return { result: { task: taskId, outcome: record }, changes: [{ targetType: "task", targetId: taskId!, title: task.title, before: { artifact: task.artifact ?? null }, after: { artifact: record } }] };
      }, actor);
    }
  );
}
