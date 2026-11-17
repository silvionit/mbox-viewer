// Types shared by the main process, the workers and the renderer.

export type SourceState = "pending" | "indexing" | "paused" | "done" | "error";

export interface SourceRow {
  id: number;
  path: string;
  name: string;
  kind: "mbox" | "dir";
  size: number;
  state: SourceState;
  resumeOffset: number;
  messageCount: number;
  errorCount: number;
  lastError: string | null;
  missing: boolean;
  changed: boolean;
}

export interface FolderRow {
  id: number;
  sourceId: number;
  parentId: number | null;
  name: string;
  fullName: string;
  kind: "all" | "system" | "label" | "dir";
  sort: number;
  count: number;
}

export interface MessageRow {
  id: number;
  sourceId: number;
  threadId: number;
  date: number | null;
  fromName: string;
  fromAddr: string;
  to: string;
  subject: string;
  snippet: string;
  size: number;
  hasAttach: boolean;
  unread: boolean;
  starred: boolean;
  threadCount: number;
  /** Search hit context; matched words are wrapped in \u0002 … \u0003. */
  match: string | null;
}

export type Scope = { kind: "all" } | { kind: "source"; id: number } | { kind: "folder"; id: number };
export type SortKey = "date" | "from" | "subject" | "size";

export interface ListQuery {
  scope: Scope;
  search: string;
  sort: SortKey;
  dir: "asc" | "desc";
  threaded: boolean;
  offset: number;
  limit: number;
}

export interface ListResult {
  total: number;
  rows: MessageRow[];
  terms: string[];
  error: string | null;
}

export interface AttachmentMeta {
  path: string;
  filename: string;
  mime: string;
  size: number;
  inline: boolean;
  cid: string;
}

export interface MessageDetail {
  row: MessageRow;
  subject: string;
  from: string;
  to: string;
  cc: string;
  bcc: string;
  replyTo: string;
  dateRaw: string;
  labels: string[];
  html: string | null;
  text: string;
  hasRemoteContent: boolean;
  attachments: AttachmentMeta[];
  tags: number[];
  /** Every source file that holds a copy of this message. */
  copies: { sourceId: number; sourceName: string }[];
}

export interface AttachmentRow {
  id: number;
  messageId: number;
  filename: string;
  mime: string;
  size: number;
  partPath: string;
  date: number | null;
  fromName: string;
  fromAddr: string;
  subject: string;
}

export type AttachmentKind = "" | "image" | "pdf" | "document" | "sheet" | "archive" | "media" | "other";

export interface AttachmentQuery {
  search: string;
  kind: AttachmentKind;
  minSize: number;
  sort: "date" | "name" | "size" | "type";
  dir: "asc" | "desc";
  offset: number;
  limit: number;
}

export interface SenderRow {
  key: string;
  name: string;
  count: number;
  firstDate: number | null;
  lastDate: number | null;
}

export interface SenderQuery {
  mode: "person" | "domain";
  search: string;
  sort: "count" | "name" | "last";
  dir: "asc" | "desc";
  offset: number;
  limit: number;
}

export interface ErrorRow {
  id: number;
  sourceId: number;
  sourceName: string;
  offset: number;
  filePath: string | null;
  reason: string;
}

export interface TagRow {
  id: number;
  name: string;
  count: number;
}

export interface SavedSearch {
  id: number;
  name: string;
  query: string;
}

export interface Progress {
  sourceId: number;
  state: SourceState;
  done: number;
  total: number;
  messages: number;
  errors: number;
  /** Bytes per second (files per second for a folder source). */
  rate: number;
}

export type ExportFormat = "eml" | "mbox" | "pdf";
export type ExportTarget = { ids: number[] } | { query: ListQuery };

export interface AppState {
  locked: boolean;
  encrypted: boolean;
  dataDir: string;
  theme: "system" | "light" | "dark";
  version: string;
}

export interface Paged<T> {
  total: number;
  rows: T[];
}
