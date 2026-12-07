"use client";

import { orderBy } from "firebase/firestore";
import { useMemo } from "react";
import { useFeatures } from "@/hooks/use-features";
import { useUserCollection } from "@/hooks/use-user-collection";
import { useUserSettings } from "@/hooks/use-user-settings";
import type { DayLayerSources } from "@/lib/day-layers";
import type { Course, RecurringTaskTemplate, Term } from "@/types";

/** What `openedDaySlots` needs to build a day as the app opens it (classes, commitments, routine). */
export function useDayLayerSources(): { sources: DayLayerSources; loaded: boolean } {
  const { isEnabled } = useFeatures();
  const { settings, loaded } = useUserSettings();
  const { items: terms, loading: termsLoading } = useUserCollection<Term>("terms", useMemo(() => [orderBy("startDate", "desc")], []));
  const { items: courses, loading: coursesLoading } = useUserCollection<Course>("courses", useMemo(() => [orderBy("createdAt", "desc")], []));
  const { items: templates, loading: templatesLoading } = useUserCollection<RecurringTaskTemplate>("recurringTaskTemplates", useMemo(() => [orderBy("createdAt", "desc")], []));
  return { sources: { terms, courses, templates, settings, coursesEnabled: isEnabled("courses") }, loaded: loaded && !termsLoading && !coursesLoading && !templatesLoading };
}
