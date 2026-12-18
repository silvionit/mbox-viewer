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

export interface ContactRow {
  addr: string;
  name: string;
  domain: string;
  company: string;
  title: string;
  phones: string[];
  websites: string[];
  /** Messages this person sent. */
  fromCount: number;
  /** Messages addressed to this person. */
  toCount: number;
  firstDate: number | null;
  lastDate: number | null;
  automated: boolean;
  /** The message the title, company and phones were read from. */
  detailsMessageId: number | null;
  detailsDate: number | null;
  detailsFromAi: boolean;
}

export interface ContactQuery {
  search: string;
  /** people: everyone but automated senders; written: people the owner has written to. */
  filter: "people" | "written" | "phone" | "all";
  domain?: string;
  sort: "name" | "company" | "messages" | "last";
  dir: "asc" | "desc";
  offset: number;
  limit: number;
}

// ---------------------------------------------------------------- AI

export type AiProvider = "off" | "claude-code" | "claude-api" | "gemini";

export interface AiSettings {
  provider: AiProvider;
  chatModel: Record<string, string>;
  scanModel: Record<string, string>;
  /** Spending cap per job in US dollars, for the API-key connections. */
  cap: number;
  saveDir: string;
  enrich: boolean;
  hasKey: { "claude-api": boolean; gemini: boolean };
  claudeCode: { path: string; version: string } | null;
  connector: { installed: boolean; available: boolean; reason: string; configPath: string };
}

export interface AiChat {
  id: number;
  title: string;
  provider: AiProvider;
  model: string;
  updated: number;
}

export type AiRole = "user" | "assistant" | "step" | "file" | "job" | "error";

export interface AiMessage {
  id: number;
  chatId: number;
  role: AiRole;
  text: string;
  /** step: { tool, detail }; file: { path }; job: { jobId } */
  meta?: Record<string, unknown>;
  created: number;
}

export type AiJobState = "waiting" | "running" | "paused" | "done" | "stopped" | "error";

export interface AiJob {
  id: number;
  chatId: number | null;
  kind: "scan" | "enrich";
  title: string;
  query: string;
  instruction: string;
  fields: string[];
  provider: AiProvider;
  model: string;
  state: AiJobState;
  total: number;
  done: number;
  items: number;
  cost: number;
  cap: number;
  /** Rough cost before it starts, for the API connections; null when unknown. */
  estimate: number | null;
  pauseReason: string | null;
  resumeAt: number | null;
  error: string | null;
}

export type AiEvent =
  | { type: "message"; chatId: number; message: AiMessage }
  | { type: "busy"; chatId: number; busy: boolean }
  | { type: "job"; job: AiJob }
  | { type: "chats" };

export interface Paged<T> {
  total: number;
  rows: T[];
}
