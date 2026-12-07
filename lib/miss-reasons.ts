/** plan/23 §10 (A1) — the reasons the wrap-up offers for a planned block that didn't happen. */
export const MISS_REASONS = [
  { id: "sick", label: "Unwell" },
  { id: "tired", label: "Too tired" },
  { id: "overran", label: "Something overran" },
  { id: "unplanned", label: "Something unplanned came up" },
  { id: "other", label: "Other" }
] as const;
export type MissReasonId = (typeof MISS_REASONS)[number]["id"];
