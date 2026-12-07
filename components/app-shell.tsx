"use client";

import { GuideBackfillOffer } from "@/components/guide/guide-backfill-offer";
import {
  BarChart3,
  BookOpen,
  BrainCircuit,
  CalendarClock,
  CheckSquare,
  ChevronDown,
  ClipboardList,
  Flag,
  Gauge,
  Handshake,
  GraduationCap,
  HelpCircle,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  X
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { useToast } from "@/components/toast-host";
import { useUserSettings } from "@/hooks/use-user-settings";
import { FEATURE_MODULES } from "@/lib/features";
import { useTheme } from "@/components/theme-provider";
import { DaySessionBar } from "@/components/day-session-bar";
import { FloatingWidgetButton } from "@/components/floating-widget-button";
import { SoundscapeButton } from "@/components/soundscape-mixer";
import { useFeatures } from "@/hooks/use-features";
import type { ModuleId } from "@/lib/features";
import { MidnightRolloverBanner } from "@/components/midnight-rollover-banner";
import { ReminderBanner } from "@/components/reminder-banner";
import { StartDayNoticeBanner } from "@/components/start-day-notice-banner";
import { UsageOverlay } from "@/components/usage-overlay";
import { clsx } from "clsx";

interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  /** Absent = always shown (core). Present = filtered by useFeatures().isEnabled. */
  moduleId?: ModuleId;
  group: "primary" | "more";
}

/**
 * Plan §9.3's nav table (literal): Today/Tasks/Plan/Papers are always
 * primary (core modules); Courses/Revise/Goals are primary only when their
 * module is on, hidden (not demoted to More) when it's off. Note this gives
 * a Research-pack user 6 primary items (core 4 + Revise + Goals), not the 5
 * §9.8's acceptance criterion states — that criterion appears to be
 * inconsistent with §9.3's own table rather than derivable from it; §9.3 is
 * the more specific, authoritative source, so its table wins here and the
 * discrepancy is left for a human to resolve rather than silently
 * reinterpreted (e.g. by demoting Goals to More, which §9.3 explicitly
 * doesn't do for any pack). Daily/Weekly wrap-up and Analytics/Insights live
 * in the More group. Settings is rendered separately, pinned as a footer
 * item, and `workload` has no nav row at all — it's a dashboard widget, not
 * a destination.
 */
const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Today", icon: LayoutDashboard, group: "primary" },
  { href: "/tasks", label: "Tasks", icon: CheckSquare, group: "primary" },
  { href: "/plan/day", label: "Plan", icon: CalendarClock, group: "primary" },
  { href: "/papers", label: "Papers", icon: BookOpen, group: "primary" },
  { href: "/courses", label: "Courses", icon: GraduationCap, moduleId: "courses", group: "primary" },
  { href: "/review", label: "Revise", icon: BrainCircuit, moduleId: "revise", group: "primary" },
  { href: "/goals", label: "Goals", icon: Flag, moduleId: "goals", group: "primary" },
  { href: "/coach", label: "Coach", icon: Gauge, moduleId: "coach", group: "primary" },
  { href: "/guide", label: "Guide meetings", icon: Handshake, moduleId: "guideMeetings", group: "primary" },
  { href: "/reviews/daily", label: "Daily wrap-up", icon: ClipboardList, group: "more" },
  { href: "/analytics", label: "Analytics", icon: BarChart3, moduleId: "analytics", group: "more" },
  { href: "/insights", label: "AI Insights", icon: Sparkles, moduleId: "insights", group: "more" }
];

const SETTINGS_ITEM: NavItem = { href: "/settings", label: "Settings", icon: Settings, group: "primary" };
const HELP_ITEM: NavItem = { href: "/help", label: "Help", icon: HelpCircle, group: "primary" };

function NavLink({ item, pathname, onNavigate }: { item: NavItem; pathname: string; onNavigate?: () => void }) {
  const Icon = item.icon;
  const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      className={clsx(
        "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium outline-none transition focus:ring-2 focus:ring-moss-500",
        active ? "bg-moss-600 text-white" : "text-ink-600 hover:bg-ink-100 dark:text-ink-300 dark:hover:bg-ink-800"
      )}
    >
      <Icon className="h-4 w-4" />
      {item.label}
    </Link>
  );
}

/** Shared nav list (primary items, collapsible "More" group, admin link) — used by both the
 * desktop sidebar and the mobile drawer so the two stay in sync automatically. */
function SidebarNav({
  primaryItems,
  moreItems,
  adminItem,
  moreOpen,
  setMoreOpen,
  pathname,
  onNavigate,
  hiddenModuleCount = 0
}: {
  primaryItems: NavItem[];
  moreItems: NavItem[];
  adminItem: NavItem | null;
  moreOpen: boolean;
  setMoreOpen: (fn: (current: boolean) => boolean) => void;
  pathname: string;
  onNavigate?: () => void;
  hiddenModuleCount?: number;
}) {
  return (
    <nav className="flex-1 space-y-1">
      {primaryItems.map((item) => (
        <NavLink key={item.href} item={item} pathname={pathname} onNavigate={onNavigate} />
      ))}
      {moreItems.length > 0 ? (
        <div className="pt-1">
          <button
            className="flex w-full items-center justify-between rounded-md px-3 py-2 text-sm font-medium text-ink-500 outline-none transition hover:bg-ink-100 focus:ring-2 focus:ring-moss-500 dark:text-ink-400 dark:hover:bg-ink-800"
            onClick={() => setMoreOpen((current) => !current)}
          >
            More
            <ChevronDown className={clsx("h-4 w-4 transition-transform", moreOpen && "rotate-180")} />
          </button>
          {moreOpen ? (
            <div className="mt-1 space-y-1">
              {moreItems.map((item) => (
                <NavLink key={item.href} item={item} pathname={pathname} onNavigate={onNavigate} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {adminItem ? <NavLink item={adminItem} pathname={pathname} onNavigate={onNavigate} /> : null}
      {hiddenModuleCount > 0 ? (
        <Link
          href="/settings/features"
          onClick={onNavigate}
          className="block rounded-md px-3 py-2 text-xs text-ink-400 outline-none transition hover:bg-ink-100 hover:text-ink-600 focus:ring-2 focus:ring-moss-500 dark:text-ink-500 dark:hover:bg-ink-800 dark:hover:text-ink-300"
        >
          +{hiddenModuleCount} more module{hiddenModuleCount === 1 ? "" : "s"} available
        </Link>
      ) : null}
    </nav>
  );
}

/**
 * plan/23 §2 — a module switched over MCP (`set_module_enabled`) says so once, in every open tab:
 * "Guide meetings enabled via MCP (butler)". The change already on file when the tab opened is not news.
 */
function ModuleChangeToast() {
  const { settings, loaded } = useUserSettings();
  const toast = useToast();
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!loaded) return;
    const change = settings.moduleChange;
    if (seen.current === undefined) {
      seen.current = change?.at ?? "";
      return;
    }
    if (!change || change.at === seen.current) return;
    seen.current = change.at;
    const label = FEATURE_MODULES[change.key as keyof typeof FEATURE_MODULES]?.label ?? change.key;
    toast({ message: `${label} ${change.enabled ? "enabled" : "disabled"} via MCP (${change.by})`, broadcast: false });
  }, [loaded, settings.moduleChange, toast]);
  return null;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user, role, logOut, loading, isDemoMode } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { isEnabled } = useFeatures();
  const [maintenanceMode, setMaintenanceMode] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    fetch("/api/public/sign-in-methods")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setMaintenanceMode(Boolean(data?.maintenanceMode)))
      .catch(() => undefined);
  }, []);

  // The drawer is only ever opened from the header hamburger below `lg`; once a navigation
  // actually lands (route changes), there's nothing left to show it for.
  useEffect(() => {
    setMobileNavOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    document.body.style.overflow = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setMobileNavOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [mobileNavOpen]);

  if (loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-ink-50 dark:bg-ink-950">
        <span className="grid h-12 w-12 animate-pulse place-items-center rounded-lg bg-moss-600 text-xl font-bold text-white">F</span>
        <p className="text-sm text-ink-500 dark:text-ink-400">Loading FocusOS…</p>
      </div>
    );
  }

  if (!user) return null;

  const visible = NAV_ITEMS.filter((item) => !item.moduleId || isEnabled(item.moduleId));
  const primaryItems = visible.filter((item) => item.group === "primary");
  const moreItems = visible.filter((item) => item.group === "more");
  // plan/13 D12 — module-gated nav items just vanish with no in-nav cue that more exist, once a
  // returning user has dismissed onboarding. A real discovery path already exists (Settings ->
  // "Manage features"), this just keeps a persistent, low-key pointer to it.
  const hiddenModuleCount = NAV_ITEMS.filter((item) => item.moduleId && !isEnabled(item.moduleId)).length;
  const adminItem = role === "owner" || role === "admin" ? { href: "/admin", label: "Admin", icon: ShieldCheck, group: "primary" as const } : null;

  return (
    <div className="min-h-screen bg-ink-50 text-ink-950 dark:bg-ink-950 dark:text-ink-50">
      <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col border-r border-ink-200 bg-white p-4 dark:border-ink-800 dark:bg-ink-900 lg:flex">
        <Link href="/dashboard" className="flex items-center gap-3 px-2 py-3">
          <span className="grid h-9 w-9 place-items-center rounded-md bg-moss-600 font-bold text-white">F</span>
          <div>
            <p className="text-base font-semibold">FocusOS</p>
            <p className="text-xs text-ink-500 dark:text-ink-400">Research command center</p>
          </div>
        </Link>
        <div className="mt-8 flex flex-1 flex-col">
          <SidebarNav
            primaryItems={primaryItems}
            moreItems={moreItems}
            adminItem={adminItem}
            moreOpen={moreOpen}
            setMoreOpen={setMoreOpen}
            pathname={pathname}
            hiddenModuleCount={hiddenModuleCount}
          />
        </div>
        <div className="border-t border-ink-200 pt-2 dark:border-ink-800">
          <NavLink item={SETTINGS_ITEM} pathname={pathname} />
          <NavLink item={HELP_ITEM} pathname={pathname} />
        </div>
      </aside>
      {mobileNavOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMobileNavOpen(false)} />
          <div className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col overflow-y-auto border-r border-ink-200 bg-white p-4 dark:border-ink-800 dark:bg-ink-900">
            <div className="mb-6 flex items-center justify-between gap-2">
              <Link href="/dashboard" className="flex items-center gap-3 px-2 py-1" onClick={() => setMobileNavOpen(false)}>
                <span className="grid h-9 w-9 place-items-center rounded-md bg-moss-600 font-bold text-white">F</span>
                <div>
                  <p className="text-base font-semibold">FocusOS</p>
                  <p className="text-xs text-ink-500 dark:text-ink-400">Research command center</p>
                </div>
              </Link>
              <button className="btn-secondary px-2" onClick={() => setMobileNavOpen(false)} aria-label="Close navigation menu">
                <X className="h-4 w-4" />
              </button>
            </div>
            <SidebarNav
              primaryItems={primaryItems}
              moreItems={moreItems}
              adminItem={adminItem}
              moreOpen={moreOpen}
              setMoreOpen={setMoreOpen}
              pathname={pathname}
              onNavigate={() => setMobileNavOpen(false)}
              hiddenModuleCount={hiddenModuleCount}
            />
            <div className="border-t border-ink-200 pt-2 dark:border-ink-800">
              <NavLink item={SETTINGS_ITEM} pathname={pathname} onNavigate={() => setMobileNavOpen(false)} />
              <NavLink item={HELP_ITEM} pathname={pathname} onNavigate={() => setMobileNavOpen(false)} />
            </div>
          </div>
        </div>
      ) : null}
      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 border-b border-ink-200 bg-white/90 px-4 py-3 backdrop-blur dark:border-ink-800 dark:bg-ink-900/90">
          <div className="flex items-center justify-between gap-3">
            <button
              className="btn-secondary px-2 lg:hidden"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="ml-auto flex items-center gap-2">
              {isDemoMode ? (
                <span className="rounded-md bg-amberline/15 px-2 py-1 text-xs font-medium text-amberline">Env needed</span>
              ) : null}
              <DaySessionBar />
              <SoundscapeButton />
              <FloatingWidgetButton />
              <button className="btn-secondary px-2" onClick={toggleTheme} aria-label="Toggle dark mode">
                {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
              <div className="hidden text-right sm:block">
                <p className="text-sm font-medium">{user.displayName ?? (user.isAnonymous ? "Guest" : "FocusOS Scholar")}</p>
                <p className="text-xs text-ink-500 dark:text-ink-400">{user.email || "Guest session"}</p>
              </div>
              <button className="btn-secondary px-2" onClick={logOut} aria-label="Sign out">
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>
        </header>
        {maintenanceMode ? (
          <div className="border-b border-amberline/30 bg-amberline/10 px-4 py-2 text-center text-xs font-medium text-ink-700 dark:text-ink-200">
            FocusOS is in maintenance mode. Some features may be limited.
          </div>
        ) : null}
        <MidnightRolloverBanner />
        <ReminderBanner />
        <StartDayNoticeBanner />
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">{children}</main>
      </div>
      <ModuleChangeToast />
      <GuideBackfillOffer />
      <UsageOverlay />
    </div>
  );
}
