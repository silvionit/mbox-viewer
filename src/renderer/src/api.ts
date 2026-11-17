import type {
  AppState,
  AttachmentQuery,
  AttachmentRow,
  ErrorRow,
  ExportFormat,
  ExportTarget,
  FolderRow,
  ListQuery,
  ListResult,
  MessageDetail,
  MessageRow,
  Paged,
  Progress,
  SavedSearch,
  SenderQuery,
  SenderRow,
  SourceRow,
  TagRow,
} from "../../shared/types";

interface Bridge {
  call(name: string, ...args: unknown[]): Promise<any>;
  on(event: string, cb: (payload: any) => void): () => void;
  pathForFile(file: File): string;
}

const bridge = (window as unknown as { bridge: Bridge }).bridge;
const call = <T>(name: string, ...args: unknown[]) => bridge.call(name, ...args) as Promise<T>;

type ExportResult = { written: number; failed: number; dest: string } | null;

export const api = {
  getState: () => call<AppState>("getState"),
  unlock: (pass: string) => call<AppState>("unlock", pass),
  setTheme: (t: AppState["theme"]) => call<AppState>("setTheme", t),
  setEncryption: (pass: string) => call<AppState>("setEncryption", pass),
  chooseDataDir: () => call<AppState>("chooseDataDir"),
  openExternal: (url: string) => call<void>("openExternal", url),

  listSources: () => call<SourceRow[]>("listSources"),
  addFiles: (paths?: string[]) => call<{ added: number; skipped: string[] }>("addFiles", paths),
  addFolder: () => call<{ added: number; skipped: string[] }>("addFolder"),
  pauseSource: (id: number) => call<void>("pauseSource", id),
  resumeSource: (id: number) => call<void>("resumeSource", id),
  removeSource: (id: number, name: string) => call<boolean>("removeSource", id, name),
  reindexSource: (id: number) => call<void>("reindexSource", id),
  relocateSource: (id: number, isDir: boolean) => call<boolean>("relocateSource", id, isDir),
  revealSource: (path: string) => call<void>("revealSource", path),

  listFolders: () => call<FolderRow[]>("listFolders"),
  list: (q: ListQuery) => call<ListResult>("list", q),
  getThread: (threadId: number) => call<MessageRow[]>("getThread", threadId),
  getMessage: (id: number) => call<MessageDetail>("getMessage", id),
  getRaw: (id: number) => call<{ text: string; truncated: boolean }>("getRaw", id),
  saveAttachment: (id: number, partPath: string, filename: string) => call<string | null>("saveAttachment", id, partPath, filename),
  saveAllAttachments: (id: number) => call<{ count: number; dir: string } | null>("saveAllAttachments", id),

  listAttachments: (q: AttachmentQuery) => call<Paged<AttachmentRow>>("listAttachments", q),
  listSenders: (q: SenderQuery) => call<Paged<SenderRow>>("listSenders", q),
  listErrors: (offset: number, limit: number) => call<Paged<ErrorRow>>("listErrors", offset, limit),
  rawAt: (errorId: number) => call<string>("rawAt", errorId),

  setStarred: (ids: number[], on: boolean) => call<void>("setStarred", ids, on),
  listTags: () => call<TagRow[]>("listTags"),
  createTag: (name: string) => call<number>("createTag", name),
  deleteTag: (id: number) => call<void>("deleteTag", id),
  setTag: (ids: number[], tagId: number, on: boolean) => call<void>("setTag", ids, tagId, on),
  listSavedSearches: () => call<SavedSearch[]>("listSavedSearches"),
  saveSearch: (name: string, query: string) => call<void>("saveSearch", name, query),
  deleteSavedSearch: (id: number) => call<void>("deleteSavedSearch", id),

  exportMessages: (target: ExportTarget, format: ExportFormat) => call<ExportResult>("exportMessages", target, format),

  onProgress: (cb: (p: Progress) => void) => bridge.on("progress", cb),
  onSourcesChanged: (cb: () => void) => bridge.on("sources-changed", cb),
  onExportProgress: (cb: (p: { done: number; total: number }) => void) => bridge.on("export-progress", cb),
  onError: (cb: (msg: string) => void) => bridge.on("app-error", cb),
  pathForFile: (f: File) => bridge.pathForFile(f),
};
