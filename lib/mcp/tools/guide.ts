/**
 * plan/23 P2 — the Guide meetings tools (spec §4.3). Every one returns `module_disabled` while the module
 * is off, so a client learns how to turn it on. Butler's limits (spec §8) are enforced here:
 *   meetings — read; create `requested` placeholders without a time; set the agenda before the meeting starts;
 *   feedback — read; add unconfirmed captures quoting the exact source text; propose a status with evidence;
 *              link its own tasks. Never confirm, set status, edit the person's words, or delete.
 */
import { requireScopes, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createTask } from "@/lib/admin-writes";
import { clean, FEEDBACK, feedbackView, MEETINGS, meetingStarted, meetingView, mirrorMeetingToBlock, now, off, refView, scheduleData } from "@/lib/mcp/guide-data";
import { addDaysToKey } from "@/lib/dates";
import { actionItemsFromTexts, blockMirror, DEFAULT_GUIDE_NAME, feedbackAgeDays, FEEDBACK_KINDS, FEEDBACK_STATUSES, guideSummary, isOpenFeedback, isStaleFeedback, meetingDoc, planGuideBackfill } from "@/lib/guide";
import { actorInput, butlerNever, diff, runWrite, type ActivityChange } from "@/lib/mcp/activity";
import { compact, fail, moduleDisabled, ok, type ToolContext } from "@/lib/mcp/context";
import { calendarMode, meetingBlockEdit, scheduleWrite } from "@/lib/mcp/tools/schedule";
import { minutesFromTime } from "@/lib/schedule";
import { refersToFeedback, refersToMeeting, slotRefsWhere, type SlotRef } from "@/lib/slotrefs";
import type { DailySchedule, FeedbackItem, ItemSource, Meeting, PomodoroSession, Task } from "@/types";

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const needsWrite = requireScopes("read", "write");
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "yyyy-MM-dd");
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:mm");
const idempotencyKey = z.string().max(200).optional().describe("Optional. Repeating a call with the same key returns the first result instead of writing twice.");
const withInput = z.enum(["guide", "ta", "peer", "other"]);
const statusInput = z.enum(["requested", "scheduled", "held", "cancelled"]);
const feedbackStatus = z.enum(FEEDBACK_STATUSES as [string, ...string[]]);
const feedbackKind = z.enum(FEEDBACK_KINDS as [string, ...string[]]);

export function registerGuideTools(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    "list_meetings",
    {
      title: "List meetings",
      description: "Meetings with the guide (with: \"guide\"; others are kept for later), newest first. Returns module_disabled while the Guide meetings module is off (turn it on with set_module_enabled).",
      inputSchema: z.object({ with: withInput.optional(), from: dateKey.optional(), to: dateKey.optional(), status: statusInput.optional() }),
      annotations: READ
    },
    async ({ with: who, from, to, status }) => {
      const refused = await off(ctx);
      if (refused) return refused;
      const [meetings, feedback, frame] = await Promise.all([ctx.list<Meeting>("meetings"), ctx.list<FeedbackItem>("feedbackItems"), ctx.frame()]);
      const picked = meetings
        .filter((meeting) => (!who || meeting.with === who) && (!status || meeting.status === status) && (!from || (meeting.date ?? "9999") >= from) && (!to || (meeting.date ?? "0000") <= to))
        .sort((a, b) => (b.date ?? "9999").localeCompare(a.date ?? "9999"));
      return ok({ meetings: picked.map((meeting) => ({ ...meetingView(meeting), feedbackCount: feedback.filter((item) => item.meetingId === meeting.id).length })), summary: guideSummary(meetings, feedback, frame.today, frame.at) });
    }
  );

  server.registerTool(
    "get_meeting",
    {
      title: "One meeting, in full",
      description: "A meeting with the feedback given in it, its blocks (the meeting itself and prep blocks, each with whether it happened) and the tasks its action items became. module_disabled while the module is off.",
      inputSchema: z.object({ id: z.string() }),
      annotations: READ
    },
    async ({ id }) => {
      const refused = await off(ctx);
      if (refused) return refused;
      const meeting = await ctx.get<Meeting>("meetings", id);
      if (!meeting) return fail(`No meeting with id ${id}.`);
      const [feedback, meetings, tasks, { frame, inputs }] = await Promise.all([ctx.list<FeedbackItem>("feedbackItems"), ctx.list<Meeting>("meetings"), ctx.list<Task>("tasks"), scheduleData(ctx)]);
      const blocks = slotRefsWhere(inputs, (slot, date) => refersToMeeting(id)(slot) || (meeting.slotId === slot.id && meeting.date === date));
      const taskIds = new Set([...meeting.actionItems.map((item) => item.taskId).filter(Boolean), meeting.taskId].filter(Boolean) as string[]);
      return ok(
        compact({
          ...meetingView(meeting),
          blocks: blocks.map(refView),
          feedback: feedback.filter((item) => item.meetingId === id).map((item) => feedbackView(item, meetings, frame.today, frame.at, slotRefsWhere(inputs, refersToFeedback(item.id)).length)),
          tasks: tasks.filter((task) => taskIds.has(task.id)).map((task) => ({ id: task.id, title: task.title, status: task.status, due: task.dueDate }))
        })
      );
    }
  );

  server.registerTool(
    "create_meeting",
    {
      title: "Create a meeting",
      description:
        "Creates a meeting. With a date and a time (startTime/endTime) or a window (morning/afternoon/evening, held as a tentative block) it also places the meeting block, linked both ways, and is `scheduled`. Without a date it is a `requested` placeholder (\"asked for a slot\") and places nothing. Butler (as: \"butler\") may create only `requested` placeholders without a time. module_disabled while the module is off.",
      inputSchema: z.object({
        with: withInput,
        title: z.string().min(1).max(200),
        date: dateKey.optional(),
        window: z.enum(["morning", "afternoon", "evening"]).optional(),
        startTime: clock.optional(),
        endTime: clock.optional(),
        agenda: z.array(z.string().max(300)).max(30).optional(),
        taskId: z.string().optional().describe("The task this placeholder stands for (e.g. \"Meeting with NGS Sir, time TBC\")."),
        calendar: calendarMode,
        as: actorInput,
        idempotencyKey
      }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ with: who, title, date, window, startTime, endTime, agenda, taskId, calendar, as: actor, idempotencyKey: key }) => {
      const refused = await off(ctx);
      if (refused) return refused;
      const timed = Boolean(startTime || endTime || window);
      if (actor === "butler" && timed) return fail("Butler may only create a `requested` placeholder without a time. The person places the meeting block.");
      if (timed && !date) return fail("Give a date for a meeting with a time or window.");
      const doc = MEETINGS(ctx.uid).doc();
      const base = { with: who, title: title.trim(), date: date ?? null, slotId: null, agenda: agenda ?? [], actionItems: [], createdBy: (actor === "butler" ? "butler" : "user") as ItemSource, ...(taskId ? { taskId } : {}) };
      const record = (slotId: string | null, status: Meeting["status"]) => clean(meetingDoc({ ...base, slotId, status }, now()));
      if (!timed) {
        return runWrite(ctx, "create_meeting", key, async () => {
          const data = record(null, "requested");
          await doc.set(data);
          ctx.meter.writes += 1;
          return { result: { created: meetingView({ id: doc.id, ...(data as Omit<Meeting, "id">) }), note: "A `requested` placeholder: no block was placed. The person schedules it when a time is agreed." }, changes: [{ targetType: "meeting", targetId: doc.id, title: base.title, before: null, after: { status: "requested", date: base.date } }] };
        }, actor);
      }
      return scheduleWrite(
        ctx,
        "create_meeting",
        key,
        calendar,
        async () => {
          const edit = await meetingBlockEdit(ctx, { date: date!, title: title.trim(), startTime, endTime, window, agenda, meetingId: doc.id });
          if ("content" in edit) return edit;
          const slot = edit.slots[edit.slots.length - 1];
          const data = record(slot.id, "scheduled");
          edit.afterSave = async () => {
            await doc.set(data);
            ctx.meter.writes += 1;
          };
          edit.result = { ...edit.result, meeting: meetingView({ id: doc.id, ...(data as Omit<Meeting, "id">) }) };
          edit.changes = [...edit.changes, { targetType: "meeting", targetId: doc.id, title: base.title, before: null, after: { status: "scheduled", date, slotId: slot.id } }];
          return edit;
        },
        actor
      );
    }
  );

  server.registerTool(
    "update_meeting",
    {
      title: "Update a meeting",
      description:
        "Sets a meeting's agenda, notes, status (requested, scheduled, held, cancelled), action items (each {text, taskId?, createTask?}; createTask makes a task for it), whether the agenda was sent (agendaSentAt: an ISO time, or null to clear) and nextMeetingAsked. The agenda and action items are mirrored onto the meeting's block. Butler (as: \"butler\") may set only the agenda, and only before the meeting starts. module_disabled while the module is off.",
      inputSchema: z.object({
        id: z.string(),
        agenda: z.array(z.string().max(300)).max(30).optional(),
        notes: z.string().max(20000).optional(),
        status: statusInput.optional(),
        actionItems: z.array(z.object({ text: z.string().min(1).max(300), taskId: z.string().optional(), createTask: z.boolean().optional() })).max(30).optional(),
        agendaSentAt: z.string().nullable().optional(),
        nextMeetingAsked: z.boolean().optional(),
        as: actorInput,
        idempotencyKey
      }),
      annotations: { ...WRITE, idempotentHint: true },
      scopeChallenge: needsWrite
    },
    async ({ id, agenda, notes, status, actionItems, agendaSentAt, nextMeetingAsked, as: actor, idempotencyKey: key }) => {
      const refused = await off(ctx);
      if (refused) return refused;
      return runWrite(ctx, "update_meeting", key, async () => {
        const meeting = await ctx.get<Meeting>("meetings", id);
        if (!meeting) return fail(`No meeting with id ${id}.`);
        if (actor === "butler") {
          if (notes !== undefined || status !== undefined || actionItems !== undefined || agendaSentAt !== undefined || nextMeetingAsked !== undefined) return fail("Butler may set only a meeting's agenda, and only before it starts. Notes, status and action items are the person's.");
          if (!agenda) return fail("Pass the agenda to set.");
          if (await meetingStarted(ctx, meeting)) return fail("That meeting has already started or finished; the agenda is no longer Butler's to change.");
        }
        const patch: Record<string, unknown> = {};
        if (agenda) patch.agenda = agenda;
        if (notes !== undefined) patch.notes = notes;
        if (status) {
          patch.status = status;
          if (status === "held") patch.heldAt = meeting.heldAt ?? now();
        }
        if (agendaSentAt !== undefined) patch.agendaSentAt = agendaSentAt;
        if (nextMeetingAsked !== undefined) patch.nextMeetingAsked = nextMeetingAsked;
        const frame = await ctx.frame();
        const changes: ActivityChange[] = [];
        if (actionItems) {
          const resolved: Meeting["actionItems"] = [];
          for (const item of actionItems) {
            let taskId = item.taskId;
            if (!taskId && item.createTask) {
              taskId = await createTask(ctx.uid, { title: item.text, description: `From ${meeting.title}${meeting.date ? ` (${meeting.date})` : ""}`, status: "todo", priority: "medium", category: "research", source: "user" });
              ctx.meter.writes += 1;
              changes.push({ targetType: "task", targetId: taskId, title: item.text, before: null, after: { title: item.text, from: "update_meeting" } });
            }
            resolved.push({ text: item.text, ...(taskId ? { taskId } : {}) });
          }
          patch.actionItems = resolved;
        }
        patch.updatedAt = now();
        await MEETINGS(ctx.uid).doc(id).update(patch);
        ctx.meter.writes += 1;
        const updated = { ...meeting, ...patch } as Meeting;
        const mirrored = agenda || actionItems ? await mirrorMeetingToBlock(ctx, updated) : false;
        return {
          result: { updated: meetingView(updated), ...(mirrored ? { blockUpdated: "The meeting block's agenda and action items now match." } : {}), today: frame.today },
          changes: [{ targetType: "meeting", targetId: id, title: meeting.title, ...diff(meeting, updated, Object.keys(patch).filter((key) => key !== "updatedAt")) }, ...changes]
        };
      }, actor);
    }
  );

  server.registerTool(
    "add_feedback",
    {
      title: "Record feedback from a meeting",
      description:
        "Adds a feedback item to a meeting: what the guide said, in the person's own words (never paraphrase). As the person it is confirmed. As Butler (as: \"butler\") it is an unconfirmed capture the person taps Confirm on, and Butler must pass capturedFrom {date, field, exactText}: the exact source text, of which `text` must be a verbatim part. module_disabled while the module is off.",
      inputSchema: z.object({
        meetingId: z.string(),
        text: z.string().min(1).max(2000),
        kind: feedbackKind,
        dueDate: dateKey.optional(),
        capturedFrom: z.object({ date: dateKey, field: z.enum(["review", "scratchpad", "chat"]), exactText: z.string().min(1).max(4000) }).optional(),
        as: actorInput,
        idempotencyKey
      }),
      annotations: WRITE,
      scopeChallenge: needsWrite
    },
    async ({ meetingId, text, kind, dueDate, capturedFrom, as: actor, idempotencyKey: key }) => {
      const refused = await off(ctx);
      if (refused) return refused;
      return runWrite(ctx, "add_feedback", key, async () => {
        const meeting = await ctx.get<Meeting>("meetings", meetingId);
        if (!meeting) return fail(`No meeting with id ${meetingId}.`);
        const squash = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
        if (actor === "butler") {
          if (!capturedFrom) return fail("Butler's feedback needs capturedFrom {date, field, exactText}: where the guide's words were written down, quoted exactly.");
          if (!squash(capturedFrom.exactText).includes(squash(text))) return fail("`text` must be quoted verbatim from capturedFrom.exactText; Butler doesn't paraphrase the guide's feedback.");
        }
        const at = now();
        const butlerCapture = actor === "butler";
        const data = clean({
          meetingId,
          from: "guide" as const,
          text: text.trim(),
          kind: kind as FeedbackItem["kind"],
          status: "open" as const,
          dueDate: dueDate ?? null,
          linkedTaskIds: [] as string[],
          linkedGoalId: null,
          linkedPaperId: null,
          linkedCodebaseId: null,
          evidence: [] as FeedbackItem["evidence"],
          source: butlerCapture ? ("butler_capture" as const) : ("user" as const),
          confirmed: !butlerCapture,
          proposedStatus: null,
          capturedFrom: butlerCapture ? capturedFrom : undefined,
          createdAt: at,
          updatedAt: at
        });
        const ref = await FEEDBACK(ctx.uid).add(data);
        ctx.meter.writes += 1;
        return {
          result: { added: { id: ref.id, ...data }, note: butlerCapture ? "Saved as an unconfirmed capture: it shows at the top of the Guide meetings tab until the person taps Confirm." : undefined },
          changes: [{ targetType: "feedback", targetId: ref.id, title: data.text.slice(0, 80), before: null, after: { meetingId, kind, confirmed: data.confirmed, source: data.source } }]
        };
      }, actor);
    }
  );

  server.registerTool(
    "confirm_feedback",
    {
      title: "Confirm a captured feedback item",
      description: "The person confirms a Butler capture, optionally correcting its text, kind or due date. Butler can't call this. module_disabled while the module is off.",
      inputSchema: z.object({ id: z.string(), edits: z.object({ text: z.string().min(1).max(2000).optional(), kind: feedbackKind.optional(), dueDate: dateKey.nullable().optional() }).optional(), as: actorInput, idempotencyKey }),
      annotations: { ...WRITE, idempotentHint: true },
      scopeChallenge: needsWrite
    },
    async ({ id, edits, as: actor, idempotencyKey: key }) => {
      const never = butlerNever(actor, "confirm feedback: that is the person's call");
      if (never) return fail(never);
      const refused = await off(ctx);
      if (refused) return refused;
      return runWrite(ctx, "confirm_feedback", key, async () => {
        const item = await ctx.get<FeedbackItem>("feedbackItems", id);
        if (!item) return fail(`No feedback item with id ${id}.`);
        const patch = clean({ confirmed: true, ...(edits?.text ? { text: edits.text.trim() } : {}), ...(edits?.kind ? { kind: edits.kind } : {}), ...(edits && "dueDate" in edits ? { dueDate: edits.dueDate ?? null } : {}), updatedAt: now() });
        await FEEDBACK(ctx.uid).doc(id).update(patch);
        ctx.meter.writes += 1;
        return { result: { confirmed: { ...item, ...patch } }, changes: [{ targetType: "feedback", targetId: id, title: item.text.slice(0, 80), ...diff(item, { ...item, ...patch }, ["confirmed", "text", "kind", "dueDate"]) }] };
      }, actor);
    }
  );

  server.registerTool(
    "update_feedback",
    {
      title: "Update a feedback item",
      description:
        "The person sets status (open, in_progress, addressed, dropped), kind, links ({taskIds (added), goalId, paperId, codebaseId}), evidence, or clears Butler's proposedStatus. Butler (as: \"butler\") may set only proposedStatus together with evidence, and link tasks Butler created itself; it can't set status, edit the text or confirm. module_disabled while the module is off.",
      inputSchema: z.object({
        id: z.string(),
        status: feedbackStatus.optional(),
        kind: feedbackKind.optional(),
        links: z.object({ taskIds: z.array(z.string()).max(20).optional(), goalId: z.string().nullable().optional(), paperId: z.string().nullable().optional(), codebaseId: z.string().nullable().optional() }).optional(),
        proposedStatus: feedbackStatus.nullable().optional(),
        evidence: z.array(z.object({ type: z.enum(["session", "task", "artifact", "slot"]), ref: z.string().max(300), note: z.string().max(500).optional() })).max(20).optional().describe("Replaces the item's evidence list."),
        as: actorInput,
        idempotencyKey
      }),
      annotations: { ...WRITE, idempotentHint: true },
      scopeChallenge: needsWrite
    },
    async ({ id, status, kind, links, proposedStatus, evidence, as: actor, idempotencyKey: key }) => {
      const refused = await off(ctx);
      if (refused) return refused;
      return runWrite(ctx, "update_feedback", key, async () => {
        const item = await ctx.get<FeedbackItem>("feedbackItems", id);
        if (!item) return fail(`No feedback item with id ${id}.`);
        if (actor === "butler") {
          if (status !== undefined || kind !== undefined || links?.goalId !== undefined || links?.paperId !== undefined || links?.codebaseId !== undefined) return fail("Butler may only propose a status (proposedStatus, with evidence) and link tasks it created itself. The status, kind and other links are the person's.");
          if (!item.confirmed) return fail("That item is an unconfirmed capture; the person confirms it before anything is proposed on it.");
          if (proposedStatus && !(evidence?.length ?? item.evidence.length)) return fail("A proposed status needs evidence: what shows the point was dealt with.");
          if (links?.taskIds?.length) {
            const tasks = await Promise.all(links.taskIds.map((taskId) => ctx.get<Task>("tasks", taskId)));
            const foreign = links.taskIds.filter((_, index) => tasks[index]?.source !== "butler");
            if (foreign.length) return fail(`Butler may link only tasks it created; ${foreign.join(", ")} ${foreign.length === 1 ? "isn't" : "aren't"}.`);
          }
        }
        const patch: Record<string, unknown> = {};
        if (status) {
          patch.status = status;
          if (status === "addressed") patch.addressedAt = now();
          patch.proposedStatus = null;
        }
        if (kind) patch.kind = kind;
        if (proposedStatus !== undefined && !status) patch.proposedStatus = proposedStatus;
        if (evidence) patch.evidence = evidence;
        if (links?.taskIds) patch.linkedTaskIds = [...new Set([...item.linkedTaskIds, ...links.taskIds])];
        if (links?.goalId !== undefined) patch.linkedGoalId = links.goalId;
        if (links?.paperId !== undefined) patch.linkedPaperId = links.paperId;
        if (links?.codebaseId !== undefined) patch.linkedCodebaseId = links.codebaseId;
        if (Object.keys(patch).length === 0) return fail("Nothing to change.");
        patch.updatedAt = now();
        await FEEDBACK(ctx.uid).doc(id).update(patch);
        ctx.meter.writes += 1;
        return { result: { updated: { ...item, ...patch } }, changes: [{ targetType: "feedback", targetId: id, title: item.text.slice(0, 80), ...diff(item, { ...item, ...patch }, Object.keys(patch).filter((k) => k !== "updatedAt")) }] };
      }, actor);
    }
  );

  server.registerTool(
    "list_feedback",
    {
      title: "List feedback items",
      description: "Feedback from the guide's meetings, oldest first. `unconfirmed: true` lists Butler's captures waiting for the person. olderThanDays filters by age. module_disabled while the module is off.",
      inputSchema: z.object({ status: feedbackStatus.optional(), from: dateKey.optional(), olderThanDays: z.number().int().min(0).max(3650).optional(), unconfirmed: z.boolean().optional(), meetingId: z.string().optional() }),
      annotations: READ
    },
    async ({ status, from, olderThanDays, unconfirmed, meetingId }) => {
      const refused = await off(ctx);
      if (refused) return refused;
      const [feedback, meetings, { frame, inputs }] = await Promise.all([ctx.list<FeedbackItem>("feedbackItems"), ctx.list<Meeting>("meetings"), scheduleData(ctx)]);
      const picked = feedback
        .filter((item) => (!status || item.status === status) && (!meetingId || item.meetingId === meetingId) && (unconfirmed === undefined || !item.confirmed === unconfirmed))
        .filter((item) => !from || (meetings.find((m) => m.id === item.meetingId)?.date ?? item.createdAt.slice(0, 10)) >= from)
        .filter((item) => olderThanDays === undefined || feedbackAgeDays(item, meetings, frame.today, frame.at) >= olderThanDays)
        .sort((a, b) => feedbackAgeDays(b, meetings, frame.today, frame.at) - feedbackAgeDays(a, meetings, frame.today, frame.at));
      return ok({ feedback: picked.map((item) => feedbackView(item, meetings, frame.today, frame.at, slotRefsWhere(inputs, refersToFeedback(item.id)).length)), cutoffDay: addDaysToKey(frame.today, -(olderThanDays ?? 0)) });
    }
  );

  server.registerTool(
    "backfill_guide_meetings",
    {
      title: "Backfill past guide meetings",
      description:
        "The one-off backfill offered when Guide meetings is first turned on: a held meeting for each day with a session labelled \"Meet with <guide>\", a `requested` meeting for the open \"Meeting with <guide> (time TBC)\" task, and a cancelled meeting for each date in cancelledDates (those leave nothing to read). Idempotent: ids are derived from the source, so running it again writes nothing new. dryRun: true lists what it would create. The person only (as: \"butler\" is refused). module_disabled while the module is off.",
      inputSchema: z.object({ cancelledDates: z.array(dateKey).max(50).optional(), dryRun: z.boolean().optional(), as: actorInput, idempotencyKey }),
      annotations: { ...WRITE, idempotentHint: true },
      scopeChallenge: needsWrite
    },
    async ({ cancelledDates, dryRun, as: actor, idempotencyKey: key }) => {
      const never = butlerNever(actor, "run the guide-meeting backfill: that is the person's one-off");
      if (never) return fail(never);
      const refused = await off(ctx);
      if (refused) return refused;
      const build = async () => {
        const [sessions, tasks, existing, frame, settings] = await Promise.all([ctx.list<PomodoroSession>("pomodoroSessions"), ctx.list<Task>("tasks"), ctx.list<Meeting>("meetings"), ctx.frame(), ctx.settings()]);
        const planned = planGuideBackfill({ guideName: settings.coach?.guideName ?? DEFAULT_GUIDE_NAME, sessions, sessionDay: frame.sessionDay, tasks, cancelledDates, now: now() });
        const have = new Set(existing.map((meeting) => meeting.id));
        return { planned, fresh: planned.filter((meeting) => !have.has(meeting.id)) };
      };
      if (dryRun) {
        const { planned, fresh } = await build();
        return ok({ dryRun: "Nothing was written.", wouldCreate: fresh.map((m) => ({ id: m.id, date: m.date, status: m.status, title: m.title, because: m.reason })), alreadyThere: planned.length - fresh.length });
      }
      return runWrite(ctx, "backfill_guide_meetings", key, async () => {
        const { planned, fresh } = await build();
        const at = now();
        for (const meeting of fresh) await MEETINGS(ctx.uid).doc(meeting.id).set(clean(meetingDoc(meeting, at)));
        ctx.meter.writes += fresh.length;
        return {
          result: { created: fresh.map((m) => ({ id: m.id, date: m.date, status: m.status, title: m.title, because: m.reason })), alreadyThere: planned.length - fresh.length },
          changes: fresh.map((m) => ({ targetType: "meeting", targetId: m.id, title: m.title, before: null, after: { date: m.date, status: m.status, from: "backfill" } }))
        };
      }, actor);
    }
  );
}

