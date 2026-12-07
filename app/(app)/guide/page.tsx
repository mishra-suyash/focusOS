"use client";

import { GuideView } from "@/components/guide/guide-view";
import { ModuleGate } from "@/components/module-gate";
import { SectionHeader } from "@/components/section-header";
import { useUserSettings } from "@/hooks/use-user-settings";
import { DEFAULT_GUIDE_NAME } from "@/lib/guide";

/** plan/23 §4 — the Guide meetings tab: meetings, the feedback board, the agenda. Off by default; Settings → Features turns it on. */
export default function GuidePage() {
  const { settings } = useUserSettings();
  const name = settings.coach?.guideName?.trim() || DEFAULT_GUIDE_NAME;
  return (
    <ModuleGate moduleId="guideMeetings">
      <SectionHeader title="Guide meetings" eyebrow={`Meetings with ${name} · agenda, notes, feedback, follow-up`} />
      <GuideView />
    </ModuleGate>
  );
}
