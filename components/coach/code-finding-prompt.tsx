"use client";

import { useState } from "react";
import { addCodeNote, setSessionFinding } from "@/lib/firestore";

export interface PendingFinding {
  docId: string;
  uid: string;
  codebaseId: string;
  moduleId?: string;
  label: string;
}

/**
 * plan/23 §5 — when a code-reading block's timer ends: "What did you find?", one line, skippable. A finding
 * is kept as a note on the module (what lets it go `understood`) and on the session it came from.
 */
export function CodeFindingPrompt({ pending, onDone }: { pending: PendingFinding; onDone: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    const body = text.trim();
    if (!body) return onDone();
    setBusy(true);
    try {
      await Promise.all([addCodeNote(pending.uid, pending.codebaseId, { kind: "finding", body, moduleId: pending.moduleId, sessionId: pending.docId }), setSessionFinding(pending.uid, pending.docId, body)]);
    } finally {
      setBusy(false);
      onDone();
    }
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="code-finding-title">
      <form className="card w-full max-w-sm p-5" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <h2 id="code-finding-title" className="text-lg font-semibold">What did you find?</h2>
        <p className="mt-1 text-sm text-ink-500">One line from &ldquo;{pending.label}&rdquo;. Skip it if nothing yet.</p>
        <input className="input mt-3" autoFocus value={text} onChange={(event) => setText(event.target.value)} placeholder="Copies go through cudaMemcpyAsync in block_size chunks" />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onDone}>Skip</button>
          <button className="btn-primary" disabled={busy}>Save</button>
        </div>
      </form>
    </div>
  );
}
