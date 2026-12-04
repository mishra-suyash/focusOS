export function SectionHeader({
  title,
  eyebrow,
  children
}: {
  title: string;
  eyebrow?: string;
  children?: React.ReactNode;
}) {
  return (
    // plan/22 X3 — items-start: stacked under the title on a phone, a lone action button kept its own
    // width instead of stretching into a full-width bar.
    <div className="mb-5 flex flex-col items-start gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        {eyebrow ? <p className="label mb-1">{eyebrow}</p> : null}
        <h1 className="text-2xl font-semibold tracking-tight text-ink-950 dark:text-ink-50">{title}</h1>
      </div>
      {children}
    </div>
  );
}
