import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";

/** Minimal, safe markdown renderer (no HTML injection): headings, bold, italics, code, links, lists. */
function inline(text: string, key = 0): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0; let m: RegExpExecArray | null; let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("**")) out.push(<strong key={`${key}-${i++}`}>{inline(t.slice(2, -2), i)}</strong>);
    else if (t.startsWith("`")) out.push(<code key={`${key}-${i++}`}>{t.slice(1, -1)}</code>);
    else if (t.startsWith("[")) {
      const lm = /\[([^\]]+)\]\(([^)]+)\)/.exec(t)!;
      const href = lm[2];
      out.push(href.startsWith("/") ? <Link key={`${key}-${i++}`} to={href}>{lm[1]}</Link> : /^https?:\/\//.test(href) ? <a key={`${key}-${i++}`} href={href} target="_blank" rel="noreferrer noopener">{lm[1]}</a> : <span key={`${key}-${i++}`}>{lm[1]}</span>);
    } else out.push(<em key={`${key}-${i++}`}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flushPara = () => { if (para.length) { blocks.push(<p key={blocks.length}>{inline(para.join(" "), blocks.length)}</p>); para = []; } };
  const flushList = () => { if (list) { const items = list.items.map((it, i) => <li key={i}>{inline(it, i)}</li>); blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>); list = null; } };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    const li = /^\s*[-*•]\s+(.*)$/.exec(line);
    const oli = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) { flushPara(); flushList(); continue; }
    if (h) { flushPara(); flushList(); blocks.push(<h4 key={blocks.length}>{inline(h[1], blocks.length)}</h4>); continue; }
    if (li || oli) { flushPara(); const ordered = !!oli; if (!list || list.ordered !== ordered) { flushList(); list = { ordered, items: [] }; } list.items.push((li ?? oli)![1]); continue; }
    flushList(); para.push(line);
  }
  flushPara(); flushList();
  return <div className="md">{blocks.map((b, i) => <Fragment key={i}>{b}</Fragment>)}</div>;
}
