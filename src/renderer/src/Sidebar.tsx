import { useMemo, useState } from "react";
import type { FolderRow, Progress, SavedSearch, Scope, SourceRow, TagRow } from "../../shared/types";
import { api } from "./api";
import { Icon, Menu } from "./ui";
import { bytes, duration, loadPref, num, opValue, revealLabel, savePref } from "./util";

export type View = "mail" | "attachments" | "senders" | "contacts" | "errors";

const SYSTEM_ICON: Record<string, string> = {
  inbox: "inbox", sent: "send", drafts: "drafts", starred: "star", important: "flag", spam: "alert", trash: "trash", chat: "mail",
};

function folderIcon(f: FolderRow): string {
  if (f.kind === "system") return SYSTEM_ICON[f.fullName.toLowerCase()] ?? "archive";
  return f.kind === "dir" ? "folder" : "label";
}

interface Props {
  width: number;
  sources: SourceRow[];
  folders: FolderRow[];
  tags: TagRow[];
  saved: SavedSearch[];
  progress: Record<number, Progress>;
  view: View;
  scope: Scope;
  search: string;
  errorCount: number;
  theme: "light" | "dark";
  onScope: (s: Scope) => void;
  onView: (v: View) => void;
  onSearch: (q: string, scope?: Scope) => void;
  onToggleTheme: () => void;
  onSettings: () => void;
  onChanged: () => void;
  fail: (e: unknown) => void;
}

export function Sidebar(p: Props) {
  const [closed, setClosed] = useState<Record<string, boolean>>(() => loadPref("closed", {}));
  const toggle = (key: string) =>
    setClosed((c) => {
      const next = { ...c, [key]: !c[key] };
      savePref("closed", next);
      return next;
    });

  const children = useMemo(() => {
    const map = new Map<string, FolderRow[]>();
    for (const f of p.folders) {
      if (f.kind === "all") continue;
      const k = `${f.sourceId}:${f.parentId ?? 0}`;
      const list = map.get(k);
      if (list) list.push(f);
      else map.set(k, [f]);
    }
    return map;
  }, [p.folders]);

  const isScope = (s: Scope) => p.view === "mail" && !p.search && s.kind === p.scope.kind && (s.kind === "all" || (s as any).id === (p.scope as any).id);

  const renderFolder = (f: FolderRow, depth: number): React.ReactNode => {
    const kids = children.get(`${f.sourceId}:${f.id}`) ?? [];
    const key = `f${f.id}`;
    const open = !closed[key];
    return (
      <div key={f.id}>
        <div
          className={"node" + (isScope({ kind: "folder", id: f.id }) ? " sel" : "") + (f.count === 0 && kids.length ? " dim" : "")}
          style={{ paddingLeft: 6 + depth * 14 }}
          onClick={() => p.onScope({ kind: "folder", id: f.id })}
          title={f.fullName}
        >
          <span
            className={"twisty" + (open ? " open" : "")}
            style={{ visibility: kids.length ? "visible" : "hidden" }}
            onClick={(e) => {
              e.stopPropagation();
              toggle(key);
            }}
          >
            <Icon name="chevron" />
          </span>
          <Icon name={folderIcon(f)} />
          <span className="label">{f.name}</span>
          {f.count > 0 && <span className="count">{num(f.count)}</span>}
        </div>
        {open && kids.map((k) => renderFolder(k, depth + 1))}
      </div>
    );
  };

  const act = (fn: () => Promise<unknown>) => () => {
    fn().then(p.onChanged, p.fail);
  };

  const renderSource = (s: SourceRow) => {
    const key = `s${s.id}`;
    const open = !closed[key];
    const all = p.folders.find((f) => f.sourceId === s.id && f.kind === "all");
    const prog = p.progress[s.id];
    const live = prog && prog.state === "indexing" ? prog : null;
    const state = live ? "indexing" : s.state;
    const done = live ? live.done : s.resumeOffset;
    const total = live ? live.total : s.size;
    const pct = total > 0 ? Math.min(100, (done / total) * 100) : 0;
    const eta = live && live.rate > 0 ? duration((live.total - live.done) / live.rate) : "";
    const amount = (n: number) => (s.kind === "dir" ? `${num(n)} files` : bytes(n));

    return (
      <div key={s.id}>
        <div
          className={"node source" + (isScope({ kind: "source", id: s.id }) || (all && isScope({ kind: "folder", id: all.id })) ? " sel" : "")}
          style={{ paddingLeft: 6 }}
          onClick={() => p.onScope({ kind: "source", id: s.id })}
          title={s.path}
        >
          <span
            className={"twisty" + (open ? " open" : "")}
            onClick={(e) => {
              e.stopPropagation();
              toggle(key);
            }}
          >
            <Icon name="chevron" />
          </span>
          <Icon name={s.kind === "dir" ? "folder" : "file"} />
          <span className="label">{s.name}</span>
          {all && <span className="count">{num(all.count)}</span>}
          <Menu
            align="right"
            button={(isOpen, t) => (
              <span className={"node-actions" + (isOpen ? " open" : "")}>
                <button className="icon-btn" onClick={t} title="Source actions">
                  <Icon name="more" />
                </button>
              </span>
            )}
          >
            {(close) => (
              <div onClick={close}>
                <button onClick={act(() => api.revealSource(s.path))}>{revealLabel}</button>
                <button onClick={act(() => api.relocateSource(s.id, s.kind === "dir"))}>Locate…</button>
                <button onClick={act(() => api.reindexSource(s.id))}>Re-index</button>
                <hr />
                <button className="danger" onClick={act(() => api.removeSource(s.id, s.name))}>
                  Remove
                </button>
              </div>
            )}
          </Menu>
        </div>

        {s.missing ? (
          <div className="src-status err">
            <div className="row">
              <span>File not found</span>
              <button className="link" onClick={act(() => api.relocateSource(s.id, s.kind === "dir"))}>
                Locate
              </button>
            </div>
          </div>
        ) : state === "indexing" || state === "pending" ? (
          <div className="src-status">
            <div className="bar">
              <i style={{ width: `${pct}%` }} />
            </div>
            <div className="row">
              <span>
                {state === "pending" && !live ? "Queued" : `${pct.toFixed(pct < 10 ? 1 : 0)}% · ${num(live ? live.messages : s.messageCount)} messages${eta ? ` · ${eta} left` : ""}`}
              </span>
              <button className="link" onClick={act(() => api.pauseSource(s.id))}>
                Pause
              </button>
            </div>
          </div>
        ) : state === "paused" ? (
          <div className="src-status">
            <div className="bar">
              <i style={{ width: `${pct}%` }} />
            </div>
            <div className="row">
              <span>
                Paused at {amount(done)} of {amount(total)}
              </span>
              <button className="link" onClick={act(() => api.resumeSource(s.id))}>
                Resume
              </button>
            </div>
          </div>
        ) : state === "error" ? (
          <div className="src-status err">
            <div className="row">
              <span title={s.lastError ?? ""}>{s.lastError ?? "Indexing failed"}</span>
              <button className="link" onClick={act(() => api.resumeSource(s.id))}>
                Retry
              </button>
            </div>
          </div>
        ) : s.changed ? (
          <div className="src-status warn">
            <div className="row">
              <span>File has changed</span>
              <button className="link" onClick={act(() => api.reindexSource(s.id))}>
                Re-index
              </button>
            </div>
          </div>
        ) : null}

        {open && (children.get(`${s.id}:0`) ?? []).map((f) => renderFolder(f, 1))}
      </div>
    );
  };

  const [addingTag, setAddingTag] = useState("");

  return (
    <div className="sidebar" style={{ width: p.width }}>
      <div className="side-top">
        <button className="btn primary" onClick={act(() => api.addFiles())}>
          <Icon name="plus" /> Add mbox
        </button>
        <Menu
          align="right"
          button={(_o, t) => (
            <button className="btn" onClick={t} title="More ways to add mail" style={{ padding: "0 6px" }}>
              <Icon name="down" />
            </button>
          )}
        >
          {(close) => (
            <div onClick={close}>
              <button onClick={act(() => api.addFiles())}>Add mbox files…</button>
              <button onClick={act(() => api.addFolder())}>Add Maildir or .eml folder…</button>
            </div>
          )}
        </Menu>
      </div>

      <div className="side-scroll">
        {p.sources.length > 1 && (
          <div className={"node" + (isScope({ kind: "all" }) ? " sel" : "")} style={{ paddingLeft: 28 }} onClick={() => p.onScope({ kind: "all" })}>
            <Icon name="mail" />
            <span className="label">All sources</span>
          </div>
        )}
        {p.sources.map(renderSource)}

        {p.sources.length > 0 && (
          <>
            <div className="side-head">Browse</div>
            <div className={"node" + (p.view === "attachments" ? " sel" : "")} style={{ paddingLeft: 28 }} onClick={() => p.onView("attachments")}>
              <Icon name="clip" />
              <span className="label">Attachments</span>
            </div>
            <div className={"node" + (p.view === "senders" ? " sel" : "")} style={{ paddingLeft: 28 }} onClick={() => p.onView("senders")}>
              <Icon name="users" />
              <span className="label">Senders</span>
            </div>
            <div className={"node" + (p.view === "contacts" ? " sel" : "")} style={{ paddingLeft: 28 }} onClick={() => p.onView("contacts")}>
              <Icon name="contact" />
              <span className="label">Contacts</span>
            </div>
            <div className={"node" + (p.view === "mail" && p.search === "is:starred" ? " sel" : "")} style={{ paddingLeft: 28 }} onClick={() => p.onSearch("is:starred", { kind: "all" })}>
              <Icon name="star" />
              <span className="label">Starred</span>
            </div>
            {p.errorCount > 0 && (
              <div className={"node" + (p.view === "errors" ? " sel" : "")} style={{ paddingLeft: 28 }} onClick={() => p.onView("errors")}>
                <Icon name="alert" />
                <span className="label">Indexing errors</span>
                <span className="count">{num(p.errorCount)}</span>
              </div>
            )}

            <div className="side-head">
              <span style={{ flex: 1 }}>Tags</span>
              <Menu
                align="right"
                button={(_o, t) => (
                  <button className="icon-btn" style={{ width: 20, height: 20 }} onClick={t} title="New tag">
                    <Icon name="plus" />
                  </button>
                )}
              >
                {(close) => (
                  <form
                    className="menu-input"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!addingTag.trim()) return;
                      api.createTag(addingTag).then(() => {
                        setAddingTag("");
                        close();
                        p.onChanged();
                      }, p.fail);
                    }}
                  >
                    <input className="input" autoFocus placeholder="Tag name" value={addingTag} onChange={(e) => setAddingTag(e.target.value)} />
                    <button className="btn primary" type="submit">
                      Add
                    </button>
                  </form>
                )}
              </Menu>
            </div>
            {p.tags.map((t) => {
              const query = `tag:${opValue(t.name)}`;
              return (
                <div key={t.id} className={"node" + (p.view === "mail" && p.search === query ? " sel" : "")} style={{ paddingLeft: 28 }} onClick={() => p.onSearch(query, { kind: "all" })}>
                  <Icon name="tag" />
                  <span className="label">{t.name}</span>
                  <span className="count">{t.count ? num(t.count) : ""}</span>
                  <span className="node-actions">
                    <button
                      className="icon-btn"
                      title="Delete tag"
                      onClick={(e) => {
                        e.stopPropagation();
                        api.deleteTag(t.id).then(p.onChanged, p.fail);
                      }}
                    >
                      <Icon name="x" />
                    </button>
                  </span>
                </div>
              );
            })}

            {p.saved.length > 0 && <div className="side-head">Saved searches</div>}
            {p.saved.map((s) => (
              <div key={s.id} className={"node" + (p.view === "mail" && p.search === s.query ? " sel" : "")} style={{ paddingLeft: 28 }} onClick={() => p.onSearch(s.query, { kind: "all" })} title={s.query}>
                <Icon name="bookmark" />
                <span className="label">{s.name}</span>
                <span className="node-actions">
                  <button
                    className="icon-btn"
                    title="Delete saved search"
                    onClick={(e) => {
                      e.stopPropagation();
                      api.deleteSavedSearch(s.id).then(p.onChanged, p.fail);
                    }}
                  >
                    <Icon name="x" />
                  </button>
                </span>
              </div>
            ))}
          </>
        )}
      </div>

      <div className="side-foot">
        <button className="icon-btn" onClick={p.onSettings} title="Settings">
          <Icon name="gear" />
        </button>
        <span className="grow" />
        <button className="icon-btn" onClick={p.onToggleTheme} title={p.theme === "dark" ? "Switch to light" : "Switch to dark"}>
          <Icon name={p.theme === "dark" ? "sun" : "moon"} />
        </button>
      </div>
    </div>
  );
}
