#!/usr/bin/env tsx
/**
 * Pure-function checks for plan/21 (Butler × FocusOS): a task's derived state (dismissed, expired),
 * the places that ask "is this task still open", proposals lapsing at their start time, the free-gap
 * finder, and `createSlot` keeping who placed a block. Same pattern as scripts/verify-chunking.ts: no
 * Firestore, no rendering, no user flow (the MCP tools and the app are checked in-process and in the
 * browser).
 */
import { completionRate } from "../lib/analytics";
import { todayKey } from "../lib/dates";
import { unplannedHardDeadlines } from "../lib/deadlines";
import { freeGaps, pendingProposals, proposalLapsed, proposalState } from "../lib/proposals";
import { createSlot } from "../lib/schedule";
import { computeStatusPatch, isOpenTask, taskState } from "../lib/tasks";
import { isTiedToFinishedWork } from "../lib/weekplan";
import type { BlockProposal, ScheduleSlot, Task } from "../types";

const failures: string[] = [];
function check(label: string, ok: boolean, detail?: string) {
  if (!ok) failures.push(detail ? `${label}: ${detail}` : label);
}

const today = "2026-11-28";
const task = (over: Partial<Task>): Task => ({ id: "t", title: "Task", status: "todo", priority: "medium", category: "research", createdAt: "2026-11-20T00:00:00Z", updatedAt: "2026-11-20T00:00:00Z", ...over });

// --- F2: task state ---
{
  check("a plain task is open", taskState(task({}), today) === "open");
  check("a task expiring today is still open", taskState(task({ expiresOn: today }), today) === "open");
  check("a task past its expiresOn is expired", taskState(task({ expiresOn: "2026-11-27" }), today) === "expired");
  check("a dismissed task is dismissed", taskState(task({ dismissedAt: "2026-11-28T10:00:00Z" }), today) === "dismissed");
  check("done wins over expiry", taskState(task({ status: "done", expiresOn: "2026-11-01" }), today) === "done");
  check("an expired task isn't open", !isOpenTask(task({ expiresOn: "2026-11-27" }), today));
  const patch = computeStatusPatch(task({ dismissedAt: "x", dismissReason: "y" }), "done");
  check("finishing a dismissed task clears the dismissal", "dismissedAt" in patch && patch.dismissedAt === undefined && patch.status === "done");
}

// --- F2: the readers that ask "is it open" ---
{
  const hard = (over: Partial<Task>) => task({ kind: "external", dueDate: "2026-11-29", ...over });
  const listed = (t: Task) => unplannedHardDeadlines({ tasks: [t], schedules: [], todayKey: today }).length;
  check("an open hard deadline is flagged unplanned", listed(hard({})) === 1);
  check("a dismissed hard deadline isn't", listed(hard({ dismissedAt: "x" })) === 0);
  const slot = { id: "s", title: "Work", type: "deep_work", startTime: "09:00", endTime: "09:50", status: "upcoming", assignedTaskIds: ["t"] } as ScheduleSlot;
  const work = (t: Task) => ({ tasks: [t], courses: [], checkpoints: [], goals: [] });
  check("a block for an open task isn't tied to finished work", !isTiedToFinishedWork(slot, work(task({}))));
  check("a block for a dismissed task is", isTiedToFinishedWork(slot, work(task({ dismissedAt: "x" }))));
  check("a block for an expired task is", isTiedToFinishedWork(slot, work(task({ expiresOn: "2020-01-01" }))));
  // completionRate reads the real clock; build its window around it.
  const now = todayKey();
  const rate = completionRate([task({ id: "a", status: "done", completedAt: `${now}T10:00:00Z`, dueDate: now }), task({ id: "b", dueDate: now }), task({ id: "c", dueDate: now, dismissedAt: "x" })], [now]);
  check("a dismissed task leaves the completion rate (1 of 2, not 1 of 3)", rate === 50, String(rate));
}

// --- F1: proposals lapse at their start ---
{
  const proposal = (over: Partial<BlockProposal>): BlockProposal => ({
    id: "p",
    dateKey: today,
    slot: { id: "p", title: "IMPL", type: "deep_work", startTime: "10:00", endTime: "10:50", status: "upcoming" },
    reason: "r",
    source: "butler",
    status: "pending",
    createdAt: "",
    updatedAt: "",
    ...over
  });
  const morning = { scheduleDay: today, minute: 9 * 60 };
  check("before its start a proposal is pending", proposalState(proposal({}), morning) === "pending");
  check("at its start it lapses", proposalState(proposal({}), { scheduleDay: today, minute: 10 * 60 }) === "declined" && proposalLapsed(proposal({}), { scheduleDay: today, minute: 10 * 60 }));
  check("a day later it reads declined", proposalState(proposal({}), { scheduleDay: "2026-11-29", minute: 0 }) === "declined");
  check("an accepted one stays accepted", proposalState(proposal({ status: "accepted" }), { scheduleDay: "2026-11-30", minute: 0 }) === "accepted");
  check("tomorrow's is pending tonight", proposalState(proposal({ dateKey: "2026-11-29" }), { scheduleDay: today, minute: 23 * 60 }) === "pending");
  const list = pendingProposals([proposal({ id: "b", slot: { ...proposal({}).slot, startTime: "14:00", endTime: "14:50" } }), proposal({ id: "a" }), proposal({ id: "c", status: "declined" })], today, morning);
  check("pending proposals are the open ones, in time order", list.map((p) => p.id).join() === "a,b", list.map((p) => p.id).join());
}

// --- F4: free gaps ---
{
  const bounds = { minChunkMinutes: 25, maxChunkMinutes: 55 };
  const slots = [
    { startTime: "00:00", endTime: "06:00" },
    { startTime: "09:00", endTime: "10:00" },
    { startTime: "10:10", endTime: "11:00" },
    { startTime: "13:00", endTime: "14:00" }
  ];
  const gaps = freeGaps({ slots, windows: [{ start: 6 * 60, end: 18 * 60 }], bounds });
  check("gaps between blocks, skipping one shorter than a sitting", gaps.map((g) => `${g.startTime}-${g.endTime}`).join() === "06:00-09:00,11:00-13:00,14:00-18:00", gaps.map((g) => `${g.startTime}-${g.endTime}`).join());
  check("each gap says the longest sitting that fits", gaps[0].longestSitting === 55 && gaps[0].minutes === 180);
  const later = freeGaps({ slots, windows: [{ start: 6 * 60, end: 18 * 60 }], floor: 11 * 60 + 30, minMinutes: 120, bounds });
  check("on today gaps start from now; minMinutes filters", later.map((g) => `${g.startTime}-${g.endTime}`).join() === "14:00-18:00", later.map((g) => `${g.startTime}-${g.endTime}`).join());
  const withProposal = freeGaps({ slots, alsoBusy: [{ startTime: "14:00", endTime: "14:50" }], windows: [{ start: 14 * 60, end: 18 * 60, energy: "light" }], bounds });
  check("a pending proposal is taken time; the window's energy is labelled", withProposal.length === 1 && withProposal[0].startTime === "14:50" && withProposal[0].energy === "light", JSON.stringify(withProposal));
  const twoWindows = freeGaps({ slots: [], windows: [{ start: 13 * 60 + 45, end: 18 * 60 }, { start: 5 * 60 + 30, end: 13 * 60 }], bounds });
  check("windows are read in time order", twoWindows.map((g) => g.startTime).join() === "05:30,13:45");
}

// --- F3/F8: createSlot keeps who placed a block and the wrap-up answer ---
{
  const slot = createSlot({ title: "B", source: "butler", selfReport: { outcome: "partly", at: "x" } });
  check("createSlot keeps source", slot.source === "butler");
  check("createSlot keeps selfReport", slot.selfReport?.outcome === "partly");
}

if (failures.length > 0) {
  console.error(`✗ ${failures.length} check(s) failed:\n  - ${failures.join("\n  - ")}`);
  process.exit(1);
}
console.log("✓ verify-butler: all checks passed");
