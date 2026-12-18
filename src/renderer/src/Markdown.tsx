// A small Markdown renderer for AI answers. It builds React elements; nothing is ever set as HTML.
import { Fragment, ReactNode } from "react";

export interface LinkHandlers {
  onMessage: (id: number) => void;
  onExternal: (url: string) => void;
}

function inline(text: string, h: LinkHandlers, key = 0): ReactNode[] {
  const out: ReactNode[] = [];
  // code, link, bold, italic, bare URL
  const re = /(`[^`]+`)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|__([^_]+)__|(?<![\w*])\*([^*\s][^*]*?)\*(?!\w)|(?<![\w_])_([^_\s][^_]*?)_(?!\w)|(https?:\/\/[^\s)<>]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}-${n++}`;
    if (m[1]) out.push(<code key={k}>{m[1].slice(1, -1)}</code>);
    else if (m[2] !== undefined) {
      const href = m[3];
      const msg = /^msg:(\d+)$/.exec(href);
      if (msg) {
        out.push(
          <a key={k} className="msg-link" href="#" onClick={(e) => (e.preventDefault(), h.onMessage(Number(msg[1])))} title={`Open message ${msg[1]}`}>
            {inline(m[2], h, n * 100)}
          </a>,
        );
      } else if (/^(https?:|mailto:)/i.test(href)) {
        out.push(
          <a key={k} href="#" onClick={(e) => (e.preventDefault(), h.onExternal(href))} title={href}>
            {inline(m[2], h, n * 100)}
          </a>,
        );
      } else out.push(m[2]);
    } else if (m[4] || m[5]) out.push(<strong key={k}>{inline(m[4] ?? m[5], h, n * 100)}</strong>);
    else if (m[6] || m[7]) out.push(<em key={k}>{inline(m[6] ?? m[7], h, n * 100)}</em>);
    else if (m[8]) {
      const url = m[8].replace(/[.,;:!?]+$/, "");
      out.push(
        <a key={k} href="#" onClick={(e) => (e.preventDefault(), h.onExternal(url))}>
          {url}
        </a>,
      );
      if (url.length < m[8].length) out.push(m[8].slice(url.length));
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

export function Markdown({ text, handlers }: { text: string; handlers: LinkHandlers }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let b = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i++;
      blocks.push(<pre key={b++}>{body.join("\n")}</pre>);
      continue;
    }
    const head = /^(#{1,4})\s+(.*)$/.exec(line);
    if (head) {
      const level = Math.min(4, head[1].length + 1);
      const Tag = `h${level}` as "h2";
      blocks.push(<Tag key={b++}>{inline(head[2], handlers)}</Tag>);
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const header = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      blocks.push(
        <div className="md-table" key={b++}>
          <table>
            <thead>
              <tr>
                {header.map((c, j) => (
                  <th key={j}>{inline(c, handlers)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, j) => (
                    <td key={j}>{inline(c, handlers)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        let item = lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, "");
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) item += " " + lines[i++].trim();
        items.push(item);
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={b++}>
          {items.map((it, j) => (
            <li key={j}>{inline(it, handlers)}</li>
          ))}
        </List>,
      );
      continue;
    }
    if (/^\s*>/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ""));
      blocks.push(<blockquote key={b++}>{inline(q.join(" "), handlers)}</blockquote>);
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      blocks.push(<hr key={b++} />);
      i++;
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*([-*+]|\d+[.)])\s+|\s*>|\s*\|.*\|\s*$)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    blocks.push(
      <p key={b++}>
        {para.map((p, j) => (
          <Fragment key={j}>
            {j > 0 && <br />}
            {inline(p, handlers, j * 1000)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return <div className="md">{blocks}</div>;
}
