"use client";

import { doc } from "firebase/firestore";
import { useEffect, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { subscribeDoc } from "@/lib/firestore";
import type { CodeModule, ScheduleSlot } from "@/types";

/** plan/23 §5 — in a code block, the timer shows the module's path and the question reading it should answer. */
export function CodeBlockHint({ slot }: { slot: Pick<ScheduleSlot, "objectiveRef"> | undefined | null }) {
  const { user } = useAuth();
  const ref = slot?.objectiveRef?.kind === "codebase" && slot.objectiveRef.moduleId ? slot.objectiveRef : null;
  const [module, setModule] = useState<CodeModule | null>(null);
  const codebaseId = ref?.id;
  const moduleId = ref?.moduleId;
  useEffect(() => {
    if (!user || !codebaseId || !moduleId) return;
    return subscribeDoc<CodeModule>(user.uid, `codebases/${codebaseId}/modules`, moduleId, setModule);
  }, [user, codebaseId, moduleId]);
  if (!ref || !module) return null;
  return (
    <p className="mt-1 text-xs text-ink-500" data-testid="code-block-hint">
      <code>{module.path}</code>
      {module.question ? <> — {module.question}</> : null}
    </p>
  );
}
