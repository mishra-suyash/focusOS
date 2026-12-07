"use client";

import { useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useTodayBody } from "@/hooks/use-today-body";
import { useUserSettings } from "@/hooks/use-user-settings";
import { checkinIsDone } from "@/lib/body";
import { COACH_DEFAULTS } from "@/lib/coach";
import { saveCheckin, saveManualWeighIn } from "@/lib/firestore";

/**
 * plan/23 §7.1/§6 — the morning prompt on first open: wake time (prefilled with the anchor), bed time last
 * night, energy 1–5. Three taps. Underneath, the weigh-in prompt while there is no reading for today
 * (OpenGym's next sync replaces a hand-entered one). Gone once both are done; only with the Coach module on.
 */
export function CheckinCard() {
  const { user } = useAuth();
  const { settings } = useUserSettings();
  const body = useTodayBody();
  const anchor = settings.coach?.wakeAnchor ?? COACH_DEFAULTS.wakeAnchor;
  const [wake, setWake] = useState(anchor);
  const [bed, setBed] = useState("23:00");
  const [energy, setEnergy] = useState<number | null>(null);
  const [weight, setWeight] = useState("");
  const [busy, setBusy] = useState(false);
  const needCheckin = !checkinIsDone(body.todaysCheckin);
  const needWeight = !body.weighedInToday && body.synced;
  if (!user || !body.enabled || (!needCheckin && !needWeight)) return null;

  return (
    <section className="card space-y-3 p-4" aria-label="Morning check-in">
      {needCheckin ? (
        <div className="space-y-2">
          <p className="label">Morning check-in</p>
          <div className="flex flex-wrap items-end gap-3 text-sm">
            <label>
              <span className="label mb-1 block">Woke at</span>
              <input className="input w-32" type="time" value={wake} onChange={(event) => setWake(event.target.value)} />
            </label>
            <label>
              <span className="label mb-1 block">Bed last night</span>
              <input className="input w-32" type="time" value={bed} onChange={(event) => setBed(event.target.value)} />
            </label>
            <div>
              <span className="label mb-1 block">Energy</span>
              <div className="flex gap-1" role="radiogroup" aria-label="Energy, 1 to 5">
                {[1, 2, 3, 4, 5].map((value) => (
                  <button key={value} role="radio" aria-checked={energy === value} className={energy === value ? "btn-primary h-9 w-9 p-0" : "btn-secondary h-9 w-9 p-0"} onClick={() => setEnergy(value)}>{value}</button>
                ))}
              </div>
            </div>
            <button className="btn-primary" disabled={busy || energy === null} onClick={async () => { setBusy(true); try { await saveCheckin(user.uid, body.today, { wakeTime: wake, bedTime: bed, energyAM: energy ?? undefined }); } finally { setBusy(false); } }}>Save</button>
          </div>
        </div>
      ) : null}
      {needWeight ? (
        <form
          className="flex flex-wrap items-end gap-2 text-sm"
          onSubmit={async (event) => {
            event.preventDefault();
            const kg = Number(weight);
            if (!kg || kg < 20 || kg > 400) return;
            setBusy(true);
            try { await saveManualWeighIn(user.uid, body.today, kg); setWeight(""); } finally { setBusy(false); }
          }}
        >
          <label>
            <span className="label mb-1 block">Weigh-in (kg)</span>
            <input className="input w-28" inputMode="decimal" value={weight} onChange={(event) => setWeight(event.target.value)} placeholder="no reading yet" />
          </label>
          <button className="btn-secondary" disabled={busy || !weight}>Log</button>
        </form>
      ) : null}
    </section>
  );
}
