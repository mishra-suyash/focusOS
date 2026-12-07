import { addDaysToKey } from "../../lib/dates";
import { check } from "./mcp-harness";
import type { openHarness } from "./mcp-harness";

type Harness = Awaited<ReturnType<typeof openHarness>>;

export async function p4({ call, col }: Harness, today: string) {
  console.log("P4 — codebases, modules, notes, outcomes");
  const metric = async (from: string, to: string, keys: string[]) => (await call("get_metrics", { from, to, keys, granularity: "week" })).body.buckets?.[0] as { values: Record<string, number | null> };
  const date = addDaysToKey(today, 45);

  const proposed = await call("create_codebase", { name: "vLLM", repoUrl: "https://github.com/vllm-project/vllm", ref: "v0.34.0", goal: "Find the GPU↔CPU KV copy path", as: "butler" });
  check("Butler's codebase is only proposed", !proposed.isError && proposed.body.created.status === "proposed" && proposed.body.created.createdBy === "butler", proposed.text);
  const cid: string = proposed.body.created.id;
  const early = await call("add_block", { date, startTime: "10:00", endTime: "10:50", objective: { kind: "codebase", codebaseId: cid }, calendar: "skip" });
  check("no block can be planned against a proposed codebase", early.isError, early.text);
  check("Butler can't accept it (update_codebase)", (await call("update_codebase", { id: cid, status: "to_read", as: "butler" })).isError);
  const accepted = await call("update_codebase", { id: cid, status: "to_read" });
  check("the person accepts it", !accepted.isError && accepted.body.updated.status === "to_read", accepted.text);

  const butlerModule = await call("add_module", { codebaseId: cid, path: "vllm/core/block_manager.py", symbol: "swap_out", question: "Where are swap-out blocks copied?", as: "butler" });
  check("Butler's module is proposed", butlerModule.body.added?.status === "proposed", butlerModule.text);
  const codeModule = await call("add_module", { codebaseId: cid, path: "vllm/worker/cache_engine.py", symbol: "CacheEngine.swap_out", question: "In what batch size are blocks copied?" });
  check("the person's module is to_read", codeModule.body.added?.status === "to_read", codeModule.text);
  const mid: string = codeModule.body.added.id;
  check("Butler can't change a module's status", (await call("update_module", { codebaseId: cid, moduleId: mid, status: "reading", as: "butler" })).isError);
  const proposedBlock = await call("add_block", { date, startTime: "10:00", endTime: "10:50", objective: { kind: "codebase", codebaseId: cid, moduleId: butlerModule.body.added.id }, calendar: "skip" });
  check("a proposed module can't be scheduled either", proposedBlock.isError, proposedBlock.text);

  // Notes.
  check("Butler can't add a finding", (await call("add_code_note", { codebaseId: cid, moduleId: mid, kind: "finding", body: "x", as: "butler" })).isError);
  const question = await call("add_code_note", { codebaseId: cid, moduleId: mid, kind: "question", body: "Is the copy batched per sequence?", as: "butler" });
  check("Butler may add a question note, marked as its own", question.body.added?.author === "butler", question.text);
  check("understood is refused without a finding", (await call("update_module", { codebaseId: cid, moduleId: mid, status: "understood" })).isError);
  const finding = await call("add_code_note", { codebaseId: cid, moduleId: mid, kind: "finding", body: "Copies go through cudaMemcpyAsync in blocks of block_size", lineRef: "L120-L188", permalink: "https://github.com/vllm-project/vllm/blob/v0.34.0/vllm/worker/cache_engine.py#L120-L188" });
  check("the person adds a finding with a permalink", !finding.isError && finding.body.added.permalink.includes("#L120-L188"), finding.text);
  check("a bad permalink is refused", (await call("add_code_note", { codebaseId: cid, kind: "idea", body: "x", permalink: "not a url" })).isError);

  // A code block: objective → track code, linked both ways; its minutes land on the module (§11 acceptance).
  const block = await call("add_block", { date, startTime: "10:00", endTime: "10:50", objective: { kind: "codebase", codebaseId: cid, moduleId: mid }, calendar: "skip" });
  check("a codebase objective makes a deep-work block titled with the codeModule, track code", !block.isError && block.body.added?.track === "code" && String(block.body.added?.title).includes("cache_engine.py"), block.text);
  await col("pomodoroSessions").doc("verify-code-session").set({ label: "Code: vLLM", category: "coding", mode: "work", minutes: 40, completedAt: new Date().toISOString(), dayKey: today, cycle: 1, track: "code", trackSource: "objective", codebaseId: cid, moduleId: mid });
  const detail = await call("get_codebase", { id: cid });
  const mod = (detail.body.modules as { id: string; minutesSpent: number; notes?: number; blocks?: number }[]).find((m) => m.id === mid);
  check("the session's 40 minutes land on the module and the codebase", mod?.minutesSpent === 40 && detail.body.progress.minutes === 40, detail.body.progress);
  check("get_codebase lists the block and the note count", (detail.body.blocks as unknown[]).length === 1 && mod?.blocks === 1 && mod?.notes === 2, detail.text.slice(0, 400));
  const list = await call("list_codebases", {});
  check("list_codebases shows progress", list.body.codebases.find((c: { id: string }) => c.id === cid)?.progress.minutes === 40, list.text);
  const done = await call("update_module", { codebaseId: cid, moduleId: mid, status: "understood" });
  check("understood is allowed once a finding exists", !done.isError, done.text);
  check("progress: 1 of 1 understood (the proposed module doesn't count)", (await call("list_codebases", {})).body.codebases.find((c: { id: string }) => c.id === cid)?.progress.understood === 1);
  check("codeSessions metric counts the code session", ((await metric(addDaysToKey(today, -today ? 0 : 0), today, ["codeSessions"])).values.codeSessions ?? 0) >= 1);

  // Outcomes: the person only.
  const sessionId = "verify-code-session";
  check("Butler can't log an outcome", (await call("log_outcome", { sessionId, outcome: { type: "commit", ref: "abc123" }, as: "butler" })).isError);
  check("an outcome needs a ref", (await call("log_outcome", { sessionId, outcome: { type: "commit", ref: "" } })).isError);
  check("exactly one target", (await call("log_outcome", { outcome: { type: "commit", ref: "abc" } })).isError);
  const logged = await call("log_outcome", { sessionId, outcome: { type: "commit", ref: "9f3c2ab", note: "swap path instrumented" } });
  check("the person logs a session outcome", !logged.isError && logged.body.outcome.type === "commit", logged.text);
  const task = await col("tasks").add({ title: "Write the vLLM trace script", status: "done", completedAt: new Date().toISOString(), priority: "medium", category: "coding", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  check("a task outcome works too", !(await call("log_outcome", { taskId: task.id, outcome: { type: "file", ref: "scripts/trace_swap.py" } })).isError);
  const artifacts = await metric(today, today, ["implArtifacts"]);
  check("implArtifacts counts the session and the completed task", artifacts.values.implArtifacts === 2, artifacts);
  const week = await call("get_coach_week", {});
  check("log_outcome shows in get_coach_week (§11 acceptance)", (week.body.code?.outcomes as { ref: string }[] | undefined)?.some((o) => o.ref === "9f3c2ab"), week.body.code);
  check("get_coach_week code section lists the codebase", (week.body.code?.codebases as { id: string }[] | undefined)?.some((c) => c.id === cid));
  check("read_collection reads modules (parentId)", !(await call("read_collection", { name: "modules", parentId: cid })).isError);
}
