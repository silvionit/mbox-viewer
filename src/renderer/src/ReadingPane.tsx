import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ExportFormat, ExportTarget, MessageDetail, MessageRow, TagRow } from "../../shared/types";
import { api } from "./api";
import { Icon, Menu } from "./ui";
import { bytes, fullDate, highlight, loadPref, markDocument, savePref, shortDate, termsRegex } from "./util";

interface PaneProps {
  row: MessageRow | null;
  threaded: boolean;
  terms: string[];
  tags: TagRow[];
  findOpen: boolean;
  onFindClose: () => void;
  onExport: (target: ExportTarget, format: ExportFormat) => void;
  onChanged: () => void;
  notify: (text: string) => void;
  fail: (e: unknown) => void;
}

export function ReadingPane(p: PaneProps) {
  const [rows, setRows] = useState<MessageRow[]>([]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [find, setFind] = useState("");
  const [hit, setHit] = useState(0);
  const [markCount, setMarkCount] = useState(0);
  const marks = useRef(new Map<number, HTMLElement[]>());
  const scroller = useRef<HTMLDivElement>(null);
  const findInput = useRef<HTMLInputElement>(null);

  const rowId = p.row?.id ?? null;
  const asThread = !!p.row && p.threaded && p.row.threadCount > 1;

  useEffect(() => {
    marks.current.clear();
    setMarkCount(0);
    setHit(0);
    if (!p.row) {
      setRows([]);
      return;
    }
    const row = p.row;
    if (!asThread) {
      setRows([row]);
      setOpen(new Set([row.id]));
      scroller.current?.scrollTo(0, 0);
      return;
    }
    let live = true;
    api.getThread(row.threadId).then((list) => {
      if (!live) return;
      const all = list.length ? list : [row];
      setRows(all);
      setOpen(new Set([all[all.length - 1].id]));
      scroller.current?.scrollTo(0, 0);
    }, p.fail);
    return () => {
      live = false;
    };
  }, [rowId, asThread]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (p.findOpen) {
      findInput.current?.focus();
      findInput.current?.select();
    } else setFind("");
  }, [p.findOpen]);

  const findRe = useMemo(() => (p.findOpen && find.trim() ? termsRegex([find.trim()]) : null), [p.findOpen, find]);
  const termsKey = p.terms.join("\u0000");
  const termsRe = useMemo(() => termsRegex(p.terms), [termsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const re = p.findOpen ? findRe : termsRe;

  const onMarks = useCallback((id: number, list: HTMLElement[]) => {
    marks.current.set(id, list);
    let n = 0;
    for (const l of marks.current.values()) n += l.length;
    setMarkCount(n);
  }, []);

  const step = (delta: number) => {
    const all = rows.flatMap((r) => marks.current.get(r.id) ?? []);
    if (!all.length) return;
    const next = (hit + delta + all.length) % all.length;
    all.forEach((m) => m.classList.remove("cur"));
    all[next].classList.add("cur");
    all[next].scrollIntoView({ block: "center" });
    setHit(next);
  };
  useEffect(() => setHit(-1), [find]);

  if (!p.row) {
    return (
      <div className="reading">
        <div className="empty">
          <Icon name="mail" />
        </div>
      </div>
    );
  }

  return (
    <div className="reading">
      {p.findOpen && (
        <div className="findbar">
          <input
            ref={findInput}
            className="input"
            placeholder="Find in message"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
              else if (e.key === "Escape") {
                e.stopPropagation();
                p.onFindClose();
              }
            }}
          />
          <span className="count">{find.trim() ? (markCount ? `${Math.max(1, hit + 1)} of ${markCount}` : "No matches") : ""}</span>
          <button className="icon-btn" onClick={() => step(-1)} title="Previous">
            <Icon name="up" />
          </button>
          <button className="icon-btn" onClick={() => step(1)} title="Next">
            <Icon name="down" />
          </button>
          <button className="icon-btn" onClick={p.onFindClose} title="Close">
            <Icon name="x" />
          </button>
        </div>
      )}
      <div className="reading-scroll" ref={scroller}>
        {rows.length > 1 && <div className="thread-title">{rows[0].subject || "(no subject)"}</div>}
        {rows.map((r) => (
          <MessageView
            {...p}
            key={r.id}
            row={r}
            solo={rows.length === 1}
            expanded={open.has(r.id)}
            onToggle={() =>
              setOpen((s) => {
                const next = new Set(s);
                if (next.has(r.id)) next.delete(r.id);
                else next.add(r.id);
                return next;
              })
            }
            re={re}
            onMarks={onMarks}
          />
        ))}
      </div>
    </div>
  );
}

interface ViewProps extends PaneProps {
  row: MessageRow;
  solo: boolean;
  expanded: boolean;
  onToggle: () => void;
  re: RegExp | null;
  onMarks: (id: number, marks: HTMLElement[]) => void;
}

function MessageView(p: ViewProps) {
  const { row } = p;
  const [d, setD] = useState<MessageDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"html" | "text" | "raw">("html");
  const [raw, setRaw] = useState<{ text: string; truncated: boolean } | null>(null);
  const [images, setImages] = useState(false);
  const [dark, setDark] = useState<boolean>(() => loadPref("mailDark", false));
  const [starred, setStarred] = useState(row.starred);
  const [tagIds, setTagIds] = useState<number[]>([]);
  const [wide, setWide] = useState(false);
  const pre = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (!p.expanded || d || error) return;
    let live = true;
    api.getMessage(row.id).then(
      (m) => {
        if (!live) return;
        setD(m);
        setTagIds(m.tags);
        setStarred(m.row.starred);
        setMode(m.html ? "html" : "text");
      },
      (e) => live && setError(String(e.message ?? e)),
    );
    return () => {
      live = false;
    };
  }, [p.expanded, row.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (mode === "raw" && !raw) api.getRaw(row.id).then(setRaw, p.fail);
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Text and raw views are ordinary DOM, so their marks are already rendered; just report them.
  useLayoutEffect(() => {
    if (!p.expanded) p.onMarks(row.id, []);
    else if (mode !== "html" || !d?.html) p.onMarks(row.id, Array.from(pre.current?.querySelectorAll("mark") ?? []));
  }, [p.expanded, mode, d, raw, p.re]); // eslint-disable-line react-hooks/exhaustive-deps

  const who = row.fromName || row.fromAddr || "(unknown sender)";

  if (!p.expanded) {
    return (
      <div className="msg">
        <div className="msg-head collapsed" onClick={p.onToggle}>
          <span className="who">{who}</span>
          <span className="snip">{row.snippet}</span>
          <span className="when">{shortDate(row.date)}</span>
        </div>
      </div>
    );
  }

  const files = d?.attachments.filter((a) => !a.inline) ?? [];
  const toggleTag = (t: TagRow) => {
    const on = !tagIds.includes(t.id);
    setTagIds((ids) => (on ? [...ids, t.id] : ids.filter((i) => i !== t.id)));
    api.setTag([row.id], t.id, on).then(p.onChanged, p.fail);
  };

  return (
    <div className="msg">
      <div className="msg-head">
        {p.solo && <div className="thread-title" style={{ padding: "4px 0 8px" }}>{highlight(d?.subject ?? row.subject ?? "", p.re) || "(no subject)"}</div>}
        <div className="msg-top">
          <div className="who" onClick={p.solo ? undefined : p.onToggle} style={p.solo ? undefined : { cursor: "pointer" }}>
            <b>{row.fromName || row.fromAddr || "(unknown sender)"}</b> {row.fromName && row.fromAddr && <span className="addr">&lt;{row.fromAddr}&gt;</span>}
          </div>
          <div className="when" title={d?.dateRaw}>
            {row.date !== null ? fullDate(row.date) : d?.dateRaw || "No date"}
          </div>
        </div>
        {d && (
          <div className={"msg-meta" + (wide ? " open" : "")} onClick={() => setWide(!wide)}>
            {d.to && (
              <div>
                <span className="k">To</span> {d.to}
              </div>
            )}
            {d.cc && (
              <div>
                <span className="k">Cc</span> {d.cc}
              </div>
            )}
            {wide && d.bcc && (
              <div>
                <span className="k">Bcc</span> {d.bcc}
              </div>
            )}
            {wide && d.replyTo && (
              <div>
                <span className="k">Reply-To</span> {d.replyTo}
              </div>
            )}
          </div>
        )}
        {d && (d.labels.length > 0 || tagIds.length > 0 || d.copies.length > 1) && (
          <div className="chips">
            {d.labels
              .filter((l) => !/^(opened|unread|archived)$/i.test(l))
              .map((l) => (
                <span className="chip" key={"l" + l} title={l}>
                  {l}
                </span>
              ))}
            {p.tags
              .filter((t) => tagIds.includes(t.id))
              .map((t) => (
                <span className="chip tag" key={"t" + t.id}>
                  {t.name}
                  <button onClick={() => toggleTag(t)} title="Remove tag">
                    ×
                  </button>
                </span>
              ))}
            {d.copies.length > 1 && (
              <span className="chip" title={d.copies.map((c) => c.sourceName).join("\n")}>
                In {d.copies.length} files
              </span>
            )}
          </div>
        )}
        {d && (
          <div className="msg-tools">
            <button
              className={"icon-btn star" + (starred ? " on" : "")}
              title={starred ? "Remove star" : "Star"}
              onClick={() => {
                setStarred(!starred);
                api.setStarred([row.id], !starred).then(p.onChanged, p.fail);
              }}
            >
              <Icon name="star" fill={starred} />
            </button>
            <Menu
              button={(_o, t) => (
                <button className="icon-btn" onClick={t} title="Tags">
                  <Icon name="tag" />
                </button>
              )}
            >
              {() => (
                <div>
                  {p.tags.length === 0 && <button disabled>No tags yet</button>}
                  {p.tags.map((t) => (
                    <label key={t.id}>
                      <input type="checkbox" checked={tagIds.includes(t.id)} onChange={() => toggleTag(t)} /> {t.name}
                    </label>
                  ))}
                </div>
              )}
            </Menu>
            <span className="sep" />
            {d.html && (
              <button className={"icon-btn" + (mode === "text" ? " on" : "")} title="Plain text" onClick={() => setMode(mode === "text" ? "html" : "text")}>
                <Icon name="text" />
              </button>
            )}
            <button className={"icon-btn" + (mode === "raw" ? " on" : "")} title="Show original" onClick={() => setMode(mode === "raw" ? (d.html ? "html" : "text") : "raw")}>
              <Icon name="code" />
            </button>
            {d.html && (
              <button
                className={"icon-btn" + (dark ? " on" : "")}
                title="Dark message"
                onClick={() => {
                  savePref("mailDark", !dark);
                  setDark(!dark);
                }}
              >
                <Icon name="contrast" />
              </button>
            )}
            <span className="sep" />
            <Menu
              button={(_o, t) => (
                <button className="icon-btn" onClick={t} title="Export">
                  <Icon name="export" />
                </button>
              )}
            >
              {(close) => (
                <div onClick={close}>
                  <button onClick={() => p.onExport({ ids: [row.id] }, "eml")}>Export as .eml</button>
                  <button onClick={() => p.onExport({ ids: [row.id] }, "pdf")}>Export as PDF</button>
                </div>
              )}
            </Menu>
          </div>
        )}
      </div>

      {error && (
        <div className="empty">
          <div className="err">{error}</div>
        </div>
      )}

      {d && mode === "html" && d.html && d.hasRemoteContent && !images && (
        <div className="notice">
          <Icon name="image" />
          <span className="grow">Remote images blocked</span>
          <button className="btn" onClick={() => setImages(true)}>
            Load images
          </button>
        </div>
      )}

      {d && mode === "html" && d.html && <MailFrame html={d.html} allowRemote={images} dark={dark} re={p.re} onMarks={(m) => p.onMarks(row.id, m)} />}
      {d && mode === "text" && (
        <pre className="mail-text" ref={pre}>
          {highlight(d.text, p.re)}
        </pre>
      )}
      {d && mode === "raw" && (
        <pre className="mail-text mail-raw" ref={pre}>
          {raw ? highlight(raw.text, p.re) : ""}
          {raw?.truncated ? "\n\n[… truncated]" : ""}
        </pre>
      )}

      {files.length > 0 && (
        <div className="atts">
          {files.map((a) => (
            <button
              key={a.path}
              className="att"
              title={`${a.filename}\n${a.mime}`}
              onClick={() => api.saveAttachment(row.id, a.path, a.filename).then((dest) => dest && p.notify(`Saved ${dest}`), p.fail)}
            >
              <Icon name="download" />
              <span>{a.filename}</span>
              <small>{bytes(a.size)}</small>
            </button>
          ))}
          {files.length > 1 && (
            <button className="btn" onClick={() => api.saveAllAttachments(row.id).then((r) => r && p.notify(`Saved ${r.count} files to ${r.dir}`), p.fail)}>
              Save all
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** The message body in a frame that cannot run script, submit a form or fetch anything until
 *  images are explicitly allowed. `allow-same-origin` without `allow-scripts` lets this code read
 *  the frame's height and intercept its links while the mail itself stays inert. */
function MailFrame({ html, allowRemote, dark, re, onMarks }: { html: string; allowRemote: boolean; dark: boolean; re: RegExp | null; onMarks: (m: HTMLElement[]) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const [loaded, setLoaded] = useState(0);

  const srcDoc = useMemo(() => {
    const csp = `default-src 'none'; img-src data:${allowRemote ? " https: http:" : ""}; media-src 'none'; style-src 'unsafe-inline'; font-src data:`;
    const invert = dark ? "html{filter:invert(1) hue-rotate(180deg);background:#fff}img,video,picture{filter:invert(1) hue-rotate(180deg)}" : "";
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
<style>html{background:#fff}body{margin:0;padding:12px 20px 20px;font:14px/1.5 "Segoe UI",-apple-system,system-ui,sans-serif;color:#1c1f24;overflow-wrap:anywhere;overflow-y:hidden}
img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}a{color:#0b57d0}
mark[data-mv]{background:#ffe066;color:#1c1f24}mark[data-mv].cur{background:#ff9632}${invert}</style></head><body>${html}</body></html>`;
  }, [html, allowRemote, dark]);

  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!loaded || !doc?.body) return;
    const measure = () => {
      const h = Math.max(doc.body.scrollHeight, doc.body.offsetHeight);
      setHeight((old) => (Math.abs(old - h) > 1 ? h : old));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(doc.body);
    const click = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      e.preventDefault();
      if (a) {
        const href = a.getAttribute("href") ?? "";
        if (/^(https?:|mailto:)/i.test(href)) void api.openExternal(href);
      }
    };
    const key = (e: KeyboardEvent) => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true }));
    };
    const submit = (e: Event) => e.preventDefault();
    doc.addEventListener("click", click);
    doc.addEventListener("auxclick", click);
    doc.addEventListener("keydown", key);
    doc.addEventListener("submit", submit, true);
    return () => {
      ro.disconnect();
      doc.removeEventListener("click", click);
      doc.removeEventListener("auxclick", click);
      doc.removeEventListener("keydown", key);
      doc.removeEventListener("submit", submit, true);
    };
  }, [loaded]);

  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!loaded || !doc?.body) return;
    onMarks(markDocument(doc, re));
  }, [loaded, re]); // eslint-disable-line react-hooks/exhaustive-deps

  return <iframe ref={frame} className="mail-frame" sandbox="allow-same-origin" srcDoc={srcDoc} style={{ height }} onLoad={() => setLoaded((n) => n + 1)} title="Message" />;
}
