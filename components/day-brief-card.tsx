"use client";

import { Fragment, type ReactNode } from "react";
import type { Day } from "@/types";

/**
 * plan/21 F7 — the day's written brief (`Day.dayBrief`, set from chat with `set_day_brief`), shown on
 * Today. Rendered from a small Markdown subset into React elements, never as HTML: headings, bullet
 * and numbered lists, paragraphs, **bold**, *italic*, `code`, [links](https://…) and bare URLs. Only
 * http(s) and mailto links become links; anything else stays text.
 */
export function DayBriefCard({ brief }: { brief?: Day["dayBrief"] }) {
  if (!brief?.markdown.trim()) return null;
  return (
    <section className="card p-4 text-sm" aria-label="Today's brief">
      <p className="label mb-2">
        Brief{brief.source === "butler" ? <span className="ml-2 rounded bg-violet-100 px-1.5 py-0.5 text-[11px] font-medium normal-case text-violet-700 dark:bg-violet-950 dark:text-violet-300">Butler</span> : null}
      </p>
      <div className="space-y-2 text-ink-700 dark:text-ink-200">{renderMarkdown(brief.markdown)}</div>
    </section>
  );
}

type Block = { kind: "h"; level: number; text: string } | { kind: "list"; ordered: boolean; items: string[] } | { kind: "p"; text: string };

function blocksOf(markdown: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: "p", text: paragraph.join(" ") });
    paragraph = [];
  };
  for (const raw of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flush();
    } else if (heading) {
      flush();
      blocks.push({ kind: "h", level: heading[1].length, text: heading[2] });
    } else if (bullet || numbered) {
      flush();
      const ordered = !bullet;
      const text = (bullet ?? numbered)![1];
      const last = blocks[blocks.length - 1];
      if (last && last.kind === "list" && last.ordered === ordered) last.items.push(text);
      else blocks.push({ kind: "list", ordered, items: [text] });
    } else {
      paragraph.push(line.trim());
    }
  }
  flush();
  return blocks;
}

function safeHref(url: string): string | null {
  return /^(https?:\/\/|mailto:)/i.test(url) ? url : null;
}

/** Inline marks: links first (so their text isn't re-scanned), then code, bold, italic and bare URLs. */
function inline(text: string, key = "i"): ReactNode[] {
  const pattern = /\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_|(https?:\/\/[^\s)]+)/g;
  const out: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let n = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const id = `${key}-${n++}`;
    const [, linkText, linkUrl, code, bold, italic, italic2, bare] = match;
    if (linkText !== undefined) {
      const href = safeHref(linkUrl);
      out.push(
        href ? (
          <a key={id} href={href} target="_blank" rel="noopener noreferrer" className="text-moss-700 underline dark:text-moss-400">
            {inline(linkText, id)}
          </a>
        ) : (
          <Fragment key={id}>{match[0]}</Fragment>
        )
      );
    } else if (code !== undefined) {
      out.push(
        <code key={id} className="rounded bg-ink-100 px-1 text-[0.85em] dark:bg-ink-800">
          {code}
        </code>
      );
    } else if (bold !== undefined) {
      out.push(<strong key={id}>{inline(bold, id)}</strong>);
    } else if (italic !== undefined || italic2 !== undefined) {
      out.push(<em key={id}>{inline((italic ?? italic2)!, id)}</em>);
    } else if (bare !== undefined) {
      out.push(
        <a key={id} href={bare} target="_blank" rel="noopener noreferrer" className="break-all text-moss-700 underline dark:text-moss-400">
          {bare}
        </a>
      );
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function renderMarkdown(markdown: string): ReactNode[] {
  return blocksOf(markdown).map((block, index) => {
    const key = `b${index}`;
    if (block.kind === "h") {
      const size = block.level <= 1 ? "text-base" : "text-sm";
      return (
        <p key={key} className={`${size} font-semibold text-ink-900 dark:text-ink-50`}>
          {inline(block.text, key)}
        </p>
      );
    }
    if (block.kind === "list") {
      const List = block.ordered ? "ol" : "ul";
      return (
        <List key={key} className={`${block.ordered ? "list-decimal" : "list-disc"} space-y-0.5 pl-5`}>
          {block.items.map((item, i) => (
            <li key={`${key}-${i}`}>{inline(item, `${key}-${i}`)}</li>
          ))}
        </List>
      );
    }
    return <p key={key}>{inline(block.text, key)}</p>;
  });
}
