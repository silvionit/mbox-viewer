import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { ExportFormat, ExportTarget, ListQuery, MessageRow, Scope, SortKey, TagRow } from "../../shared/types";
import { api } from "./api";
import { Icon, Menu, VirtualHandle, VirtualList, usePaged } from "./ui";
import { highlight, matchSnippet, modKey, num, shortDate, termsRegex } from "./util";

export interface ListHandle {
  move(delta: number): void;
  focus(): void;
  focusSearch(): void;
  toggleStar(): void;
  selectedIds(): number[];
  reload(): void;
}

interface Props {
  width: number;
  scope: Scope;
  scopeLabel: string;
  everywhere: boolean;
  canWiden: boolean;
  search: string;
  sort: SortKey;
  dir: "asc" | "desc";
  threaded: boolean;
  tags: TagRow[];
  onSearch: (q: string) => void;
  onEverywhere: (v: boolean) => void;
  onSort: (s: SortKey, d: "asc" | "desc") => void;
  onThreaded: (v: boolean) => void;
  onOpen: (row: MessageRow | null, terms: string[]) => void;
  onExport: (target: ExportTarget, format: ExportFormat) => void;
  onChanged: () => void;
  fail: (e: unknown) => void;
}

const ROW = 64;

export const MessageList = forwardRef<ListHandle, Props>(function MessageList(p, ref) {
  const [text, setText] = useState(p.search);
  const [terms, setTerms] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(-1);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const anchor = useRef(-1);
  const vhandle = useRef<VirtualHandle | null>(null);
  const listEl = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [saveName, setSaveName] = useState("");

  useEffect(() => setText(p.search), [p.search]);

  // Search as you type, a beat behind the keyboard.
  useEffect(() => {
    if (text === p.search) return;
    const t = setTimeout(() => p.onSearch(text), 350);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  const searching = p.search.trim() !== "";
  const threaded = p.threaded && !searching;
  const query = useMemo<Omit<ListQuery, "offset" | "limit">>(
    () => ({ scope: p.scope, search: p.search, sort: p.sort, dir: p.dir, threaded }),
    [p.scope, p.search, p.sort, p.dir, threaded],
  );
  const key = JSON.stringify(query);

  const fetchPage = useCallback(
    async (offset: number, limit: number) => {
      const r = await api.list({ ...query, offset, limit });
      if (offset === 0) {
        setTerms(r.terms);
        setError(r.error);
      }
      return r;
    },
    [key], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const { total, ready, get, onRange, reload, patch } = usePaged<MessageRow>(fetchPage, key);

  useEffect(() => {
    setCursor(-1);
    setSelected(new Set());
    anchor.current = -1;
    p.onOpen(null, []);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = cursor >= 0 ? get(cursor) : undefined;
  const termsKey = terms.join("\u0000");
  useEffect(() => {
    if (!current) return;
    const t = setTimeout(() => p.onOpen(current, terms), 70);
    return () => clearTimeout(t);
  }, [current?.id, termsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const select = (i: number, e?: { ctrlKey: boolean; metaKey?: boolean; shiftKey: boolean }) => {
    const row = get(i);
    if (!row) {
      // Not paged in yet: move there anyway; it opens once its page arrives.
      setCursor(i);
      vhandle.current?.scrollToIndex(i);
      return;
    }
    if (e?.shiftKey && anchor.current >= 0) {
      const next = new Set<number>();
      const [a, b] = anchor.current < i ? [anchor.current, i] : [i, anchor.current];
      for (let n = a; n <= b; n++) {
        const r = get(n);
        if (r) next.add(r.id);
      }
      setSelected(next);
    } else if (e && modKey(e)) {
      const next = new Set(selected);
      if (next.has(row.id)) next.delete(row.id);
      else next.add(row.id);
      setSelected(next);
      anchor.current = i;
    } else {
      setSelected(new Set([row.id]));
      anchor.current = i;
    }
    setCursor(i);
    vhandle.current?.scrollToIndex(i);
  };

  const star = (rows: MessageRow[], on: boolean) => {
    const ids = rows.map((r) => r.id);
    patch((r) => (ids.includes(r.id) ? { ...r, starred: on } : r));
    api.setStarred(ids, on).catch(p.fail);
  };

  useImperativeHandle(
    ref,
    () => ({
      move(delta) {
        if (!total) return;
        const next = Math.max(0, Math.min(total - 1, cursor < 0 ? 0 : cursor + delta));
        select(next);
      },
      focus: () => listEl.current?.querySelector<HTMLElement>(".vlist")?.focus(),
      focusSearch: () => {
        input.current?.focus();
        input.current?.select();
      },
      toggleStar() {
        if (current) star([current], !current.starred);
      },
      selectedIds: () => [...selected],
      reload: () => reload(true),
    }),
    [total, cursor, current, selected, reload], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const re = useMemo(() => termsRegex(terms), [termsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const renderRow = (i: number) => {
    const r = get(i);
    if (!r) return <div key={i} className="row skeleton" />;
    const who = r.fromName || r.fromAddr || "(unknown sender)";
    return (
      <div
        key={i}
        className={"row" + (r.unread ? " unread" : "") + (i === cursor ? " cur" : selected.has(r.id) ? " sel" : "")}
        onMouseDown={(e) => {
          if (e.button === 0) select(i, e);
        }}
      >
        <button
          className={"icon-btn star" + (r.starred ? " on" : "")}
          title={r.starred ? "Remove star" : "Star"}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => star([r], !r.starred)}
        >
          <Icon name="star" fill={r.starred} />
        </button>
        <span className="from" title={r.fromAddr}>
          {who}
          {r.threadCount > 1 && <span className="n">{r.threadCount}</span>}
        </span>
        <span className="date">
          {r.hasAttach && <Icon name="clip" />}
          {shortDate(r.date)}
        </span>
        <span className="subj">{highlight(r.subject || "(no subject)", re)}</span>
        <span className="snip">{r.match ? matchSnippet(r.match) : r.snippet}</span>
      </div>
    );
  };

  const selCount = selected.size;
  const exportTarget = (): ExportTarget => (selCount > 1 ? { ids: [...selected] } : { query: { ...query, threaded: false, offset: 0, limit: 0 } });
  const exportLabel = selCount > 1 ? `${num(selCount)} selected` : searching ? "all results" : "this folder";

  return (
    <div className="listpane" style={{ width: p.width }} ref={listEl}>
      <div className="toolbar">
        <div className="search">
          <Icon name="search" />
          <input
            ref={input}
            className="input"
            placeholder="Search mail"
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                p.onSearch(text);
                listEl.current?.querySelector<HTMLElement>(".vlist")?.focus();
              } else if (e.key === "Escape") {
                e.stopPropagation();
                if (text) {
                  setText("");
                  p.onSearch("");
                } else e.currentTarget.blur();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                listEl.current?.querySelector<HTMLElement>(".vlist")?.focus();
                if (cursor < 0 && total) select(0);
              }
            }}
          />
          {text && (
            <button
              className="icon-btn clear"
              title="Clear search"
              onClick={() => {
                setText("");
                p.onSearch("");
              }}
            >
              <Icon name="x" />
            </button>
          )}
        </div>
        {searching && (
          <Menu
            align="right"
            button={(_o, t) => (
              <button className="icon-btn" onClick={t} title="Save this search">
                <Icon name="bookmark" />
              </button>
            )}
          >
            {(close) => (
              <form
                className="menu-input"
                onSubmit={(e) => {
                  e.preventDefault();
                  api.saveSearch(saveName || p.search, p.search).then(() => {
                    setSaveName("");
                    close();
                    p.onChanged();
                  }, p.fail);
                }}
              >
                <input className="input" autoFocus placeholder={p.search} value={saveName} onChange={(e) => setSaveName(e.target.value)} />
                <button className="btn primary" type="submit">
                  Save
                </button>
              </form>
            )}
          </Menu>
        )}
      </div>

      <div className="subbar">
        <span className="count">{ready ? `${num(total)} ${threaded ? "conversation" : searching ? "result" : "message"}${total === 1 ? "" : "s"}` : ""}</span>
        {searching && p.canWiden && (
          <select value={p.everywhere ? "all" : "here"} onChange={(e) => p.onEverywhere(e.target.value === "all")} title="Where to search">
            <option value="here">in {p.scopeLabel}</option>
            <option value="all">everywhere</option>
          </select>
        )}
        <span className="grow" />
        <select value={p.sort} onChange={(e) => p.onSort(e.target.value as SortKey, e.target.value === "date" || e.target.value === "size" ? "desc" : "asc")} title="Sort by">
          <option value="date">Date</option>
          <option value="from">Sender</option>
          <option value="subject">Subject</option>
          <option value="size">Size</option>
        </select>
        <button className="icon-btn" onClick={() => p.onSort(p.sort, p.dir === "asc" ? "desc" : "asc")} title={p.dir === "asc" ? "Ascending" : "Descending"}>
          <Icon name={p.dir === "asc" ? "arrowUp" : "arrowDown"} />
        </button>
        <button className={"icon-btn" + (threaded ? " on" : "")} disabled={searching} onClick={() => p.onThreaded(!p.threaded)} title="Group into conversations">
          <Icon name="threads" />
        </button>
        <Menu
          align="right"
          button={(_o, t) => (
            <button className="icon-btn" onClick={t} title="Actions" disabled={!total}>
              <Icon name="more" />
            </button>
          )}
        >
          {(close) => (
            <div>
              {selCount > 0 && (
                <>
                  <button
                    onClick={() => {
                      close();
                      api.setStarred([...selected], true).then(() => reload(true), p.fail);
                    }}
                  >
                    <Icon name="star" /> Star {selCount > 1 ? num(selCount) : ""}
                  </button>
                  {p.tags.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => {
                        close();
                        api.setTag([...selected], t.id, true).then(p.onChanged, p.fail);
                      }}
                    >
                      <Icon name="tag" /> Tag “{t.name}”
                    </button>
                  ))}
                  <hr />
                </>
              )}
              {(["eml", "mbox", "pdf"] as ExportFormat[]).map((f) => (
                <button
                  key={f}
                  onClick={() => {
                    close();
                    p.onExport(exportTarget(), f);
                  }}
                >
                  <Icon name="export" /> Export {exportLabel} as {f === "eml" ? ".eml files" : f === "mbox" ? "one mbox" : "PDFs"}
                </button>
              ))}
            </div>
          )}
        </Menu>
      </div>

      {error ? (
        <div className="empty">
          <Icon name="alert" />
          <div className="err">{error}</div>
        </div>
      ) : ready && total === 0 ? (
        <div className="empty">
          <Icon name={searching ? "search" : "mail"} />
          <div>{searching ? "No matches" : "No messages"}</div>
        </div>
      ) : (
        <VirtualList
          total={total}
          rowHeight={ROW}
          render={renderRow}
          onRange={onRange}
          handle={vhandle}
          resetKey={key}
          onKeyDown={(e) => {
            const page = Math.max(1, Math.floor((e.currentTarget as HTMLElement).clientHeight / ROW) - 1);
            const go = (i: number) => {
              e.preventDefault();
              select(Math.max(0, Math.min(total - 1, i)), e.shiftKey ? { ctrlKey: false, shiftKey: true } : undefined);
            };
            if (e.key === "ArrowDown") go(cursor + 1);
            else if (e.key === "ArrowUp") go(Math.max(0, cursor - 1));
            else if (e.key === "PageDown") go(cursor + page);
            else if (e.key === "PageUp") go(cursor - page);
            else if (e.key === "Home") go(0);
            else if (e.key === "End") go(total - 1);
            else if (e.key === "a" && modKey(e)) {
              e.preventDefault();
              const next = new Set<number>();
              for (let i = 0; i < Math.min(total, 5000); i++) {
                const r = get(i);
                if (r) next.add(r.id);
              }
              setSelected(next);
            }
          }}
        />
      )}
    </div>
  );
});
