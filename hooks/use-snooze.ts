"use client";

import { useCurrentMinute } from "@/hooks/use-current-minute";
import { useUserSettings } from "@/hooks/use-user-settings";
import { isSnoozed, snoozedUntil, type SnoozeKey } from "@/lib/snooze";

/**
 * A card's cross: hidden for six hours, kept in the account's settings so every tab, the floating
 * widget and every device hide it together. Re-checks each minute, so the card returns on its own
 * without a reload. `hide` writes the expiry; nothing needs undoing or cleaning up when it lapses.
 */
export function useSnooze(key: SnoozeKey) {
  const { settings, update } = useUserSettings();
  useCurrentMinute();
  return {
    hidden: isSnoozed(settings.hiddenUntil, key),
    hide: () => update({ hiddenUntil: snoozedUntil(settings.hiddenUntil, key) })
  };
}
