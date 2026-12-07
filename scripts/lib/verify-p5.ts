import { addDaysToKey } from "../../lib/dates";
import { check } from "./mcp-harness";
import type { openHarness } from "./mcp-harness";

type Harness = Awaited<ReturnType<typeof openHarness>>;

export async function p5({ call, col }: Harness, today: string) {
  console.log("P5 — degree term, areas and goals, miss reasons");
  const at = new Date().toISOString();
  const date = addDaysToKey(today, 50);

  // A degree term runs alongside the semester and never becomes "current" (§11 acceptance).
  const before = await call("get_overview");
  const currentBefore = before.body.currentTerm ?? before.body.now?.currentTerm;
  const degreeTerm = await col("terms").add({ name: "Online degree (test)", kind: "degree", startDate: addDaysToKey(today, -60), endDate: addDaysToKey(today, 300), createdAt: at, updatedAt: at });
  const tds = await col("courses").add({ name: "TDS (test)", code: "TDS", termId: degreeTerm.id, status: "active", startDate: addDaysToKey(today, -60), endDate: addDaysToKey(today, 300), sessions: [], createdAt: at, updatedAt: at });
  const terms = await call("list_terms");
  const listed = (terms.body as { id: string; kind: string; current?: boolean; concurrent?: boolean }[]).find((t) => t.id === degreeTerm.id);
  check("list_terms shows the degree term as concurrent, never current (§11 acceptance)", listed?.kind === "degree" && listed.concurrent === true && !listed.current, listed);
  const after = await call("get_overview");
  check("the current term is unchanged by a degree term", JSON.stringify(after.body.currentTerm ?? after.body.now?.currentTerm) === JSON.stringify(currentBefore));

  // Degree courses read as track degree.
  const block = await call("add_block", { date, startTime: "10:00", endTime: "10:50", type: "deep_work", title: "TDS assignment", courseId: tds.id, bucket: "assignment", calendar: "skip" });
  check("a block for a degree course is track degree", !block.isError && block.body.added?.track === "degree", block.text);

  // Areas on tasks; degree tasks feed degreeDeadlines14d.
  const task = await call("create_task", { title: "TDS Project P2 (test)", area: "degree", courseId: tds.id, dueDate: addDaysToKey(today, 6), estimatedSessions: 4 });
  check("create_task takes an area", !task.isError && task.body.created?.area === "degree", task.text);
  const tid: string = task.body.created.id;
  const overview = await call("get_overview");
  check("get_overview.degreeDeadlines14d lists it", (overview.body.degreeDeadlines14d as { id: string; sittingsLeft: number }[] | undefined)?.some((d) => d.id === tid && d.sittingsLeft === 4), overview.body.degreeDeadlines14d);
  const admin = await call("create_task", { title: "Renew visa (test)", area: "admin", dueDate: addDaysToKey(today, 9) });
  const week = await call("get_coach_week", {});
  check("get_coach_week.degreeAdmin lists degree items and admin tasks", week.body.degreeAdmin?.degree?.some((d: { id: string }) => d.id === tid) && week.body.degreeAdmin?.admin?.some((a: { id: string }) => a.id === admin.body.created.id) && week.body.degreeAdmin?.degreeTerms?.length >= 1, week.body.degreeAdmin);
  const lifeBlock = await call("add_block", { date: addDaysToKey(date, 1), startTime: "10:00", endTime: "10:30", objective: { kind: "lifeTask", taskId: tid }, calendar: "skip" });
  check("a lifeTask objective plans a sitting for the task, track degree", !lifeBlock.isError && lifeBlock.body.added?.track === "degree" && lifeBlock.body.added?.taskIds?.includes(tid), lifeBlock.text);
  check("update_task can clear the area", (await call("update_task", { id: admin.body.created.id, area: null })).body.updated?.area === undefined);

  // Goals: Butler proposes, the person accepts.
  check("Butler can't create a goal directly", (await call("create_goal", { title: "x", definitionOfDone: "y", as: "butler" })).isError);
  const goal = await call("create_goal", { title: "Implement the swap path", definitionOfDone: "A working prototype", area: "research", kind: "long", targetDate: addDaysToKey(today, 90), doneWhen: "swap path measured", milestones: [{ title: "Build prototype" }] });
  check("the person's goal takes area, kind, targetDate and doneWhen", !goal.isError && goal.body.created?.area === "research" && goal.body.created?.kind === "long" && goal.body.created?.doneWhen === "swap path measured", goal.text);
  const gid: string = goal.body.created.id;
  const ms: string = (await call("list_goals", {})).body.find((g: { id: string }) => g.id === gid).milestones[0].id;
  check("Butler can't edit a goal directly", (await call("update_goal", { id: gid, title: "changed", as: "butler" })).isError);
  const implBlock = await call("add_block", { date: addDaysToKey(date, 2), startTime: "10:00", endTime: "10:50", objective: { kind: "goal", goalId: gid, milestoneId: ms }, calendar: "skip" });
  check("a research goal milestone marked implementation is track impl", !implBlock.isError && implBlock.body.added?.track === "impl", implBlock.text);
  const proposed = await call("propose_goal", { title: "Run the baselines", definitionOfDone: "Two baselines in the results table", area: "research", as: "butler" });
  check("Butler's propose_goal is status proposed", !proposed.isError && proposed.body.proposed?.status === "proposed", proposed.text);
  const pid: string = proposed.body.proposed.id;
  check("a proposed goal isn't in the default (active) list", !(await call("list_goals", {})).body.some((g: { id: string }) => g.id === pid));
  check("list_goals status proposed shows it", (await call("list_goals", { status: "proposed" })).body.some((g: { id: string; source?: string }) => g.id === pid && g.source === "butler"));
  check("no block can be planned against a proposed goal", (await call("add_block", { date: addDaysToKey(date, 3), startTime: "10:00", endTime: "10:50", objective: { kind: "goal", goalId: pid }, calendar: "skip" })).isError);
  const accepted = await call("update_goal", { id: pid, status: "active" });
  check("the person accepts it (status active)", !accepted.isError && accepted.body.updated?.status === "active", accepted.text);
  check("accepted, it is in the active list", (await call("list_goals", {})).body.some((g: { id: string }) => g.id === pid));

  // A1 miss reasons: the person's own answer.
  const missDate = addDaysToKey(date, 1);
  check("Butler can't write a miss reason", (await call("set_miss_reason", { date: missDate, slotId: lifeBlock.body.added.slotId, reason: "tired", as: "butler" })).isError);
  const reason = await call("set_miss_reason", { date: missDate, slotId: lifeBlock.body.added.slotId, reason: "overran", note: "the meeting ran long" });
  check("the person records why a block was missed", !reason.isError && reason.body.missReason?.reason === "overran", reason.text);
  const dayRead = await call("get_day", { date: missDate });
  check("get_day reads the miss reason back", JSON.stringify(dayRead.body).includes('"reason":"overran"'), dayRead.text.slice(0, 200));
  check("a miss reason can be cleared", (await call("set_miss_reason", { date: missDate, slotId: lifeBlock.body.added.slotId, reason: null })).body.missReason === null);
  check("an unknown block is refused", (await call("set_miss_reason", { date: missDate, slotId: "nope", reason: "sick" })).isError);
}
