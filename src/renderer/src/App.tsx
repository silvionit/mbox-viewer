import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AiSettings, AppState, ErrorRow, ExportFormat, ExportTarget, FolderRow, MessageRow, Progress, SavedSearch, Scope, SortKey, SourceRow, TagRow } from "../../shared/types";
import { AiPanel, PanelMode } from "./AiPanel";
import { api } from "./api";
import { ListHandle, MessageList } from "./MessageList";
import { ReadingPane } from "./ReadingPane";
import { Lock, Settings } from "./Settings";
import { Sidebar, View } from "./Sidebar";
import { Icon, Splitter, Toast, Toasts } from "./ui";
import { loadPref, modKey, num, opValue, savePref } from "./util";
import { AttachmentsView, ContactsView, ErrorsView, RawBytes, SendersView } from "./Views";

const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [systemDark, setSystemDark] = useState(prefersDark.matches);

  useEffect(() => {
    api.getState().then(setState);
    const on = () => setSystemDark(prefersDark.matches);
    prefersDark.addEventListener("change", on);
    return () => prefersDark.removeEventListener("change", on);
  }, []);

  const theme: "light" | "dark" = state?.theme === "light" || state?.theme === "dark" ? state.theme : systemDark ? "dark" : "light";
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  if (!state) return null;
  if (state.locked) return <Lock onState={setState} />;
  return <Main state={state} setState={setState} theme={theme} />;
}

function Main({ state, setState, theme }: { state: AppState; setState: (s: AppState) => void; theme: "light" | "dark" }) {
  const [sources, setSources] = useState<SourceRow[] | null>(null);
  const [folders, setFolders] = useState<FolderRow[]>([]);
  const [tags, setTags] = useState<TagRow[]>([]);
  const [saved, setSaved] = useState<SavedSearch[]>([]);
  const [errorCount, setErrorCount] = useState(0);
  const [progress, setProgress] = useState<Record<number, Progress>>({});

  const [view, setView] = useState<View>("mail");
  const [scope, setScope] = useState<Scope | null>(null);
  const [search, setSearch] = useState("");
  const [everywhere, setEverywhere] = useState(false);
  const [sort, setSort] = useState<SortKey>("date");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [threaded, setThreaded] = useState<boolean>(() => loadPref("threaded", true));

  const [openRow, setOpenRow] = useState<MessageRow | null>(null);
  const [terms, setTerms] = useState<string[]>([]);
  const [attRow, setAttRow] = useState<MessageRow | null>(null);
  const [errRow, setErrRow] = useState<ErrorRow | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [refresh, setRefresh] = useState(0);

  const [sideW, setSideW] = useState<number>(() => loadPref("sideW", 250));
  const [listW, setListW] = useState<number>(() => loadPref("listW", 420));
  const [aiW, setAiW] = useState<number>(() => loadPref("aiW", 420));
  const [aiMode, setAiModeState] = useState<PanelMode>(() => loadPref("aiMode", "collapsed"));
  const [ai, setAi] = useState<AiSettings | null>(null);
  const setAiMode = useCallback((m: PanelMode) => {
    savePref("aiMode", m);
    setAiModeState(m);
  }, []);

  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(1);
  const list = useRef<ListHandle>(null);

  const notify = useCallback((text: string, error = false) => {
    const id = toastId.current++;
    setToasts((t) => [...t, { id, text, error }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 8000 : 4000);
  }, []);
  const fail = useCallback((e: unknown) => notify(String((e as Error)?.message ?? e), true), [notify]);

  const refreshMeta = useCallback(() => {
    Promise.all([api.listSources(), api.listFolders(), api.listTags(), api.listSavedSearches(), api.listErrors(0, 1)]).then(([s, f, t, sv, er]) => {
      setSources(s);
      setFolders(f);
      setTags(t);
      setSaved(sv);
      setErrorCount(er.total);
    }, fail);
  }, [fail]);

  const refreshAll = useCallback(() => {
    refreshMeta();
    list.current?.reload();
    setRefresh((n) => n + 1);
  }, [refreshMeta]);

  useEffect(() => {
    api.aiSettings().then(setAi, () => {});
  }, []);

  useEffect(() => {
    refreshMeta();
    let lastRefresh = 0;
    const offs = [
      api.onProgress((p) => {
        setProgress((m) => ({ ...m, [p.sourceId]: p }));
        // While indexing, let new mail appear without the list jumping about every batch.
        const now = Date.now();
        if (p.state === "indexing" && now - lastRefresh > 4000) {
          lastRefresh = now;
          refreshAll();
        }
      }),
      api.onSourcesChanged(refreshAll),
      api.onError((m) => notify(m, true)),
    ];
    return () => offs.forEach((off) => off());
  }, [refreshMeta, refreshAll, notify]);

  // Keep the selection pointing at something that exists.
  useEffect(() => {
    if (!sources) return;
    const valid =
      scope &&
      (scope.kind === "all"
        ? sources.length > 1
        : scope.kind === "source"
          ? sources.some((s) => s.id === scope.id)
          : folders.some((f) => f.id === scope.id));
    if (!valid) setScope(sources.length ? { kind: "source", id: sources[0].id } : null);
  }, [sources, folders]); // eslint-disable-line react-hooks/exhaustive-deps

  const scopeLabel = useMemo(() => {
    if (!scope || scope.kind === "all") return "all sources";
    if (scope.kind === "source") return sources?.find((s) => s.id === scope.id)?.name ?? "";
    const f = folders.find((x) => x.id === scope.id);
    return f ? (f.kind === "all" ? (sources?.find((s) => s.id === f.sourceId)?.name ?? "") : f.name) : "";
  }, [scope, sources, folders]);

  const effectiveScope: Scope | null = search && everywhere ? { kind: "all" } : scope;

  const runExport = useCallback(
    (target: ExportTarget, format: ExportFormat) => {
      const id = toastId.current++;
      const off = api.onExportProgress((p) => {
        setToasts((t) => {
          const item = { id, text: `Exporting ${num(p.done)} of ${num(p.total)}`, progress: p.total ? p.done / p.total : 0 };
          return t.some((x) => x.id === id) ? t.map((x) => (x.id === id ? item : x)) : [...t, item];
        });
      });
      api
        .exportMessages(target, format)
        .then((r) => {
          if (r) notify(`Exported ${num(r.written)} message${r.written === 1 ? "" : "s"} to ${r.dest}${r.failed ? ` (${num(r.failed)} failed)` : ""}`, r.failed > 0 && r.written === 0);
        }, fail)
        .finally(() => {
          off();
          setToasts((t) => t.filter((x) => x.id !== id));
        });
    },
    [notify, fail],
  );

  // Ctrl/⌘+F searches all mail; with Shift (or ⌥ on a Mac) it finds text in the open email.
  const searchAll = useCallback(() => {
    setSettings(false);
    setFindOpen(false);
    if (view !== "mail") setView("mail");
    setTimeout(() => list.current?.focusSearch(), 0);
  }, [view]);
  const findInMessage = useCallback(() => {
    if (view === "mail" ? openRow : attRow) setFindOpen(true);
  }, [view, openRow, attRow]);

  // Keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT");
      // By code, not key: ⌥F types "ƒ" on a Mac.
      if (modKey(e) && (e.code === "KeyF" || e.key.toLowerCase() === "f")) {
        e.preventDefault();
        if (e.shiftKey || e.altKey) findInMessage();
        else searchAll();
        return;
      }
      if (typing || e.ctrlKey || e.altKey || e.metaKey || settings) return;
      const click = (title: string) => document.querySelector<HTMLElement>(`.msg-tools [title="${title}"]`)?.click();
      switch (e.key) {
        case "/":
          e.preventDefault();
          if (view !== "mail") setView("mail");
          setTimeout(() => list.current?.focusSearch(), 0);
          break;
        case "j":
          list.current?.move(1);
          break;
        case "k":
          list.current?.move(-1);
          break;
        case "s":
          list.current?.toggleStar();
          break;
        case "t":
          click("Tags");
          break;
        case "u":
          click("Show original");
          break;
        case "Escape":
          if (findOpen) setFindOpen(false);
          else if (search) setSearch("");
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, openRow, attRow, findOpen, search, settings, searchAll, findInMessage]);

  // Drag files in from Explorer or Finder
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDropping(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setDropping(false);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDropping(false);
      const paths = Array.from(e.dataTransfer?.files ?? [])
        .map((f) => api.pathForFile(f))
        .filter(Boolean);
      if (paths.length) {
        api.addFiles(paths).then((r) => {
          if (r.skipped.length) notify(`${r.skipped.length} already in the list or unreadable`);
          refreshAll();
        }, fail);
      }
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [notify, fail, refreshAll]);

  const onOpen = useCallback((row: MessageRow | null, t: string[]) => {
    setOpenRow(row);
    setTerms(t);
    setFindOpen(false);
  }, []);

  // The Mac menu bar's commands.
  useEffect(
    () =>
      api.onMenu((action) => {
        if (action === "settings") setSettings(true);
        else if (action === "search-all") searchAll();
        else if (action === "find-in-message") findInMessage();
        else if (action === "add-files") api.addFiles().then(refreshAll, fail);
        else if (action === "add-folder") api.addFolder().then(refreshAll, fail);
        else if (action === "ai") setAiMode(aiMode === "collapsed" ? "open" : "collapsed");
        else if (action === "theme") api.setTheme(theme === "dark" ? "light" : "dark").then(setState, fail);
      }),
    [refreshAll, fail, aiMode, setAiMode, theme, setState, searchAll, findInMessage],
  );

  const openMessage = useCallback(
    (id: number) => {
      api.getMessage(id).then((d) => {
        if (aiMode === "expanded") setAiMode("open");
        setFindOpen(false);
        if (view === "mail") {
          setOpenRow(d.row);
          setTerms([]);
        } else {
          setView("mail");
          // The list clears the reading pane when it mounts; open the message after that.
          setTimeout(() => {
            setOpenRow(d.row);
            setTerms([]);
          }, 80);
        }
      }, fail);
    },
    [aiMode, view, fail, setAiMode],
  );

  if (!sources) return null;

  const toggleTheme = () => api.setTheme(theme === "dark" ? "light" : "dark").then(setState, fail);
  const common = { tags, onExport: runExport, onChanged: refreshAll, notify, fail };

  return (
    <div className="app">
      <Sidebar
        width={sideW}
        sources={sources}
        folders={folders}
        tags={tags}
        saved={saved}
        progress={progress}
        view={view}
        scope={scope ?? { kind: "all" }}
        search={search}
        errorCount={errorCount}
        theme={theme}
        onScope={(s) => {
          setView("mail");
          setSearch("");
          setScope(s);
        }}
        onView={(v) => {
          setView(v);
          setFindOpen(false);
        }}
        onSearch={(q, s) => {
          setView("mail");
          setEverywhere(!!s && s.kind === "all");
          setSearch(q);
        }}
        onToggleTheme={toggleTheme}
        onSettings={() => setSettings(true)}
        onChanged={refreshAll}
        fail={fail}
      />
      <Splitter onDrag={(dx) => setSideW((w) => Math.max(180, Math.min(480, w + dx)))} onEnd={() => setSideW((w) => (savePref("sideW", w), w))} />

      {aiMode === "expanded" && sources.length > 0 ? null : sources.length === 0 ? (
        <div className="empty">
          <Icon name="mail" />
          <button className="btn primary" onClick={() => api.addFiles().then(refreshAll, fail)}>
            <Icon name="plus" /> Add mbox
          </button>
        </div>
      ) : (
        <>
          {view === "mail" && effectiveScope && (
            <MessageList
              ref={list}
              width={listW}
              scope={effectiveScope}
              scopeLabel={scopeLabel}
              everywhere={everywhere}
              canWiden={!!scope && scope.kind !== "all" && sources.length > 0}
              search={search}
              sort={sort}
              dir={dir}
              threaded={threaded}
              tags={tags}
              onSearch={setSearch}
              onEverywhere={setEverywhere}
              onSort={(s, d) => {
                setSort(s);
                setDir(d);
              }}
              onThreaded={(v) => {
                savePref("threaded", v);
                setThreaded(v);
              }}
              onOpen={onOpen}
              onExport={runExport}
              onChanged={refreshAll}
              fail={fail}
            />
          )}
          {view === "attachments" && (
            <AttachmentsView
              width={listW}
              refresh={refresh}
              notify={notify}
              fail={fail}
              onOpen={(id) => {
                setFindOpen(false);
                api.getMessage(id).then((d) => setAttRow(d.row), fail);
              }}
            />
          )}
          {view === "senders" && (
            <SendersView
              refresh={refresh}
              onPick={(key) => {
                setView("mail");
                setEverywhere(true);
                setSearch(`from:${opValue(key)}`);
              }}
            />
          )}
          {view === "contacts" && (
            <ContactsView
              refresh={refresh}
              notify={notify}
              fail={fail}
              onOpenMessage={openMessage}
              onPick={(addr) => {
                setView("mail");
                setEverywhere(true);
                setSearch(`"${addr}"`);
              }}
            />
          )}
          {view === "errors" && <ErrorsView width={listW} refresh={refresh} onShow={setErrRow} />}
          {view !== "senders" && view !== "contacts" && <Splitter onDrag={(dx) => setListW((w) => Math.max(300, Math.min(900, w + dx)))} onEnd={() => setListW((w) => (savePref("listW", w), w))} />}

          {view === "mail" && <ReadingPane row={openRow} threaded={threaded && !search} terms={terms} findOpen={findOpen} onFindClose={() => setFindOpen(false)} {...common} />}
          {view === "attachments" && <ReadingPane row={attRow} threaded={false} terms={[]} findOpen={findOpen} onFindClose={() => setFindOpen(false)} {...common} />}
          {view === "errors" && <RawBytes error={errRow} fail={fail} />}
        </>
      )}

      {aiMode === "open" && <Splitter onDrag={(dx) => setAiW((w) => Math.max(320, Math.min(900, w - dx)))} onEnd={() => setAiW((w) => (savePref("aiW", w), w))} />}
      <AiPanel mode={aiMode} onMode={setAiMode} width={aiW} settings={ai} onSettings={() => setSettings(true)} onOpenMessage={openMessage} notify={notify} fail={fail} />

      {dropping && <div className="drop-hint" />}
      {settings && <Settings state={state} onState={setState} onClose={() => setSettings(false)} fail={fail} ai={ai} onAi={setAi} />}
      <Toasts items={toasts} />
    </div>
  );
}
