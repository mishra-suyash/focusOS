"use client";

import { CoachWeek } from "@/components/coach/week-view";
import { ModuleGate } from "@/components/module-gate";
import { SectionHeader } from "@/components/section-header";

/**
 * plan/23 — the Coach tab. P1 ships Week; Code, Body, Energy and Degree & admin arrive with their own
 * phases (P3–P5), and are not shown until they exist rather than as tabs that lead nowhere.
 */
export default function CoachPage() {
  return (
    <ModuleGate moduleId="coach">
      <SectionHeader title="Coach" eyebrow="Week · targets against what you actually did" />
      <CoachWeek />
    </ModuleGate>
  );
}
