"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useUserSettings } from "@/hooks/use-user-settings";
import { coachSettingsOf } from "@/lib/coach";
import { saveCoachSettings } from "@/lib/firestore";
import { METRIC_DEFS } from "@/lib/metrics";
import type { GradeRubric } from "@/types";

const FINAL_METRICS = METRIC_DEFS.filter((def) => !["unclassified", "guideMeetings", "daysSinceGuide", "feedbackOpen", "feedbackOldestOpenDays"].includes(def.key) && def.unit !== "clock");

function validRubric(value: unknown): value is GradeRubric {
  if (!value || typeof value !== "object" || !Array.isArray((value as GradeRubric).grades)) return false;
  return (value as GradeRubric).grades.every((g) => typeof g.grade === "string" && Array.isArray(g.criteria) && g.criteria.every((c) => typeof c.metric === "string" && [">=", "<=", ">", "<"].includes(c.op) && typeof c.value === "number"));
}

/** plan/23 §3 — Settings → Coach: the ramp, the wake anchor, the guide's name, and the finals and rubrics Butler's docs define. */
export function CoachSettings() {
  const { user } = useAuth();
  const { settings } = useUserSettings();
  const coach = coachSettingsOf(settings.coach);
  const [rubricText, setRubricText] = useState<{ phd: string; life: string }>({ phd: "", life: "" });
  const [rubricError, setRubricError] = useState<string | null>(null);
  useEffect(() => {
    setRubricText({ phd: coach.rubrics.phd ? JSON.stringify(coach.rubrics.phd, null, 1) : "", life: coach.rubrics.life ? JSON.stringify(coach.rubrics.life, null, 1) : "" });
  }, [JSON.stringify(coach.rubrics)]);
  if (!user) return null;
  const uid = user.uid;

  function saveRubric(which: "phd" | "life") {
    const text = rubricText[which].trim();
    if (!text) {
      setRubricError(null);
      return;
    }
    try {
      const parsed = JSON.parse(text);
      if (!validRubric(parsed)) throw new Error('Expected {"grades":[{"grade":"A","criteria":[{"metric":"phdFocus","op":">=","value":1500}]}]}, best grade first.');
      void saveCoachSettings(uid, { rubrics: { ...coach.rubrics, [which]: parsed } });
      setRubricError(null);
    } catch (error) {
      setRubricError(error instanceof Error ? error.message : "Not valid JSON.");
    }
  }

  return (
    <section className="card p-5" id="coach-settings">
      <h2 className="mb-1 text-lg font-semibold">Coach</h2>
      <p className="mb-4 text-xs text-ink-500">Weekly targets (Coach → Week). Butler proposes a week; you accept it. These are the numbers its rules use.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex items-center justify-between gap-3 text-sm">
          Wake anchor
          <input className="input w-28" type="time" defaultValue={coach.wakeAnchor} onBlur={(e) => e.target.value && void saveCoachSettings(uid, { wakeAnchor: e.target.value })} />
        </label>
        <label className="flex items-center justify-between gap-3 text-sm">
          Guide&apos;s name
          <input className="input w-28" defaultValue={coach.guideName} onBlur={(e) => e.target.value.trim() && void saveCoachSettings(uid, { guideName: e.target.value.trim() })} />
        </label>
        <label className="flex items-center justify-between gap-3 text-sm" title="The most a weekly target may rise from one week to the next.">
          Largest weekly step
          <span className="flex items-center gap-1"><input className="input w-20" type="number" min={1} max={100} defaultValue={coach.rampMaxStepPct} onBlur={(e) => e.target.value && void saveCoachSettings(uid, { rampMaxStepPct: Number(e.target.value) })} /><span className="text-xs text-ink-500">%</span></span>
        </label>
        <label className="flex items-center justify-between gap-3 text-sm" title="Share of last week's target that must be met before the ramp advances.">
          Advance when
          <span className="flex items-center gap-1"><input className="input w-20" type="number" min={10} max={100} defaultValue={Math.round(coach.advanceThreshold * 100)} onBlur={(e) => e.target.value && void saveCoachSettings(uid, { advanceThreshold: Math.min(1, Math.max(0.1, Number(e.target.value) / 100)) })} /><span className="text-xs text-ink-500">% met</span></span>
        </label>
      </div>
      <label className="mt-3 flex items-start gap-2 text-sm">
        <input className="mt-0.5" type="checkbox" checked={coach.butlerMayEnableModules} onChange={(e) => void saveCoachSettings(uid, { butlerMayEnableModules: e.target.checked })} />
        <span>
          Butler may turn on Guide meetings
          <span className="block text-xs text-ink-500">Only that module, only on. Butler can never turn a module off or change any other setting.</span>
        </span>
      </label>

      <details className="mt-4">
        <summary className="cursor-pointer text-sm font-medium">Final targets ({Object.keys(coach.finalTargets).length} set)</summary>
        <p className="mb-2 mt-1 text-xs text-ink-500">Where the ramp is heading, per week (butler-v3-plan §3). Leave blank for none.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {FINAL_METRICS.map((def) => (
            <label key={def.key} className="flex items-center justify-between gap-3 text-sm">
              <span title={def.definition}>{def.label} <span className="text-xs text-ink-400">({def.unit})</span></span>
              <input
                className="input w-24"
                type="number"
                min={0}
                defaultValue={coach.finalTargets[def.key] ?? ""}
                onBlur={(e) => void saveCoachSettings(uid, { finalTargets: { [def.key]: e.target.value === "" ? null : Number(e.target.value) } })}
              />
            </label>
          ))}
        </div>
      </details>

      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium">Grade rubrics ({[coach.rubrics.phd, coach.rubrics.life].filter(Boolean).length} of 2 set)</summary>
        <p className="mb-2 mt-1 text-xs text-ink-500">Best grade first; a grade is the first whose every criterion holds. Until set, the grade chips say there is no rubric yet rather than guess one.</p>
        {(["phd", "life"] as const).map((which) => (
          <div key={which} className="mb-2">
            <p className="label mb-1">{which === "phd" ? "PhD" : "Life"}</p>
            <textarea className="input font-mono text-xs" rows={5} value={rubricText[which]} onChange={(e) => setRubricText({ ...rubricText, [which]: e.target.value })} onBlur={() => saveRubric(which)} spellCheck={false} />
          </div>
        ))}
        {rubricError ? <p className="text-xs text-red-600">{rubricError}</p> : null}
      </details>
    </section>
  );
}
