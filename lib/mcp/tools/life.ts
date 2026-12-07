/**
 * plan/23 §10 (A1) — miss reasons. When a planned block didn't happen, the evening wrap-up asks why; the
 * answer is the person's own, kept on the block and read back (`get_day`, `get_week`, block views).
 * Butler reads it and can't write it.
 */
import { requireScopes, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { saveDailySchedule } from "@/lib/admin-writes";
import { actorInput, butlerNever, diff, runWrite } from "@/lib/mcp/activity";
import { fail, type ToolContext } from "@/lib/mcp/context";
import { MISS_REASONS } from "@/lib/miss-reasons";
import type { DailySchedule } from "@/types";

const needsWrite = requireScopes("read", "write");

export function registerLifeTools(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    "set_miss_reason",
    {
      title: "Say why a block didn't happen",
      description: `Records why a planned block was missed (${MISS_REASONS.map((r) => r.id).join(", ")}) with an optional note; reason null clears it. Past days are allowed: this is the person looking back. The person only: Butler can read the answers but can't write them.`,
      inputSchema: z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        slotId: z.string(),
        reason: z.enum(MISS_REASONS.map((r) => r.id) as [string, ...string[]]).nullable(),
        note: z.string().max(500).optional(),
        as: actorInput,
        idempotencyKey: z.string().max(200).optional()
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      scopeChallenge: needsWrite
    },
    async ({ date, slotId, reason, note, as: actor, idempotencyKey: key }) => {
      const never = butlerNever(actor, "write a miss reason: it is the person's own answer");
      if (never) return fail(never);
      return runWrite(ctx, "set_miss_reason", key, async () => {
        const schedule = await ctx.get<DailySchedule>("dailySchedules", date);
        const slot = schedule?.slots?.find((item) => item.id === slotId);
        if (!schedule || !slot) return fail(`No saved block ${slotId} on ${date}.`);
        const next = { ...slot };
        if (reason === null) delete next.missReason;
        else next.missReason = { reason: reason as NonNullable<typeof slot.missReason>["reason"], ...(note ? { note } : {}), at: new Date().toISOString() };
        await saveDailySchedule(ctx.uid, { dateKey: date, templateId: schedule.templateId, slots: schedule.slots.map((item) => (item.id === slotId ? next : item)) });
        ctx.meter.writes += 1;
        return { result: { date, slotId, missReason: next.missReason ?? null }, changes: [{ targetType: "block", targetId: `${date}/${slotId}`, title: slot.title, ...diff(slot, next, ["missReason"]) }] };
      }, actor);
    }
  );
}
