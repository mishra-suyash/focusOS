"use client";

import { orderBy } from "firebase/firestore";
import { Headphones } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { SectionHeader } from "@/components/section-header";
import { useAuth } from "@/components/auth-provider";
import { FloatingWidgetCustomizeDialog } from "@/components/floating-widget-customize-dialog";
import { CoachSettings } from "@/components/coach-settings";
import { ConnectedAppsSettings } from "@/components/connected-apps-settings";
import { DayShapeSettings } from "@/components/day-shape-settings";
import { GoogleCalendarSettings } from "@/components/google-calendar-settings";
import { InfoHint } from "@/components/info-hint";
import { ReadingHabitSettings } from "@/components/reading-habit-settings";
import { StreakSettings } from "@/components/streak-settings";
import { TermsPanel } from "@/components/terms-panel";
import { useSoundscape } from "@/components/soundscape-provider";
import { useTheme } from "@/components/theme-provider";
import { useFeatures } from "@/hooks/use-features";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useUserSettings } from "@/hooks/use-user-settings";
import { useWorkdaySession } from "@/components/workday-session-provider";
import { resolveSounds, type CueName } from "@/lib/cues";
import { downloadFullExportJson, downloadPomodoroCsv } from "@/lib/export";
import { DEFAULT_TIMEZONE } from "@/lib/google-calendar";
import { requestNotificationPermission } from "@/lib/notify";
import { DEFAULT_MAX_REVISIONS_PER_DAY, DEFAULT_MAX_REVISION_MINUTES_PER_DAY, DEFAULT_LADDER } from "@/lib/revision";
import { playCue, unlockAudio } from "@/lib/sounds";
import { DEFAULT_MAX_CHUNK_MINUTES, DEFAULT_MIN_CHUNK_MINUTES } from "@/lib/timeline";
import { useUserTier } from "@/lib/tiers";
import type { DayTemplate, UserSettings } from "@/types";

const DAY_END_OPTIONS = [
  { value: "00:00", label: "Midnight" },
  { value: "01:00", label: "1:00 am" },
  { value: "02:00", label: "2:00 am" },
  { value: "03:00", label: "3:00 am" },
  { value: "04:00", label: "4:00 am" },
  { value: "05:00", label: "5:00 am" }
];

export default function SettingsPage() {
  const { user, isDemoMode } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { hydrationMinutes, breakMinutes, setHydrationMinutes, setBreakMinutes } = useWorkdaySession();
  const { settings, update: updateSettings } = useUserSettings();
  const coachOn = useFeatures().isEnabled("coach");
  const { items: templates } = useUserCollection<DayTemplate>("dayTemplates", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { tier, limits: tierLimits, allowedModels } = useUserTier();
  const [exporting, setExporting] = useState<"json" | "csv" | null>(null);
  const [floatingWidgetCustomizeOpen, setFloatingWidgetCustomizeOpen] = useState(false);

  function updateRevisionCap(field: "maxRevisionsPerDay" | "maxRevisionMinutesPerDay", value: number) {
    const ceiling = field === "maxRevisionsPerDay" ? tierLimits.maxRevisionsPerDay : tierLimits.maxRevisionMinutesPerDay;
    updateSettings({ [field]: Math.max(1, Math.min(value, ceiling)) });
  }

  async function exportJson() {
    if (!user) return;
    setExporting("json");
    try {
      await downloadFullExportJson(user.uid);
    } finally {
      setExporting(null);
    }
  }

  async function exportCsv() {
    if (!user) return;
    setExporting("csv");
    try {
      await downloadPomodoroCsv(user.uid);
    } finally {
      setExporting(null);
    }
  }

  return (
    <>
      <SectionHeader title="Settings" eyebrow="Workspace" />
      {/* plan/22 S1 — minmax(0,1fr), not the implicit auto column: one unbreakable child set the
          whole column to 393px on a 375px phone and the page scrolled sideways. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2">
        <section className="card p-5">
          <h2 className="mb-4 text-lg font-semibold">Profile</h2>
          <dl className="space-y-3 text-sm">
            <div><dt className="label">Name</dt><dd>{user?.displayName ?? "FocusOS Scholar"}</dd></div>
            <div><dt className="label">Email</dt><dd>{user?.email ?? "Guest"}</dd></div>
            <div><dt className="label">User ID</dt><dd className="break-all font-mono text-xs">{user?.uid}</dd></div>
          </dl>
        </section>
        <section className="card p-5">
          <h2 className="mb-4 text-lg font-semibold">Features</h2>
          <p className="mb-3 text-xs text-ink-500">Turn optional modules like Courses, Revise, Goals, or Analytics on or off.</p>
          <Link href="/settings/features" className="btn-secondary py-1.5 text-xs">Manage features</Link>
        </section>
        <section className="card p-5">
          <h2 className="mb-4 text-lg font-semibold">Routine</h2>
          <p className="mb-3 text-xs text-ink-500">Sleep, meals, gym, or a custom recurring block — whichever are on appear locked on every matching day.</p>
          <Link href="/settings/routine" className="btn-secondary py-1.5 text-xs">Manage routine</Link>
        </section>
        <TermsPanel />
        <section className="card p-5">
          <h2 className="mb-4 text-lg font-semibold">Preferences</h2>
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-md bg-ink-50 p-3 dark:bg-ink-800">
              <div>
                <p className="text-sm font-medium">Dark mode</p>
                <p className="text-xs text-ink-500">Current theme: {theme}</p>
              </div>
              <button className="btn-secondary" onClick={toggleTheme}>Toggle</button>
            </div>
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>Timezone</span>
              <TimezoneSelect value={settings.timezone ?? DEFAULT_TIMEZONE} onChange={(timezone) => updateSettings({ timezone })} />
            </label>
            <p className="text-xs text-ink-500">Used for anything with a real clock time, including Google Calendar sync.</p>
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>My day ends at</span>
              <select className="input w-40" value={settings.dayEndsAt ?? "00:00"} onChange={(event) => updateSettings({ dayEndsAt: event.target.value })}>
                {DAY_END_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-xs text-ink-500">
              Work and wrap-ups before this time count for the day before. Blocks stay on their own date. Sessions already logged don&apos;t move.
            </p>
          </div>
        </section>
        <GoogleCalendarSettings />
        <ConnectedAppsSettings />
        <section className="card p-5">
          <h2 className="mb-4 text-lg font-semibold">Reminders, sounds &amp; notifications</h2>
          <div className="space-y-3">
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>Hydration reminder every</span>
              <input
                className="input w-24"
                type="number"
                min={15}
                value={hydrationMinutes}
                onChange={(e) => setHydrationMinutes(Number(e.target.value))}
              />
              <span className="text-xs text-ink-500">min</span>
            </label>
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>Break reminder every</span>
              <input className="input w-24" type="number" min={15} value={breakMinutes} onChange={(e) => setBreakMinutes(Number(e.target.value))} />
              <span className="text-xs text-ink-500">min</span>
            </label>
            <p className="text-xs text-ink-500">Reminders fire while your day is started and FocusOS is open in any tab, including the reader. With several tabs open, each reminder arrives once.</p>
          </div>
          <SoundSettings value={settings.sounds} onChange={(sounds) => updateSettings({ sounds })} />
          <BackgroundSoundSettings />
          <NotificationSettings value={settings.notifications} onChange={(notifications) => updateSettings({ notifications })} />
          {/* plan/16 §5.7 / Phase 6 — opt-in, default off, and the permission is requested from this
              real click, never on page load. `SittingNotificationSettings` reads the live
              `Notification.permission` rather than the stored `granted` flag, because a permission
              revoked in browser settings never tells the app. */}
          <SittingNotificationSettings
            value={settings.sittingNotifications}
            onChange={(sittingNotifications) => updateSettings({ sittingNotifications })}
          />
        </section>
        <section className="card p-5">
          <h2 className="mb-4 flex items-center gap-1 text-lg font-semibold">
            Sittings
            <InfoHint term="sitting" />
          </h2>
          <p className="mb-3 text-xs text-ink-500">
            How long one block of work may be. Anything bigger is split into several sittings across the week, each planned and
            timed separately, so a six-hour task becomes blocks you can actually sit down to instead of one that never fits.
          </p>
          <div className="space-y-3">
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>Longest sitting</span>
              <input
                className="input w-24"
                type="number"
                min={15}
                max={240}
                step={5}
                value={settings.maxChunkMinutes ?? DEFAULT_MAX_CHUNK_MINUTES}
                onChange={(e) => updateSettings({ maxChunkMinutes: Math.max(15, Math.min(240, Number(e.target.value))) })}
              />
              <span className="text-xs text-ink-500">min</span>
            </label>
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>Shortest sitting</span>
              <input
                className="input w-24"
                type="number"
                min={5}
                max={60}
                step={5}
                value={settings.minChunkMinutes ?? DEFAULT_MIN_CHUNK_MINUTES}
                onChange={(e) => updateSettings({ minChunkMinutes: Math.max(5, Math.min(60, Number(e.target.value))) })}
              />
              <span className="text-xs text-ink-500">min</span>
            </label>
            <p className="text-xs text-ink-500">
              A remainder shorter than this is merged into the sitting before it rather than scheduled on its own. Changing either
              number reshapes next week&apos;s proposals; blocks already on a day are left alone.
            </p>
          </div>
        </section>
        <DayShapeSettings />
        <ReadingHabitSettings />
        <StreakSettings />
        {coachOn ? <CoachSettings /> : null}
        <section className="card p-5">
          <h2 className="mb-4 text-lg font-semibold">Floating widget</h2>
          <p className="mb-3 text-xs text-ink-500">
            The picture-in-picture button near the top of the app floats a small, resizable, always-on-top window with your focus timer. Choose what shows in it. Chromium browsers only (Chrome, Edge, Arc, Dia).
          </p>
          <p className="mb-3 text-xs text-ink-500">
            Two new cards are available: <strong>What&apos;s next</strong> (the next block, with a button that starts a correctly-sized
            session) and <strong>Today&apos;s score</strong>. If you&apos;ve customized this list before, they start switched off — turn
            them on below.
          </p>
          <button className="btn-secondary py-1.5 text-xs" onClick={() => setFloatingWidgetCustomizeOpen(true)}>
            Customize
          </button>
        </section>
        <section className="card p-5">
          <h2 className="mb-4 flex items-center gap-1 text-lg font-semibold">
            Break-day template
            <InfoHint term="breakDayTemplate" />
          </h2>
          <p className="mb-3 text-xs text-ink-500">
            Applied by &ldquo;Start day&rdquo; instead of your workday template on days with no active semester term (or an explicit break term).
          </p>
          <select
            className="input"
            value={settings.breakTemplateId ?? ""}
            onChange={(e) => updateSettings({ breakTemplateId: e.target.value || undefined })}
          >
            <option value="">Use the workday template</option>
            {templates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name}
              </option>
            ))}
          </select>
        </section>
        <section className="card p-5">
          <h2 className="mb-4 text-lg font-semibold">Plan</h2>
          <div className="space-y-2 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-ink-500">Tier</span>
              <span className="font-medium">{tier?.name ?? "Default (no tiers configured)"}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-ink-500">AI models available</span>
              <span className="font-medium">{allowedModels.length > 0 ? allowedModels.join(", ") : "none"}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-ink-500">AI monthly budget</span>
              <span className="font-medium">${tierLimits.aiMonthlyBudgetUsd}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-ink-500">Attached-PDF storage</span>
              <span className="font-medium">{tierLimits.blobQuotaMb} MB</span>
            </div>
          </div>
          <p className="mt-3 text-xs text-ink-500">Plan limits are set by an admin. There&apos;s no self-service upgrade screen yet.</p>
        </section>
        <section className="card p-5">
          <h2 className="mb-4 text-lg font-semibold">Revision</h2>
          <div className="space-y-3">
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>Max items per day</span>
              <input
                className="input w-24"
                type="number"
                min={1}
                max={tierLimits.maxRevisionsPerDay}
                value={settings.maxRevisionsPerDay ?? DEFAULT_MAX_REVISIONS_PER_DAY}
                onChange={(e) => updateRevisionCap("maxRevisionsPerDay", Number(e.target.value))}
              />
            </label>
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>Max minutes per day</span>
              <input
                className="input w-24"
                type="number"
                min={5}
                max={tierLimits.maxRevisionMinutesPerDay}
                value={settings.maxRevisionMinutesPerDay ?? DEFAULT_MAX_REVISION_MINUTES_PER_DAY}
                onChange={(e) => updateRevisionCap("maxRevisionMinutesPerDay", Number(e.target.value))}
              />
            </label>
            <p className="text-xs text-ink-500">
              Revision schedule: {DEFAULT_LADDER.join(", ")} days. Overflow past today&apos;s cap rolls forward, it never disappears. Your plan&apos;s ceiling is{" "}
              {tierLimits.maxRevisionsPerDay} items / {tierLimits.maxRevisionMinutesPerDay} min.
            </p>
            <p className="text-xs text-ink-500">
              Your Focus timer&apos;s work session length (currently {settings.workMinutes ?? 25}m, changed via a preset on the timer itself)
              also sizes revision time estimates, course weekly-hours totals, and Plan block durations — not just focus sessions.
            </p>
          </div>
        </section>
        <section className="card p-5">
          <h2 className="mb-4 text-lg font-semibold">Export data</h2>
          <div className="space-y-3">
            <p className="text-sm text-ink-600 dark:text-ink-300">Download your data to analyze with an external AI tool or back it up.</p>
            <div className="flex flex-wrap gap-2">
              <button className="btn-secondary" onClick={exportJson} disabled={exporting !== null}>
                {exporting === "json" ? "Exporting..." : "Download full export (JSON)"}
              </button>
              <button className="btn-secondary" onClick={exportCsv} disabled={exporting !== null}>
                {exporting === "csv" ? "Exporting..." : "Download focus session log (CSV)"}
              </button>
            </div>
          </div>
        </section>
        <section className="card p-5 lg:col-span-2">
          <h2 className="mb-4 text-lg font-semibold">Firebase status</h2>
          <p className="text-sm text-ink-600 dark:text-ink-300">
            {isDemoMode
              ? "Firebase environment variables are missing. Configure .env.local or Vercel environment variables before production use."
              : "Firebase Auth and Firestore are configured from environment variables."}
          </p>
        </section>
      </div>
      {floatingWidgetCustomizeOpen ? (
        <FloatingWidgetCustomizeDialog
          settings={settings}
          onChange={(itemIds) => updateSettings({ floatingWidgetItems: itemIds })}
          onClose={() => setFloatingWidgetCustomizeOpen(false)}
        />
      ) : null}
    </>
  );
}

/** `Intl.supportedValuesOf` is widely supported in evergreen browsers but not guaranteed — falls
 * back to a plain text input (still just an IANA string, same validity requirement) if it's
 * missing, rather than blocking the whole timezone field on one API's availability. */
function TimezoneSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : null;
  if (!zones) {
    return <input className="input w-48" value={value} onChange={(e) => onChange(e.target.value)} placeholder="e.g. Asia/Kolkata" />;
  }
  // Chrome's list uses legacy names (Asia/Calcutta, not the DEFAULT_TIMEZONE Asia/Kolkata); a value
  // missing from it would make the select silently show the first zone (Africa/Abidjan).
  const options = zones.includes(value) ? zones : [value, ...zones];
  return (
    <select className="input w-48" value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((zone) => (
        <option key={zone} value={zone}>
          {zone}
        </option>
      ))}
    </select>
  );
}

/**
 * plan/16 §5.7 — the opt-in for sitting notifications, and the one place browser permission is ever
 * requested deliberately (from this click, never on page load).
 *
 * `granted` is stored only so the row can render something sensible before the browser is asked;
 * every decision about whether a notification may actually fire reads the live
 * `Notification.permission`, in `WorkdaySessionProvider`. Turning the switch on when permission has
 * been denied is allowed and honest: the row says the browser is blocking it, and points at the
 * only place that can be fixed, which is the browser's own site settings.
 */
function SittingNotificationSettings({
  value,
  onChange
}: {
  value: { enabled: boolean; leadMinutes: number; granted?: boolean } | undefined;
  onChange: (value: { enabled: boolean; leadMinutes: number; granted?: boolean }) => void;
}) {
  const current = value ?? { enabled: false, leadMinutes: 5 };
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  useEffect(() => {
    setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  }, []);

  async function toggle(enabled: boolean) {
    if (enabled && typeof Notification !== "undefined" && Notification.permission === "default") {
      const result = await Notification.requestPermission();
      setPermission(result);
      onChange({ ...current, enabled, granted: result === "granted" });
      return;
    }
    onChange({ ...current, enabled, granted: permission === "granted" });
  }

  return (
    <div className="mt-4 space-y-2 border-t border-ink-100 pt-4 dark:border-ink-800">
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>Notify me at the start and end of a sitting</span>
        <input type="checkbox" className="h-4 w-4" checked={current.enabled} onChange={(e) => void toggle(e.target.checked)} />
      </label>
      {current.enabled ? (
        <label className="flex items-center justify-between gap-3 text-sm">
          <span>Warn me this long before</span>
          <input
            className="input w-24"
            type="number"
            min={0}
            max={60}
            value={current.leadMinutes}
            onChange={(e) => onChange({ ...current, leadMinutes: Math.max(0, Math.min(60, Number(e.target.value))) })}
          />
          <span className="text-xs text-ink-500">min</span>
        </label>
      ) : null}
      <p className="text-xs text-ink-500">
        {permission === "unsupported"
          ? "This browser doesn't support notifications."
          : permission === "denied"
            ? "Your browser is blocking notifications for this site — allow them in its site settings to receive these."
            : "One notification before a work block starts, and one when it ends. Sent from the app itself, so the floating window doesn't need to be open."}
      </p>
    </div>
  );
}

const CUE_ROWS: { cue: CueName; label: string; hint?: string }[] = [
  { cue: "sessionEnd", label: "A focus session runs out" },
  { cue: "breakEnd", label: "A break runs out" },
  { cue: "headsUp", label: "A sitting is about to start", hint: "Needs “Notify me at the start and end of a sitting” below." },
  { cue: "reminder", label: "Hydration and break reminders" },
  { cue: "blockClosed", label: "A block closes" }
];

/**
 * plan/18 §5.5 — every sound is a public-domain recording in `public/sounds/` (lib/sounds.ts). Only
 * the two timer chimes are on until changed (§6 D1). Each ▶ button doubles as the click that unlocks audio for this tab.
 * Sounds play from one open tab at a time, and never from the floating widget.
 */
function SoundSettings({ value, onChange }: { value: UserSettings["sounds"]; onChange: (value: NonNullable<UserSettings["sounds"]>) => void }) {
  const sounds = resolveSounds(value);
  const save = (patch: Partial<NonNullable<UserSettings["sounds"]>>) =>
    onChange({ enabled: sounds.enabled, volume: sounds.volume, cues: sounds.cues, ...patch });

  function test(cue: CueName) {
    unlockAudio();
    playCue(cue, sounds.volume);
  }

  return (
    <div className="mt-4 space-y-2 border-t border-ink-100 pt-4 dark:border-ink-800">
      <label className="flex items-center justify-between gap-3 text-sm">
        <span className="font-medium">Alert sounds</span>
        <input type="checkbox" className="h-4 w-4" checked={sounds.enabled} onChange={(e) => save({ enabled: e.target.checked })} />
      </label>
      {sounds.enabled ? (
        <>
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>Volume</span>
            <input
              className="w-40"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={sounds.volume}
              onChange={(e) => save({ volume: Number(e.target.value) })}
              aria-label="Sound volume"
            />
          </label>
          <p className="label pt-1">Play a sound when</p>
          {CUE_ROWS.map(({ cue, label, hint }) => (
            <div key={cue} className="flex items-center justify-between gap-3 text-sm">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={sounds.cues[cue]}
                  onChange={(e) => save({ cues: { ...sounds.cues, [cue]: e.target.checked } })}
                />
                <span>
                  {label}
                  {hint ? <span className="block text-xs text-ink-500">{hint}</span> : null}
                </span>
              </label>
              <button type="button" className="btn-secondary px-2 py-0.5 text-xs" onClick={() => test(cue)} aria-label={`Play the sound for: ${label}`}>
                ▶
              </button>
            </div>
          ))}
          <p className="text-xs text-ink-500">
            Sounds play from one open FocusOS tab at a time. A tab can only play sound after you have clicked somewhere in it since it was
            opened or reloaded.
          </p>
        </>
      ) : null}
    </div>
  );
}

/** The mixer itself lives in the top bar (`SoundscapeButton`); this row only says where, and holds its one standing preference. */
function BackgroundSoundSettings() {
  const { mix, setAutoFocus } = useSoundscape();
  return (
    <div className="mt-4 space-y-2 border-t border-ink-100 pt-4 dark:border-ink-800">
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <Headphones className="h-4 w-4" />
        Background sounds
      </p>
      <p className="text-xs text-ink-500">
        Rain, fire, café, waves and more. Mix them with the headphones button in the top bar (also in the reader), and play or
        pause them from the floating widget.
      </p>
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>Also play the mix while a focus session runs</span>
        <input type="checkbox" className="h-4 w-4" checked={mix.autoFocus} onChange={(e) => setAutoFocus(e.target.checked)} />
      </label>
    </div>
  );
}

/**
 * plan/18 §4 — N1 (opt-in) and N3 (on unless turned off — what it did before it had a setting). The
 * permission is asked from this click only when it hasn't been answered; the live
 * `Notification.permission` stays the authority at every fire site (`lib/notify.ts`).
 */
function NotificationSettings({
  value,
  onChange
}: {
  value: UserSettings["notifications"];
  onChange: (value: NonNullable<UserSettings["notifications"]>) => void;
}) {
  const current = { timerEnd: value?.timerEnd ?? false, blockStart: value?.blockStart ?? true };

  async function toggle(field: "timerEnd" | "blockStart", enabled: boolean) {
    if (enabled) await requestNotificationPermission();
    onChange({ ...current, [field]: enabled });
  }

  return (
    <div className="mt-4 space-y-2 border-t border-ink-100 pt-4 dark:border-ink-800">
      <p className="text-sm font-medium">Notifications</p>
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>Notify me when a focus session or break runs out</span>
        <input type="checkbox" className="h-4 w-4" checked={current.timerEnd} onChange={(e) => void toggle("timerEnd", e.target.checked)} />
      </label>
      <p className="text-xs text-ink-500">Skipped while you&rsquo;re looking at FocusOS or its floating widget &mdash; the survey is already in front of you.</p>
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>Announce each work block as it starts</span>
        <input type="checkbox" className="h-4 w-4" checked={current.blockStart} onChange={(e) => void toggle("blockStart", e.target.checked)} />
      </label>
      <p className="text-xs text-ink-500">Never for sleep, meal, break or free blocks.</p>
    </div>
  );
}
