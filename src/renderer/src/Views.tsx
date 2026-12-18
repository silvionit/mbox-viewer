import { useCallback, useEffect, useState } from "react";
import type { AttachmentKind, AttachmentQuery, AttachmentRow, ContactQuery, ContactRow, ErrorRow, SenderQuery, SenderRow } from "../../shared/types";
import { api } from "./api";
import { Icon, VirtualList, usePaged } from "./ui";
import { bytes, num, shortDate } from "./util";

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function Head<K extends string>({ cols, items, sort, dir, onSort }: { cols: string; items: [K | null, string, boolean?][]; sort: K; dir: string; onSort: (k: K) => void }) {
  return (
    <div className={"thead " + cols}>
      {items.map(([k, label, numeric], i) => (
        <span key={i} className={numeric ? "num" : ""} onClick={() => k && onSort(k)}>
          {label}
          {k === sort ? (dir === "asc" ? " ▲" : " ▼") : ""}
        </span>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- attachments

export function AttachmentsView({ width, onOpen, notify, fail, refresh }: { width: number; onOpen: (messageId: number) => void; notify: (t: string) => void; fail: (e: unknown) => void; refresh: number }) {
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<AttachmentKind>("");
  const [minSize, setMinSize] = useState(0);
  const [sort, setSort] = useState<AttachmentQuery["sort"]>("date");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [cur, setCur] = useState(-1);
  const q = useDebounced(search);
  const key = JSON.stringify([q, kind, minSize, sort, dir]);
  const fetch = useCallback((offset: number, limit: number) => api.listAttachments({ search: q, kind, minSize, sort, dir, offset, limit }), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const { total, ready, get, onRange, reload } = usePaged<AttachmentRow>(fetch, key);
  useEffect(() => setCur(-1), [key]);
  useEffect(() => {
    if (refresh) reload(true);
  }, [refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSort = (k: AttachmentQuery["sort"]) => {
    if (k === sort) setDir(dir === "asc" ? "desc" : "asc");
    else {
      setSort(k);
      setDir(k === "name" || k === "type" ? "asc" : "desc");
    }
  };

  return (
    <div className="listpane" style={{ width }}>
      <div className="toolbar">
        <div className="search">
          <Icon name="search" />
          <input className="input" placeholder="Filter by file name" spellCheck={false} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value as AttachmentKind)} title="Type">
          <option value="">All types</option>
          <option value="image">Images</option>
          <option value="pdf">PDFs</option>
          <option value="document">Documents</option>
          <option value="sheet">Spreadsheets</option>
          <option value="archive">Archives</option>
          <option value="media">Audio and video</option>
          <option value="other">Other</option>
        </select>
        <select className="input" value={minSize} onChange={(e) => setMinSize(Number(e.target.value))} title="Size">
          <option value={0}>Any size</option>
          <option value={102400}>100 KB+</option>
          <option value={1048576}>1 MB+</option>
          <option value={5242880}>5 MB+</option>
          <option value={10485760}>10 MB+</option>
        </select>
      </div>
      <div className="subbar">
        <span className="count">{ready ? `${num(total)} attachment${total === 1 ? "" : "s"}` : ""}</span>
      </div>
      <Head
        cols="cols-att"
        sort={sort}
        dir={dir}
        onSort={onSort}
        items={[["name", "Name"], ["size", "Size", true], ["date", "Date"], [null, "From"], [null, ""]]}
      />
      {ready && total === 0 ? (
        <div className="empty">
          <Icon name="clip" />
          <div>No attachments</div>
        </div>
      ) : (
        <VirtualList
          total={total}
          rowHeight={34}
          onRange={onRange}
          resetKey={key}
          render={(i) => {
            const a = get(i);
            if (!a) return <div key={i} className="trow cols-att" />;
            return (
              <div
                key={i}
                className={"trow cols-att" + (i === cur ? " cur" : "")}
                onClick={() => {
                  setCur(i);
                  onOpen(a.messageId);
                }}
                title={`${a.filename}\n${a.subject}`}
              >
                <span>{a.filename}</span>
                <span className="num">{bytes(a.size)}</span>
                <span className="dim">{shortDate(a.date)}</span>
                <span className="dim">{a.fromName || a.fromAddr}</span>
                <button
                  className="icon-btn"
                  title="Save"
                  onClick={(e) => {
                    e.stopPropagation();
                    api.saveAttachment(a.messageId, a.partPath, a.filename).then((dest) => dest && notify(`Saved ${dest}`), fail);
                  }}
                >
                  <Icon name="download" />
                </button>
              </div>
            );
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- senders

export function SendersView({ onPick, refresh }: { onPick: (key: string) => void; refresh: number }) {
  const [mode, setMode] = useState<SenderQuery["mode"]>("person");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SenderQuery["sort"]>("count");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const q = useDebounced(search);
  const key = JSON.stringify([mode, q, sort, dir]);
  const fetch = useCallback((offset: number, limit: number) => api.listSenders({ mode, search: q, sort, dir, offset, limit }), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const { total, ready, get, onRange, reload } = usePaged<SenderRow>(fetch, key);
  useEffect(() => {
    if (refresh) reload(true);
  }, [refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSort = (k: SenderQuery["sort"]) => {
    if (k === sort) setDir(dir === "asc" ? "desc" : "asc");
    else {
      setSort(k);
      setDir(k === "name" ? "asc" : "desc");
    }
  };

  return (
    <div className="listpane" style={{ flex: 1 }}>
      <div className="toolbar">
        <div className="seg">
          <button className={mode === "person" ? "on" : ""} onClick={() => setMode("person")}>
            People
          </button>
          <button className={mode === "domain" ? "on" : ""} onClick={() => setMode("domain")}>
            Domains
          </button>
        </div>
        <div className="search">
          <Icon name="search" />
          <input className="input" placeholder={mode === "person" ? "Filter by name or address" : "Filter by domain"} spellCheck={false} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      <div className="subbar">
        <span className="count">{ready ? `${num(total)} ${mode === "person" ? "sender" : "domain"}${total === 1 ? "" : "s"}` : ""}</span>
      </div>
      <Head cols="cols-snd" sort={sort} dir={dir} onSort={onSort} items={[["name", mode === "person" ? "Sender" : "Domain"], ["count", "Messages", true], ["last", "Active"]]} />
      {ready && total === 0 ? (
        <div className="empty">
          <Icon name="users" />
          <div>No senders</div>
        </div>
      ) : (
        <VirtualList
          total={total}
          rowHeight={34}
          onRange={onRange}
          resetKey={key}
          render={(i) => {
            const s = get(i);
            if (!s) return <div key={i} className="trow cols-snd" />;
            return (
              <div key={i} className="trow cols-snd" onClick={() => onPick(s.key)} title={s.key}>
                <span>
                  {s.name ? (
                    <>
                      {s.name} <span className="dim">{s.key}</span>
                    </>
                  ) : (
                    s.key || "(none)"
                  )}
                </span>
                <span className="num">{num(s.count)}</span>
                <span className="dim">
                  {s.firstDate ? new Date(s.firstDate).getFullYear() : ""}
                  {s.lastDate && s.firstDate && new Date(s.lastDate).getFullYear() !== new Date(s.firstDate).getFullYear() ? `–${new Date(s.lastDate).getFullYear()}` : ""}
                </span>
              </div>
            );
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- contacts

export function ContactsView({ refresh, onPick, onOpenMessage, notify, fail }: { refresh: number; onPick: (addr: string) => void; onOpenMessage: (id: number) => void; notify: (t: string) => void; fail: (e: unknown) => void }) {
  const [filter, setFilter] = useState<ContactQuery["filter"]>("people");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<ContactQuery["sort"]>("messages");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [status, setStatus] = useState<{ total: number; building: boolean } | null>(null);
  const q = useDebounced(search);
  const key = JSON.stringify([filter, q, sort, dir]);
  const fetch = useCallback((offset: number, limit: number) => api.listContacts({ filter, search: q, sort, dir, offset, limit }), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const { total, ready, get, onRange, reload } = usePaged<ContactRow>(fetch, key);
  useEffect(() => {
    if (refresh) reload(true);
  }, [refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api.contactsStatus().then(setStatus, () => {});
    let last = 0;
    return api.onContactsProgress((p) => {
      setStatus((s) => ({ total: s?.total ?? 0, building: !p.done }));
      const now = Date.now();
      if (p.done || now - last > 5000) {
        last = now;
        reload(true);
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onSort = (k: ContactQuery["sort"]) => {
    if (k === sort) setDir(dir === "asc" ? "desc" : "asc");
    else {
      setSort(k);
      setDir(k === "name" || k === "company" ? "asc" : "desc");
    }
  };
  const exportCsv = () => api.exportContacts({ filter, search: q, sort, dir }).then((p) => p && notify(`Saved ${p}`), fail);

  return (
    <div className="listpane" style={{ flex: 1 }}>
      <div className="toolbar">
        <div className="seg">
          {(
            [
              ["people", "People"],
              ["written", "Written to"],
              ["phone", "Has phone"],
              ["all", "All"],
            ] as const
          ).map(([k, label]) => (
            <button key={k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>
              {label}
            </button>
          ))}
        </div>
        <div className="search">
          <Icon name="search" />
          <input className="input" placeholder="Filter by name, address, company or title" spellCheck={false} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <button className="btn" onClick={exportCsv} disabled={!total}>
          <Icon name="export" /> CSV
        </button>
      </div>
      <div className="subbar">
        <span className="count">{ready ? `${num(total)} contact${total === 1 ? "" : "s"}` : ""}</span>
        {status?.building && <span className="dim">· building</span>}
      </div>
      <Head
        cols="cols-con"
        sort={sort}
        dir={dir}
        onSort={onSort}
        items={[
          ["name", "Name"],
          ["company", "Company"],
          [null, "Title"],
          [null, "Phone"],
          ["messages", "Messages", true],
          ["last", "Last"],
          [null, ""],
        ]}
      />
      {ready && total === 0 ? (
        <div className="empty">
          <Icon name="contact" />
          <div>No contacts</div>
        </div>
      ) : (
        <VirtualList
          total={total}
          rowHeight={34}
          onRange={onRange}
          resetKey={key}
          render={(i) => {
            const c = get(i);
            if (!c) return <div key={i} className="trow cols-con" />;
            return (
              <div key={i} className="trow cols-con" onClick={() => onPick(c.addr)} title={c.addr}>
                <span>
                  {c.name || c.addr} {c.name && <span className="dim">{c.addr}</span>}
                </span>
                <span>{c.company}</span>
                <span className="dim">{c.title}</span>
                <span className="dim sel-text">{c.phones.join(", ")}</span>
                <span className="num" title={`${num(c.fromCount)} from, ${num(c.toCount)} to`}>
                  {num(c.fromCount + c.toCount)}
                </span>
                <span className="dim">{shortDate(c.lastDate)}</span>
                <span>
                  {c.detailsMessageId && (
                    <button
                      className="icon-btn"
                      style={{ width: 24, height: 24 }}
                      title={`Details from ${shortDate(c.detailsDate)}${c.detailsFromAi ? " (AI)" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenMessage(c.detailsMessageId!);
                      }}
                    >
                      <Icon name={c.detailsFromAi ? "sparkle" : "mail"} />
                    </button>
                  )}
                </span>
              </div>
            );
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- indexing errors

export function ErrorsView({ width, onShow, refresh }: { width: number; onShow: (e: ErrorRow) => void; refresh: number }) {
  const [cur, setCur] = useState(-1);
  const fetch = useCallback((offset: number, limit: number) => api.listErrors(offset, limit), []);
  const { total, ready, get, onRange, reload } = usePaged<ErrorRow>(fetch, "errors");
  useEffect(() => {
    if (refresh) reload(true);
  }, [refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="listpane" style={{ width }}>
      <div className="toolbar">
        <b>Indexing errors</b>
      </div>
      <div className="subbar">
        <span className="count">{ready ? num(total) : ""}</span>
      </div>
      <div className="thead cols-err">
        <span>Source</span>
        <span className="num">Byte offset</span>
        <span>Reason</span>
      </div>
      <VirtualList
        total={total}
        rowHeight={34}
        onRange={onRange}
        render={(i) => {
          const e = get(i);
          if (!e) return <div key={i} className="trow cols-err" />;
          return (
            <div
              key={i}
              className={"trow cols-err" + (i === cur ? " cur" : "")}
              onClick={() => {
                setCur(i);
                onShow(e);
              }}
              title={e.reason}
            >
              <span>{e.sourceName}</span>
              <span className="num">{e.filePath ?? num(e.offset)}</span>
              <span>{e.reason}</span>
            </div>
          );
        }}
      />
    </div>
  );
}

export function RawBytes({ error, fail }: { error: ErrorRow | null; fail: (e: unknown) => void }) {
  const [text, setText] = useState("");
  useEffect(() => {
    setText("");
    if (error) api.rawAt(error.id).then(setText, fail);
  }, [error?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="reading">
      {error ? (
        <div className="reading-scroll">
          <pre className="mail-text mail-raw">{text}</pre>
        </div>
      ) : (
        <div className="empty">
          <Icon name="code" />
        </div>
      )}
    </div>
  );
}
