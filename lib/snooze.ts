import type { UserSettings } from "@/types";

/** How long the cross on a dashboard card hides it. */
export const SNOOZE_HOURS = 6;

export type SnoozeKey = keyof NonNullable<UserSettings["hiddenUntil"]>;

/** True while `hiddenUntil[key]` is still in the future. An unparseable or past value is "not hidden". */
export function isSnoozed(hiddenUntil: UserSettings["hiddenUntil"], key: SnoozeKey, nowMs: number = Date.now()): boolean {
  const until = Date.parse(hiddenUntil?.[key] ?? "");
  return Number.isFinite(until) && until > nowMs;
}

/** The `hiddenUntil` value after hiding `key` for `SNOOZE_HOURS` from now. The other card's snooze is kept. */
export function snoozedUntil(hiddenUntil: UserSettings["hiddenUntil"], key: SnoozeKey, nowMs: number = Date.now()): NonNullable<UserSettings["hiddenUntil"]> {
  return { ...hiddenUntil, [key]: new Date(nowMs + SNOOZE_HOURS * 3_600_000).toISOString() };
}
