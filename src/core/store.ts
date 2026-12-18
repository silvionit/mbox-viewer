import fs from "node:fs";
import path from "node:path";
import { companyFromDomain, scheduleContactsRebuild } from "./contacts";
import type { DB } from "./db";
import { readRange } from "./mbox";
import { extractPart, rawText, render, stripEnvelope } from "./message";
import { ParsedQuery, parseQuery } from "./query";
import type {
  AttachmentQuery,
  AttachmentRow,
  ContactQuery,
  ContactRow,
  ErrorRow,
  ExportTarget,
  FolderRow,
  ListQuery,
  ListResult,
  MessageDetail,
  MessageRow,
  Paged,
  SavedSearch,
  SenderQuery,
  SenderRow,
  SourceRow,
  TagRow,
} from "../shared/types";

const COLS = `m.id, m.source_id AS sourceId, m.thread_id AS threadId, m.date, m.from_name AS fromName,
  m.from_addr AS fromAddr, m.to_text AS "to", m.subject, m.snippet, m.size, m.has_attach AS hasAttach,
  m.unread, m.starred`;

const SORT: Record<string, string> = {
  date: "m.date",
  from: "(CASE WHEN m.from_name = '' THEN m.from_addr ELSE m.from_name END) COLLATE NOCASE",
  subject: "m.subject COLLATE NOCASE",
  size: "m.size",
};

const KIND_SQL: Record<string, string> = {
  image: "a.mime LIKE 'image/%'",
  pdf: "(a.ext = 'pdf' OR a.mime = 'application/pdf')",
  document: "a.ext IN ('doc','docx','odt','rtf','txt','pages','ppt','pptx','key','odp','md')",
  sheet: "a.ext IN ('xls','xlsx','xlsm','csv','ods','numbers','tsv')",
  archive: "a.ext IN ('zip','rar','7z','gz','tar','tgz','bz2','xz')",
  media: "(a.mime LIKE 'audio/%' OR a.mime LIKE 'video/%')",
};
KIND_SQL.other = `NOT (${Object.values(KIND_SQL).join(" OR ")})`;

function toRow(r: any): MessageRow {
  return {
    ...r,
    hasAttach: !!r.hasAttach,
    unread: !!r.unread,
    starred: !!r.starred,
    threadCount: r.threadCount ?? 1,
    match: r.match ?? null,
  };
}

function json<T>(s: string | null | undefined, fallback: T): T {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
}

function contactRow(r: any): ContactRow {
  const aiPhones = json<string[]>(r.ai_phones, []);
  const phones = [...aiPhones, ...json<string[]>(r.phones, []).filter((p) => !aiPhones.includes(p))];
  const fromAi = !!(r.ai_title || r.ai_company || aiPhones.length);
  return {
    addr: r.addr,
    name: r.ai_name || r.name,
    domain: r.domain,
    company: r.ai_company || r.company || companyFromDomain(r.domain),
    title: r.ai_title || r.title,
    phones,
    websites: json<string[]>(r.websites, []),
    fromCount: r.from_count,
    toCount: r.to_count,
    firstDate: r.first_date,
    lastDate: r.last_date,
    automated: !!r.automated,
    detailsMessageId: fromAi ? r.ai_message_id : r.sig_message_id,
    detailsDate: fromAi ? r.ai_date : r.sig_date,
    detailsFromAi: fromAi,
  };
}

function like(s: string): string {
  return "%" + s.replace(/[\\%_]/g, "\\$&") + "%";
}

export function safeFileName(name: string, fallback = "file"): string {
  let s = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = "_" + s;
  if (s.length > 150) {
    const dot = s.lastIndexOf(".");
    const ext = dot > 0 && s.length - dot <= 12 ? s.slice(dot) : "";
    s = s.slice(0, 150 - ext.length) + ext;
  }
  return s || fallback;
}

/** A path that does not exist yet: `a.pdf`, `a (2).pdf`, … */
export function uniquePath(dir: string, name: string): string {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

export class Store {
  private totalKey = "";
  private totalValue = 0;

  constructor(private db: DB) {}

  // ------------------------------------------------------------ sources

  listSources(): SourceRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, path, kind, size, mtime, state, resume_offset AS resumeOffset, message_count AS messageCount,
                error_count AS errorCount, last_error AS lastError FROM source ORDER BY id`,
      )
      .all() as any[];
    return rows.map((r) => {
      let missing = false;
      let changed = false;
      try {
        const st = fs.statSync(r.path);
        if (r.kind === "mbox" && r.state === "done") changed = st.size !== r.size || Math.floor(st.mtimeMs) !== r.mtime;
      } catch {
        missing = true;
      }
      const { mtime, ...rest } = r;
      return { ...rest, name: sourceName(r.path), missing, changed };
    });
  }

  addSources(paths: string[]): { added: number; skipped: string[] } {
    const insert = this.db.prepare("INSERT OR IGNORE INTO source(path, kind, size, mtime, added_at) VALUES(?,?,?,?,?)");
    let added = 0;
    const skipped: string[] = [];
    for (const p of expandMailboxPaths(paths)) {
      try {
        const full = path.resolve(p);
        const st = fs.statSync(full);
        const r = insert.run(full, st.isDirectory() ? "dir" : "mbox", st.isDirectory() ? 0 : st.size, Math.floor(st.mtimeMs), Date.now());
        if (r.changes) added++;
        else skipped.push(p);
      } catch {
        skipped.push(p);
      }
    }
    return { added, skipped };
  }

  /** Removes everything indexed from a source. The file on disk is never touched. */
  private deleteSourceData(id: number): void {
    const db = this.db;
    db.exec("DROP TABLE IF EXISTS temp.del; DROP TABLE IF EXISTS temp.canon; CREATE TEMP TABLE del(id INTEGER PRIMARY KEY)");
    db.prepare("INSERT INTO temp.del SELECT id FROM message WHERE source_id = ?").run(id);
    db.exec(`
      DELETE FROM message_fts WHERE rowid IN (SELECT id FROM temp.del);
      DELETE FROM attachment WHERE message_id IN (SELECT id FROM temp.del);
      DELETE FROM message_tag WHERE message_id IN (SELECT id FROM temp.del);
    `);
    db.prepare("DELETE FROM message_folder WHERE folder_id IN (SELECT id FROM folder WHERE source_id = ?)").run(id);
    db.prepare("DELETE FROM folder_thread WHERE folder_id IN (SELECT id FROM folder WHERE source_id = ?)").run(id);
    db.prepare("DELETE FROM folder WHERE source_id = ?").run(id);
    db.prepare("DELETE FROM index_error WHERE source_id = ?").run(id);
    db.prepare("DELETE FROM message WHERE source_id = ?").run(id);
    // Copies in other sources that deferred to a message just removed: promote the oldest.
    db.exec(`
      CREATE TEMP TABLE canon AS
        SELECT message_id, MIN(id) AS cid FROM message WHERE dup_of IN (SELECT id FROM temp.del) GROUP BY message_id;
      UPDATE message SET dup_of = (
        SELECT CASE WHEN c.cid = message.id THEN NULL ELSE c.cid END FROM temp.canon c WHERE c.message_id = message.message_id
      ) WHERE dup_of IN (SELECT id FROM temp.del);
      UPDATE attachment SET hidden = inline WHERE message_id IN (SELECT cid FROM temp.canon);
      DELETE FROM thread WHERE id NOT IN (SELECT DISTINCT thread_id FROM message);
      DELETE FROM sender;
      INSERT INTO sender(addr, name, domain, count, first_date, last_date)
        SELECT from_addr, MAX(from_name), CASE WHEN instr(from_addr, '@') > 0 THEN substr(from_addr, instr(from_addr, '@') + 1) ELSE '' END,
               COUNT(*), MIN(date), MAX(date)
        FROM message WHERE dup_of IS NULL AND from_addr <> '' GROUP BY from_addr;
      DROP TABLE temp.del; DROP TABLE temp.canon;
    `);
    scheduleContactsRebuild(db);
    this.totalKey = "";
  }

  removeSource(id: number): void {
    this.db.transaction(() => {
      this.deleteSourceData(id);
      this.db.prepare("DELETE FROM source WHERE id = ?").run(id);
    })();
  }

  reindexSource(id: number): void {
    const src = this.db.prepare("SELECT path, kind FROM source WHERE id = ?").get(id) as { path: string; kind: string } | undefined;
    if (!src) return;
    const st = fs.statSync(src.path);
    this.db.transaction(() => {
      this.deleteSourceData(id);
      this.db
        .prepare("UPDATE source SET state = 'pending', resume_offset = 0, message_count = 0, error_count = 0, last_error = NULL, size = ?, mtime = ? WHERE id = ?")
        .run(src.kind === "dir" ? 0 : st.size, Math.floor(st.mtimeMs), id);
    })();
  }

  relocateSource(id: number, newPath: string): void {
    const full = path.resolve(newPath);
    fs.statSync(full);
    const clash = this.db.prepare("SELECT id FROM source WHERE path = ? AND id <> ?").get(full, id);
    if (clash) throw new Error("That file is already in the list.");
    this.db.prepare("UPDATE source SET path = ?, last_error = NULL WHERE id = ?").run(full, id);
  }

  setSourceState(id: number, state: string): void {
    this.db.prepare("UPDATE source SET state = ?, last_error = NULL WHERE id = ?").run(state, id);
  }

  // ------------------------------------------------------------ folders

  listFolders(): FolderRow[] {
    return this.db
      .prepare(
        `SELECT id, source_id AS sourceId, parent_id AS parentId, name, full_name AS fullName, kind, sort, count
         FROM folder ORDER BY source_id, sort, full_name COLLATE NOCASE`,
      )
      .all() as FolderRow[];
  }

  // ------------------------------------------------------------ listing and search

  private build(q: ListQuery): { from: string; where: string[]; params: (string | number)[]; parsed: ParsedQuery; folderId: number | null } {
    const parsed = parseQuery(q.search);
    const where: string[] = [];
    const params: (string | number)[] = [];
    let from = "message m";
    if (parsed.match) {
      from = "message_fts JOIN message m ON m.id = message_fts.rowid";
      where.push("message_fts MATCH ?");
      params.push(parsed.match);
    }
    for (const ex of parsed.exclude) {
      where.push("m.id NOT IN (SELECT rowid FROM message_fts WHERE message_fts MATCH ?)");
      params.push(ex);
    }
    where.push(...parsed.where);
    params.push(...parsed.params);
    let folderId: number | null = null;
    if (q.scope.kind === "folder") folderId = q.scope.id;
    else if (q.scope.kind === "source") {
      if (parsed.empty) {
        folderId = (this.db.prepare("SELECT id FROM folder WHERE source_id = ? AND kind = 'all'").pluck().get(q.scope.id) as number | undefined) ?? -1;
      } else {
        where.push("m.source_id = ?");
        params.push(q.scope.id);
      }
    } else where.push("m.dup_of IS NULL");
    if (folderId !== null && !parsed.empty) {
      where.push("EXISTS (SELECT 1 FROM message_folder mf WHERE mf.message_id = m.id AND mf.folder_id = ?)");
      params.push(folderId);
    }
    return { from, where, params, parsed, folderId };
  }

  list(q: ListQuery): ListResult {
    const dir = q.dir === "asc" ? "ASC" : "DESC";
    try {
      const b = this.build(q);
      // Browsing a folder: page straight off the folder's own date-ordered index.
      if (b.parsed.empty && b.folderId !== null) {
        const fid = b.folderId;
        if (q.threaded) {
          const total = this.db.prepare("SELECT COUNT(*) FROM folder_thread WHERE folder_id = ?").pluck().get(fid) as number;
          const order = q.sort === "date" ? `ft.last_date ${dir}, ft.thread_id ${dir}` : `${SORT[q.sort]} ${dir}, m.id ${dir}`;
          const rows = this.db
            .prepare(
              `SELECT ${COLS}, ft.count AS threadCount FROM folder_thread ft JOIN message m ON m.id = ft.last_message_id
               WHERE ft.folder_id = ? ORDER BY ${order} LIMIT ? OFFSET ?`,
            )
            .all(fid, q.limit, q.offset);
          return { total, rows: rows.map(toRow), terms: [], error: null };
        }
        const total = (this.db.prepare("SELECT count FROM folder WHERE id = ?").pluck().get(fid) as number | undefined) ?? 0;
        const order = q.sort === "date" ? `mf.date ${dir}, mf.message_id ${dir}` : `${SORT[q.sort]} ${dir}, m.id ${dir}`;
        const rows = this.db
          .prepare(`SELECT ${COLS} FROM message_folder mf JOIN message m ON m.id = mf.message_id WHERE mf.folder_id = ? ORDER BY ${order} LIMIT ? OFFSET ?`)
          .all(fid, q.limit, q.offset);
        return { total, rows: rows.map(toRow), terms: [], error: null };
      }

      const whereSql = b.where.length ? "WHERE " + b.where.join(" AND ") : "";
      const key = JSON.stringify([q.scope, q.search]);
      if (key !== this.totalKey || q.offset === 0) {
        this.totalValue = this.db.prepare(`SELECT COUNT(*) FROM ${b.from} ${whereSql}`).pluck().get(...b.params) as number;
        this.totalKey = key;
      }
      const match = b.parsed.match ? ", snippet(message_fts, 1, char(2), char(3), '…', 16) AS match" : "";
      const nulls = q.sort === "date" ? (dir === "DESC" ? " NULLS LAST" : " NULLS FIRST") : "";
      const rows = this.db
        .prepare(`SELECT ${COLS}${match} FROM ${b.from} ${whereSql} ORDER BY ${SORT[q.sort]} ${dir}${nulls}, m.id ${dir} LIMIT ? OFFSET ?`)
        .all(...b.params, q.limit, q.offset);
      return { total: this.totalValue, rows: rows.map(toRow), terms: b.parsed.terms, error: null };
    } catch (e) {
      return { total: 0, rows: [], terms: [], error: String((e as Error).message ?? e) };
    }
  }

  /** Message ids for an export: an explicit selection, or everything a query matches. */
  resolveIds(target: ExportTarget, cap = 250_000): number[] {
    if ("ids" in target) return target.ids;
    const q = target.query;
    const b = this.build(q);
    if (b.parsed.empty && b.folderId !== null) {
      return this.db.prepare("SELECT message_id FROM message_folder WHERE folder_id = ? ORDER BY date DESC LIMIT ?").pluck().all(b.folderId, cap) as number[];
    }
    const whereSql = b.where.length ? "WHERE " + b.where.join(" AND ") : "";
    return this.db.prepare(`SELECT m.id FROM ${b.from} ${whereSql} ORDER BY m.date DESC LIMIT ?`).pluck().all(...b.params, cap) as number[];
  }

  getThread(threadId: number): MessageRow[] {
    const rows = this.db
      .prepare(`SELECT ${COLS} FROM message m WHERE m.thread_id = ? AND m.dup_of IS NULL ORDER BY m.date ASC, m.id ASC LIMIT 1000`)
      .all(threadId);
    return rows.map(toRow);
  }

  // ------------------------------------------------------------ one message

  /** The message's own bytes, read from its source file, envelope removed. */
  readBody(id: number): Buffer {
    const r = this.db
      .prepare("SELECT m.offset, m.length, m.file_path AS filePath, s.path, s.kind FROM message m JOIN source s ON s.id = m.source_id WHERE m.id = ?")
      .get(id) as { offset: number; length: number; filePath: string | null; path: string; kind: string } | undefined;
    if (!r) throw new Error("Message not found.");
    try {
      const raw = r.kind === "dir" ? fs.readFileSync(path.join(r.path, r.filePath ?? "")) : readRange(r.path, r.offset, r.length);
      return stripEnvelope(raw).body;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`The source file is missing: ${r.path}`);
      throw e;
    }
  }

  getMessage(id: number): MessageDetail {
    const row = this.db.prepare(`SELECT ${COLS} FROM message m WHERE m.id = ?`).get(id);
    if (!row) throw new Error("Message not found.");
    const d = render(this.readBody(id));
    const mid = this.db.prepare("SELECT message_id FROM message WHERE id = ?").pluck().get(id) as string;
    const copies = this.db
      .prepare("SELECT DISTINCT s.id AS sourceId, s.path FROM message m JOIN source s ON s.id = m.source_id WHERE m.message_id = ? ORDER BY s.id")
      .all(mid) as { sourceId: number; path: string }[];
    let labels = d.labels;
    if (!labels.length) {
      labels = this.db
        .prepare("SELECT f.full_name FROM message_folder mf JOIN folder f ON f.id = mf.folder_id WHERE mf.message_id = ? AND f.kind <> 'all'")
        .pluck()
        .all(id) as string[];
    }
    return {
      row: toRow(row),
      subject: d.subject,
      from: d.from,
      to: d.to,
      cc: d.cc,
      bcc: d.bcc,
      replyTo: d.replyTo,
      dateRaw: d.dateRaw,
      labels,
      html: d.html,
      text: d.text,
      hasRemoteContent: d.hasRemoteContent,
      attachments: d.attachments,
      tags: this.db.prepare("SELECT tag_id FROM message_tag WHERE message_id = ?").pluck().all(id) as number[],
      copies: copies.map((c) => ({ sourceId: c.sourceId, sourceName: path.basename(c.path) })),
    };
  }

  getRaw(id: number): { text: string; truncated: boolean } {
    return rawText(this.readBody(id));
  }

  saveAttachment(messageId: number, partPath: string, dest: string): number {
    const data = extractPart(this.readBody(messageId), partPath);
    if (!data) throw new Error("Attachment not found in the message.");
    fs.writeFileSync(dest, data);
    return data.length;
  }

  saveAllAttachments(messageId: number, dir: string): number {
    const body = this.readBody(messageId);
    let n = 0;
    for (const a of render(body).attachments) {
      if (a.inline) continue;
      const data = extractPart(body, a.path);
      if (!data) continue;
      fs.writeFileSync(uniquePath(dir, safeFileName(a.filename, "attachment")), data);
      n++;
    }
    return n;
  }

  // ------------------------------------------------------------ attachments, senders, errors

  listAttachments(q: AttachmentQuery): Paged<AttachmentRow> {
    const where = ["a.hidden = 0"];
    const params: (string | number)[] = [];
    if (q.search.trim()) {
      where.push("a.filename LIKE ? ESCAPE '\\'");
      params.push(like(q.search.trim()));
    }
    if (q.kind && KIND_SQL[q.kind]) where.push(KIND_SQL[q.kind]);
    if (q.minSize > 0) {
      where.push("a.size >= ?");
      params.push(q.minSize);
    }
    const dir = q.dir === "asc" ? "ASC" : "DESC";
    const order = { date: "a.date", name: "a.filename COLLATE NOCASE", size: "a.size", type: "a.ext" }[q.sort] ?? "a.date";
    const w = where.join(" AND ");
    const total = this.db.prepare(`SELECT COUNT(*) FROM attachment a WHERE ${w}`).pluck().get(...params) as number;
    const rows = this.db
      .prepare(
        `SELECT a.id, a.message_id AS messageId, a.filename, a.mime, a.size, a.part_path AS partPath, m.date,
                m.from_name AS fromName, m.from_addr AS fromAddr, m.subject
         FROM attachment a JOIN message m ON m.id = a.message_id WHERE ${w} ORDER BY ${order} ${dir}, a.id ${dir} LIMIT ? OFFSET ?`,
      )
      .all(...params, q.limit, q.offset) as AttachmentRow[];
    return { total, rows };
  }

  listSenders(q: SenderQuery): Paged<SenderRow> {
    const dir = q.dir === "asc" ? "ASC" : "DESC";
    const s = q.search.trim();
    if (q.mode === "domain") {
      const where = s ? "WHERE domain LIKE ? ESCAPE '\\'" : "";
      const p = s ? [like(s)] : [];
      const order = { count: "count", name: "key COLLATE NOCASE", last: "lastDate" }[q.sort] ?? "count";
      const total = this.db.prepare(`SELECT COUNT(DISTINCT domain) FROM sender ${where}`).pluck().get(...p) as number;
      const rows = this.db
        .prepare(
          `SELECT domain AS key, '' AS name, SUM(count) AS count, MIN(first_date) AS firstDate, MAX(last_date) AS lastDate
           FROM sender ${where} GROUP BY domain ORDER BY ${order} ${dir}, key LIMIT ? OFFSET ?`,
        )
        .all(...p, q.limit, q.offset) as SenderRow[];
      return { total, rows };
    }
    const where = s ? "WHERE addr LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\'" : "";
    const p = s ? [like(s), like(s)] : [];
    const order = { count: "count", name: "(CASE WHEN name = '' THEN addr ELSE name END) COLLATE NOCASE", last: "last_date" }[q.sort] ?? "count";
    const total = this.db.prepare(`SELECT COUNT(*) FROM sender ${where}`).pluck().get(...p) as number;
    const rows = this.db
      .prepare(
        `SELECT addr AS key, name, count, first_date AS firstDate, last_date AS lastDate FROM sender ${where}
         ORDER BY ${order} ${dir}, addr LIMIT ? OFFSET ?`,
      )
      .all(...p, q.limit, q.offset) as SenderRow[];
    return { total, rows };
  }

  listErrors(offset: number, limit: number): Paged<ErrorRow> {
    const total = this.db.prepare("SELECT COUNT(*) FROM index_error").pluck().get() as number;
    const rows = (
      this.db
        .prepare(
          `SELECT e.id, e.source_id AS sourceId, s.path, e.offset, e.file_path AS filePath, e.reason
           FROM index_error e JOIN source s ON s.id = e.source_id ORDER BY e.id LIMIT ? OFFSET ?`,
        )
        .all(limit, offset) as any[]
    ).map(({ path: p, ...r }) => ({ ...r, sourceName: path.basename(p) }));
    return { total, rows };
  }

  /** The bytes at a logged failure, so a message that would not parse can still be looked at. */
  rawAt(errorId: number, limit = 64 * 1024): string {
    const e = this.db
      .prepare("SELECT e.offset, e.file_path AS filePath, s.path, s.kind FROM index_error e JOIN source s ON s.id = e.source_id WHERE e.id = ?")
      .get(errorId) as { offset: number; filePath: string | null; path: string; kind: string } | undefined;
    if (!e) return "";
    const file = e.kind === "dir" ? path.join(e.path, e.filePath ?? "") : e.path;
    const size = fs.statSync(file).size;
    const start = e.kind === "dir" ? 0 : e.offset;
    return rawText(readRange(file, start, Math.max(0, Math.min(limit, size - start)))).text;
  }

  // ------------------------------------------------------------ contacts

  private contactWhere(q: Partial<ContactQuery>): { where: string; params: (string | number)[] } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    const s = (q.search ?? "").trim();
    if (s) {
      where.push("(c.addr LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR c.company LIKE ? ESCAPE '\\' OR a.company LIKE ? ESCAPE '\\' OR c.title LIKE ? ESCAPE '\\' OR a.title LIKE ? ESCAPE '\\')");
      params.push(...Array(6).fill(like(s)));
    }
    if (q.domain) {
      where.push("c.domain = ?");
      params.push(q.domain.toLowerCase().replace(/^@/, ""));
    }
    if (q.filter === "written") where.push("c.to_count > 0 AND c.automated = 0");
    else if (q.filter === "phone") where.push("(c.phones <> '[]' OR (a.phones IS NOT NULL AND a.phones <> '[]'))");
    else if (q.filter !== "all") where.push("c.automated = 0");
    return { where: where.length ? "WHERE " + where.join(" AND ") : "", params };
  }

  listContacts(q: ContactQuery): Paged<ContactRow> {
    const { where, params } = this.contactWhere(q);
    const dir = q.dir === "asc" ? "ASC" : "DESC";
    const order =
      {
        name: "(CASE WHEN COALESCE(NULLIF(a.name, ''), c.name) = '' THEN c.addr ELSE COALESCE(NULLIF(a.name, ''), c.name) END) COLLATE NOCASE",
        company: "COALESCE(NULLIF(a.company, ''), NULLIF(c.company, ''), c.domain) COLLATE NOCASE",
        messages: "(c.from_count + c.to_count)",
        last: "c.last_date",
      }[q.sort] ?? "(c.from_count + c.to_count)";
    const from = "contact c LEFT JOIN contact_ai a ON a.addr = c.addr";
    const total = this.db.prepare(`SELECT COUNT(*) FROM ${from} ${where}`).pluck().get(...params) as number;
    const rows = this.db
      .prepare(`SELECT c.*, a.name AS ai_name, a.title AS ai_title, a.company AS ai_company, a.phones AS ai_phones, a.message_id AS ai_message_id, a.date AS ai_date
                FROM ${from} ${where} ORDER BY ${order} ${dir}, c.addr LIMIT ? OFFSET ?`)
      .all(...params, q.limit, q.offset) as any[];
    return { total, rows: rows.map(contactRow) };
  }

  contactsCsv(q: Partial<ContactQuery>): string {
    const all = this.listContacts({ search: "", filter: "people", sort: "messages", dir: "desc", ...q, offset: 0, limit: 1_000_000 } as ContactQuery).rows;
    const cell = (v: string | number | null) => {
      const s = v === null ? "" : String(v);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const day = (t: number | null) => (t ? new Date(t).toISOString().slice(0, 10) : "");
    const lines = [["Name", "Email", "Company", "Title", "Phones", "Websites", "Sent you", "You sent", "First", "Last", "Details from"].join(",")];
    for (const c of all) {
      lines.push([c.name, c.addr, c.company, c.title, c.phones.join("; "), c.websites.join("; "), c.fromCount, c.toCount, day(c.firstDate), day(c.lastDate), day(c.detailsDate)].map(cell).join(","));
    }
    return "\uFEFF" + lines.join("\r\n") + "\r\n";
  }

  contactsStatus(): { total: number; building: boolean } {
    const total = this.db.prepare("SELECT COUNT(*) FROM contact").pluck().get() as number;
    const upto = this.db.prepare("SELECT value FROM setting WHERE key = 'contacts_upto'").pluck().get() as string | undefined;
    return { total, building: Number(upto ?? -1) >= 0 };
  }

  // ------------------------------------------------------------ for the AI tools

  /** Counts for a search, optionally grouped. */
  aggregate(search: string, groupBy: "" | "sender" | "domain" | "year" | "month" | "label", limit = 50): { total: number; groups: { key: string; count: number }[] } {
    const b = this.build({ scope: { kind: "all" }, search, sort: "date", dir: "desc", threaded: false, offset: 0, limit: 1 });
    const whereSql = b.where.length ? "WHERE " + b.where.join(" AND ") : "";
    const total = this.db.prepare(`SELECT COUNT(*) FROM ${b.from} ${whereSql}`).pluck().get(...b.params) as number;
    if (!groupBy) return { total, groups: [] };
    const key = {
      sender: "m.from_addr",
      domain: "lower(substr(m.from_addr, instr(m.from_addr, '@') + 1))",
      year: "strftime('%Y', m.date / 1000, 'unixepoch')",
      month: "strftime('%Y-%m', m.date / 1000, 'unixepoch')",
      label: "f.full_name",
    }[groupBy];
    const join = groupBy === "label" ? " JOIN message_folder mf ON mf.message_id = m.id JOIN folder f ON f.id = mf.folder_id AND f.kind <> 'all'" : "";
    const order = groupBy === "year" || groupBy === "month" ? "key DESC" : "count DESC";
    const groups = this.db
      .prepare(`SELECT ${key} AS key, COUNT(*) AS count FROM ${b.from}${join} ${whereSql} GROUP BY key ORDER BY ${order} LIMIT ?`)
      .all(...b.params, limit) as { key: string; count: number }[];
    return { total, groups: groups.map((g) => ({ key: g.key ?? "(none)", count: g.count })) };
  }

  /** Ids matching a search after a cursor, in id order, duplicates left out. For scans. */
  scanIds(search: string, afterId: number, limit: number): number[] {
    const b = this.build({ scope: { kind: "all" }, search, sort: "date", dir: "desc", threaded: false, offset: 0, limit: 1 });
    const where = [...b.where, "m.id > ?"];
    return this.db.prepare(`SELECT m.id FROM ${b.from} WHERE ${where.join(" AND ")} ORDER BY m.id LIMIT ?`).pluck().all(...b.params, afterId, limit) as number[];
  }

  scanCount(search: string): number {
    return this.aggregate(search, "").total;
  }

  /** Indexed text of messages for a scan: headers and body, from the index rather than the mbox. */
  scanTexts(ids: number[], maxChars: number): { id: number; date: number | null; from: string; to: string; subject: string; text: string }[] {
    const st = this.db.prepare(
      `SELECT m.id, m.date, m.from_name AS fromName, m.from_addr AS fromAddr, m.to_text AS toText, m.subject, f.body
       FROM message m LEFT JOIN message_fts f ON f.rowid = m.id WHERE m.id = ?`,
    );
    return ids.map((id) => {
      const r = st.get(id) as any;
      const from = r.fromName ? `${r.fromName} <${r.fromAddr}>` : r.fromAddr;
      return { id, date: r.date, from, to: String(r.toText).slice(0, 300), subject: r.subject, text: String(r.body ?? "").slice(0, maxChars) };
    });
  }

  /** People the owner has written to, with their latest messages, for AI enrichment. */
  enrichTargets(afterAddr: string, limit: number): { addr: string; name: string; messageIds: number[] }[] {
    const people = this.db
      .prepare("SELECT addr, name FROM contact WHERE to_count > 0 AND from_count > 0 AND automated = 0 AND addr > ? ORDER BY addr LIMIT ?")
      .all(afterAddr, limit) as { addr: string; name: string }[];
    const latest = this.db.prepare("SELECT id FROM message WHERE from_addr = ? COLLATE NOCASE AND dup_of IS NULL ORDER BY date DESC LIMIT 2").pluck();
    return people.map((p) => ({ ...p, messageIds: latest.all(p.addr) as number[] }));
  }

  enrichCount(): number {
    return this.db.prepare("SELECT COUNT(*) FROM contact WHERE to_count > 0 AND from_count > 0 AND automated = 0").pluck().get() as number;
  }

  // ------------------------------------------------------------ stars, tags, saved searches

  setStarred(ids: number[], on: boolean): void {
    const st = this.db.prepare("UPDATE message SET starred = ? WHERE id = ?");
    this.db.transaction(() => ids.forEach((id) => st.run(on ? 1 : 0, id)))();
  }

  listTags(): TagRow[] {
    return this.db
      .prepare("SELECT t.id, t.name, (SELECT COUNT(*) FROM message_tag mt WHERE mt.tag_id = t.id) AS count FROM tag t ORDER BY t.name COLLATE NOCASE")
      .all() as TagRow[];
  }

  createTag(name: string): number {
    const clean = name.trim();
    if (!clean) throw new Error("A tag needs a name.");
    this.db.prepare("INSERT OR IGNORE INTO tag(name) VALUES(?)").run(clean);
    return this.db.prepare("SELECT id FROM tag WHERE name = ?").pluck().get(clean) as number;
  }

  deleteTag(id: number): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM message_tag WHERE tag_id = ?").run(id);
      this.db.prepare("DELETE FROM tag WHERE id = ?").run(id);
    })();
  }

  setTag(ids: number[], tagId: number, on: boolean): void {
    const st = on
      ? this.db.prepare("INSERT OR IGNORE INTO message_tag(tag_id, message_id) VALUES(?, ?)")
      : this.db.prepare("DELETE FROM message_tag WHERE tag_id = ? AND message_id = ?");
    this.db.transaction(() => ids.forEach((id) => st.run(tagId, id)))();
  }

  listSavedSearches(): SavedSearch[] {
    return this.db.prepare("SELECT id, name, query FROM saved_search ORDER BY name COLLATE NOCASE").all() as SavedSearch[];
  }

  saveSearch(name: string, query: string): void {
    if (!name.trim() || !query.trim()) throw new Error("A saved search needs a name and a query.");
    this.db.prepare("INSERT INTO saved_search(name, query) VALUES(?, ?)").run(name.trim(), query.trim());
  }

  deleteSavedSearch(id: number): void {
    this.db.prepare("DELETE FROM saved_search WHERE id = ?").run(id);
  }

  // ------------------------------------------------------------ settings

  getSettings(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const r of this.db.prepare("SELECT key, value FROM setting").all() as { key: string; value: string }[]) out[r.key] = r.value;
    return out;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare("INSERT INTO setting(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  // ------------------------------------------------------------ export

  private exportName(id: number): string {
    const r = this.db.prepare("SELECT date, subject FROM message WHERE id = ?").get(id) as { date: number | null; subject: string };
    const d = r.date ? new Date(r.date) : null;
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}` : "undated";
    return safeFileName(`${stamp} ${r.subject || "(no subject)"}`.slice(0, 110), "message");
  }

  exportEml(ids: number[], dir: string, onProgress?: (done: number) => void): { written: number; failed: number } {
    let written = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        fs.writeFileSync(uniquePath(dir, this.exportName(id) + ".eml"), this.readBody(id));
        written++;
      } catch {
        failed++;
      }
      if ((written + failed) % 50 === 0) onProgress?.(written + failed);
    }
    return { written, failed };
  }

  exportMbox(ids: number[], file: string, onProgress?: (done: number) => void): { written: number; failed: number } {
    const fd = fs.openSync(file, "w");
    let written = 0;
    let failed = 0;
    const FROM = Buffer.from("\nFrom ", "latin1");
    try {
      for (const id of ids) {
        try {
          const body = this.readBody(id);
          const date = this.db.prepare("SELECT date FROM message WHERE id = ?").pluck().get(id) as number | null;
          const stamp = new Date(date ?? 0).toUTCString().replace(/^(\w{3}), (\d\d) (\w{3}) (\d{4}) (\S+) GMT$/, "$1 $3 $2 $5 +0000 $4");
          fs.writeSync(fd, `From ${id}@mboxviewer ${stamp}\n`);
          // Re-quote body lines that would otherwise read as a separator.
          let from = 0;
          let at = body.indexOf(FROM);
          while (at !== -1) {
            fs.writeSync(fd, body, from, at + 1 - from);
            fs.writeSync(fd, ">");
            from = at + 1;
            at = body.indexOf(FROM, from);
          }
          fs.writeSync(fd, body, from, body.length - from);
          fs.writeSync(fd, body.length && body[body.length - 1] === 0x0a ? "\n" : "\n\n");
          written++;
        } catch {
          failed++;
        }
        if ((written + failed) % 50 === 0) onProgress?.(written + failed);
      }
    } finally {
      fs.closeSync(fd);
    }
    return { written, failed };
  }

  exportFileName(id: number): string {
    return this.exportName(id);
  }
}

// ---------------------------------------------------------------- Apple Mail exports

const isAppleMbox = (dir: string) => /\.mbox$/i.test(dir) && fs.existsSync(path.join(dir, "mbox")) && fs.statSync(path.join(dir, "mbox")).isFile();

/**
 * Apple Mail exports each mailbox as a "Name.mbox" package holding a file called "mbox", and an
 * export of several mailboxes as a folder of them (nested for sub-mailboxes). Those are replaced
 * by the mbox files inside; anything else is passed through unchanged.
 */
export function expandMailboxPaths(paths: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number, found: string[]) => {
    if (depth > 8) return;
    if (isAppleMbox(dir)) found.push(path.join(dir, "mbox"));
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) if (e.isDirectory()) walk(path.join(dir, e.name), depth + 1, found);
  };
  for (const p of paths) {
    let dir = false;
    try {
      dir = fs.statSync(p).isDirectory();
    } catch {
      /* passed through; addSources reports it */
    }
    if (!dir) {
      out.push(p);
      continue;
    }
    const found: string[] = [];
    walk(path.resolve(p), 0, found);
    out.push(...(found.length ? found : [p]));
  }
  return out;
}

/** A source's display name: the file name, or the mailbox name for an Apple Mail export. */
export function sourceName(p: string): string {
  const base = path.basename(p);
  const parent = path.basename(path.dirname(p));
  return base === "mbox" && /\.mbox$/i.test(parent) ? parent.replace(/\.mbox$/i, "") : base;
}
