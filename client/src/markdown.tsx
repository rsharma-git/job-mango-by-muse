import type { ReactNode } from "react";

// Small, safe markdown renderer: headings, bold/italic, inline code, links,
// bullet/numbered lists, blockquotes, horizontal rules, paragraphs.
// Everything renders as React nodes — no raw HTML ever.

function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let i = 0;
  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > last) nodes.push(text.slice(last, idx));
    const token = match[0];
    const key = `${keyPrefix}-${i}`;
    i += 1;
    if (token.startsWith("**")) {
      nodes.push(<strong key={key}>{inline(token.slice(2, -2), key)}</strong>);
    } else if (token.startsWith("*")) {
      nodes.push(<em key={key}>{inline(token.slice(1, -1), key)}</em>);
    } else if (token.startsWith("`")) {
      nodes.push(
        <code key={key} className="rounded bg-[var(--surface-alt)] px-1 py-0.5 text-[0.85em]">
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      const href = m?.[2] ?? "";
      if (m && /^https?:\/\//.test(href)) {
        nodes.push(
          <a key={key} href={href} target="_blank" rel="noreferrer"
            className="font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2">
            {m[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }
    last = idx + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function Markdown({ text, className = "" }: { text: string; className?: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];

  const flushPara = () => {
    if (para.length) {
      const joined = para.join(" ");
      blocks.push(
        <p key={`p-${blocks.length}`} className="my-2 leading-relaxed first:mt-0 last:mb-0">
          {inline(joined, `p-${blocks.length}`)}
        </p>,
      );
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      const items = list.items;
      const Tag = list.ordered ? "ol" : "ul";
      blocks.push(
        <Tag key={`l-${blocks.length}`}
          className={`my-2 space-y-1 pl-5 leading-relaxed ${list.ordered ? "list-decimal" : "list-disc"}`}>
          {items.map((item, i) => (
            <li key={i}>{inline(item, `li-${blocks.length}-${i}`)}</li>
          ))}
        </Tag>,
      );
      list = null;
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      flushPara();
      flushList();
      blocks.push(<hr key={`hr-${blocks.length}`} className="my-4 border-[var(--border)]" />);
    } else if (heading) {
      flushPara();
      flushList();
      const level = (heading[1] ?? "#").length;
      const cls = level === 1
        ? "mt-4 mb-2 text-xl font-semibold first:mt-0"
        : level === 2
          ? "mt-4 mb-1.5 text-base font-semibold first:mt-0"
          : "mt-3 mb-1 text-sm font-semibold first:mt-0";
      blocks.push(
        <div key={`h-${blocks.length}`} className={cls} role="heading" aria-level={level}>
          {inline(heading[2] ?? "", `h-${blocks.length}`)}
        </div>,
      );
    } else if (bullet || numbered) {
      flushPara();
      const ordered = Boolean(numbered);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push((bullet?.[1] ?? numbered?.[1] ?? "").trim());
    } else if (line.trim().startsWith(">")) {
      flushPara();
      flushList();
      blocks.push(
        <blockquote key={`q-${blocks.length}`}
          className="my-2 border-l-2 border-[var(--border)] pl-3 text-[var(--dim)]">
          {inline(line.trim().replace(/^>\s?/, ""), `q-${blocks.length}`)}
        </blockquote>,
      );
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return <div className={className}>{blocks}</div>;
}
