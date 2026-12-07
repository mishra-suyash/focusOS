"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useFeatures } from "@/hooks/use-features";
import { useUserSettings } from "@/hooks/use-user-settings";
import { sessionDayKey } from "@/lib/dates";
import { backfillGuideMeetings, fetchGuideBackfillInputs } from "@/lib/firestore";
import { DEFAULT_GUIDE_NAME, planGuideBackfill, type PlannedMeeting } from "@/lib/guide";

/**
 * plan/23 §2/§4.4 — the first time Guide meetings is switched on (from Settings, the module prompt or
 * over MCP), offer the one-off backfill with a confirm: what it found, nothing written until the person
 * says so. Answered once either way; the MCP `backfill_guide_meetings` and this write the same documents.
 */
export function GuideBackfillOffer() {
  const { user } = useAuth();
  const { isEnabled } = useFeatures();
  const { settings, loaded, update } = useUserSettings();
  const on = isEnabled("guideMeetings");
  const guideName = settings.coach?.guideName?.trim() || DEFAULT_GUIDE_NAME;
  const [planned, setPlanned] = useState<PlannedMeeting[] | null>(null);
  const [cancelled, setCancelled] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const pending = on && loaded && !settings.guideBackfill && Boolean(user);
  const cancelledDates = cancelled.split(/[\s,]+/).filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value));

  useEffect(() => {
    if (!pending || !user) return;
    let alive = true;
    void fetchGuideBackfillInputs(user.uid).then(({ sessions, tasks }) => {
      if (!alive) return;
      const found = planGuideBackfill({ guideName, sessions, sessionDay: sessionDayKey, tasks, now: new Date().toISOString() });
      setPlanned(found);
      // Nothing to offer is still an answer: don't ask again later.
      if (found.length === 0) update({ guideBackfill: { resolvedAt: new Date().toISOString(), created: 0 } });
      else setOpen(true);
    });
    return () => {
      alive = false;
    };
  }, [pending, user?.uid, guideName]);

  if (!pending || !open || !planned || !user) return null;

  async function resolve(add: boolean) {
    if (!user || !planned) return;
    setBusy(true);
    try {
      let created = 0;
      if (add) {
        const { sessions, tasks } = await fetchGuideBackfillInputs(user.uid);
        created = await backfillGuideMeetings(user.uid, planGuideBackfill({ guideName, sessions, sessionDay: sessionDayKey, tasks, cancelledDates, now: new Date().toISOString() }));
      }
      update({ guideBackfill: { resolvedAt: new Date().toISOString(), created } });
      setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-16" role="dialog" aria-label="Add past meetings">
      <div className="card w-full max-w-md p-5">
        <h2 className="text-lg font-semibold">Add past meetings with {guideName}?</h2>
        <p className="mt-1 text-sm text-ink-500">Found in your history. Nothing is added until you say so, and doing it twice adds nothing twice.</p>
        <ul className="my-3 max-h-48 space-y-1 overflow-auto text-sm">
          {planned.map((meeting) => (
            <li key={meeting.id}>
              <b className="capitalize">{meeting.status}</b> · {meeting.date ?? "no date"} <span className="text-xs text-ink-500">({meeting.reason})</span>
            </li>
          ))}
        </ul>
        <label className="mb-4 block text-sm">
          <span className="label mb-1 block">Meetings {guideName} cancelled (dates, optional)</span>
          <input className="input" placeholder="2026-12-02, …" value={cancelled} onChange={(event) => setCancelled(event.target.value)} />
        </label>
        <div className="flex gap-2">
          <button className="btn-primary" disabled={busy} onClick={() => void resolve(true)}>Add them</button>
          <button className="btn-secondary" disabled={busy} onClick={() => void resolve(false)}>Not now</button>
        </div>
      </div>
    </div>
  );
}
