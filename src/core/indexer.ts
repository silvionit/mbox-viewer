import fs from "node:fs";
import path from "node:path";
import { ContactWriter } from "./contacts";
import type { DB } from "./db";
import { RawMessage, splitMbox } from "./mbox";
import { Summary, stripEnvelope, summarise } from "./message";
import type { Progress, SourceState } from "../shared/types";

/** Gmail state markers that are not places a message lives. "Starred" becomes the message's star,
 *  so Gmail's stars and the ones added here are one list rather than two. */
const STATE_LABELS = new Set(["opened", "unread", "archived", "starred"]);

const SYSTEM_ORDER: Record<string, number> = {
  inbox: 1, important: 3, sent: 4, drafts: 5, chat: 6, spam: 80, trash: 81,
};

export function folderSort(fullName: string): { kind: "system" | "label"; sort: number } {
  const k = fullName.toLowerCase();
  if (k in SYSTEM_ORDER) return { kind: "system", sort: SYSTEM_ORDER[k] };
  if (k.startsWith("category ")) return { kind: "system", sort: 10 };
  return { kind: "label", sort: 100 };
}

export function normaliseSubject(s: string): string {
  let out = s.toLowerCase();
  for (;;) {
    const next = out.replace(/^\s*(?:(?:re|fwd?|aw|sv|tr)(?:\[\d+\])?\s*:|\[[^\]]{1,40}\])\s*/i, "");
    if (next === out) break;
    out = next;
  }
  return out.trim();
}

export interface DirEntry {
  rel: string;
  folder: string;
}

/** Every message file under a Maildir or a folder of .eml files, in a stable order. */
export function listDirMessages(root: string): DirEntry[] {
  const out: DirEntry[] = [];
  const walk = (dir: string, rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const maildir = entries.some((e) => e.isDirectory() && e.name === "cur") && entries.some((e) => e.isDirectory() && (e.name === "new" || e.name === "tmp"));
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (maildir && e.name === "tmp") continue;
        walk(path.join(dir, e.name), childRel);
      } else if (e.isFile()) {
        const leaf = path.basename(dir);
        const inMaildir = leaf === "cur" || leaf === "new";
        if (!inMaildir && !e.name.toLowerCase().endsWith(".eml")) continue;
        let folder = inMaildir ? path.posix.dirname(rel) : rel;
        if (folder === ".") folder = "";
        // Maildir++ names subfolders ".Sent", ".Work.Clients".
        folder = folder
          .split("/")
          .map((p) => (p.startsWith(".") && p.length > 1 ? p.slice(1).replace(/\./g, "/") : p))
          .join("/");
        out.push({ rel: childRel, folder: folder || (inMaildir ? "Inbox" : "") });
      }
    }
  };
  walk(root, "");
  return out;
}

export interface IndexHooks {
  onProgress?: (p: Progress) => void;
  /** Checked between batches; return true to stop and leave the source resumable. */
  shouldStop?: () => boolean;
  /** Awaited between batches so the worker can receive messages. */
  yield?: () => Promise<void>;
  batchMessages?: number;
  batchBytes?: number;
  chunkSize?: number;
  maxMessageBytes?: number;
}

interface SourceRec {
  id: number;
  path: string;
  kind: string;
  size: number;
  resume_offset: number;
  message_count: number;
  error_count: number;
}

export class Indexer {
  private stmt: ReturnType<Indexer["prepare"]>;
  private folders = new Map<string, number>();
  private folderCounts = new Map<number, number>();
  private threads = new Map<string, number>();

  private contacts: ContactWriter;

  constructor(private db: DB) {
    this.stmt = this.prepare();
    this.contacts = new ContactWriter(db);
  }

  private prepare() {
    const db = this.db;
    return {
      dup: db.prepare("SELECT id, thread_id FROM message WHERE message_id = ? ORDER BY id LIMIT 1").raw(),
      threadByKey: db.prepare("SELECT id FROM thread WHERE key = ?").pluck(),
      threadBySubject: db.prepare("SELECT id FROM thread WHERE subject_norm = ? ORDER BY id DESC LIMIT 1").pluck(),
      threadOfMessage: db.prepare("SELECT thread_id FROM message WHERE message_id = ? LIMIT 1").pluck(),
      insertThread: db.prepare("INSERT INTO thread(key, subject_norm) VALUES(?, ?)"),
      insertMessage: db.prepare(
        `INSERT INTO message(source_id, offset, length, file_path, message_id, thread_id, date, from_name, from_addr,
           to_text, cc_text, subject, snippet, size, has_attach, unread, starred, dup_of)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ),
      insertFts: db.prepare("INSERT INTO message_fts(rowid, subject, body, sender, recipients, attachments) VALUES(?,?,?,?,?,?)"),
      insertAttachment: db.prepare(
        "INSERT INTO attachment(message_id, filename, ext, mime, size, part_path, inline, date, hidden) VALUES(?,?,?,?,?,?,?,?,?)",
      ),
      folderByName: db.prepare("SELECT id FROM folder WHERE source_id = ? AND full_name = ?").pluck(),
      insertFolder: db.prepare("INSERT INTO folder(source_id, parent_id, name, full_name, kind, sort) VALUES(?,?,?,?,?,?)"),
      insertMf: db.prepare("INSERT OR IGNORE INTO message_folder(folder_id, date, message_id) VALUES(?,?,?)"),
      upsertFt: db.prepare(
        `INSERT INTO folder_thread(folder_id, thread_id, last_date, count, last_message_id) VALUES(?,?,?,1,?)
         ON CONFLICT(folder_id, thread_id) DO UPDATE SET
           count = count + 1,
           last_message_id = CASE WHEN excluded.last_date >= last_date THEN excluded.last_message_id ELSE last_message_id END,
           last_date = max(last_date, excluded.last_date)`,
      ),
      bumpFolder: db.prepare("UPDATE folder SET count = count + ? WHERE id = ?"),
      upsertSender: db.prepare(
        `INSERT INTO sender(addr, name, domain, count, first_date, last_date) VALUES(?,?,?,1,?,?)
         ON CONFLICT(addr) DO UPDATE SET
           count = count + 1,
           name = CASE WHEN name = '' THEN excluded.name ELSE name END,
           first_date = CASE WHEN excluded.first_date IS NULL THEN first_date
                             WHEN first_date IS NULL OR excluded.first_date < first_date THEN excluded.first_date ELSE first_date END,
           last_date  = CASE WHEN excluded.last_date IS NULL THEN last_date
                             WHEN last_date IS NULL OR excluded.last_date > last_date THEN excluded.last_date ELSE last_date END`,
      ),
      insertError: db.prepare("INSERT INTO index_error(source_id, offset, file_path, reason) VALUES(?,?,?,?)"),
      checkpoint: db.prepare(
        "UPDATE source SET resume_offset = ?, message_count = message_count + ?, error_count = error_count + ?, state = ? WHERE id = ?",
      ),
      setState: db.prepare("UPDATE source SET state = ?, last_error = ? WHERE id = ?"),
    };
  }

  private folderId(sourceId: number, fullName: string, kind?: string, sort?: number): number {
    const cacheKey = `${sourceId}\u0000${fullName}`;
    let id = this.folders.get(cacheKey);
    if (id !== undefined) return id;
    id = this.stmt.folderByName.get(sourceId, fullName) as number | undefined;
    if (id === undefined) {
      let parentId: number | null = null;
      let name = fullName;
      const slash = fullName.lastIndexOf("/");
      if (kind !== "all" && slash > 0 && slash < fullName.length - 1) {
        parentId = this.folderId(sourceId, fullName.slice(0, slash), kind === "dir" ? "dir" : undefined);
        name = fullName.slice(slash + 1);
      }
      const auto = folderSort(fullName);
      id = Number(this.stmt.insertFolder.run(sourceId, parentId, name, fullName, kind ?? auto.kind, sort ?? auto.sort).lastInsertRowid);
    }
    this.folders.set(cacheKey, id);
    return id;
  }

  private threadId(s: Summary, existing: number | undefined): number {
    if (existing !== undefined) return existing;
    const norm = normaliseSubject(s.subject);
    const byKey = (key: string): number => {
      let id = this.threads.get(key);
      if (id !== undefined) return id;
      id = this.stmt.threadByKey.get(key) as number | undefined;
      if (id === undefined) id = Number(this.stmt.insertThread.run(key, norm).lastInsertRowid);
      if (this.threads.size > 200_000) this.threads.clear();
      this.threads.set(key, id);
      return id;
    };
    if (s.gmailThread) return byKey("g:" + s.gmailThread);
    const refs = [s.inReplyTo, ...s.references.slice(-8).reverse()].filter(Boolean);
    for (const ref of refs) {
      const t = this.stmt.threadOfMessage.get(ref) as number | undefined;
      if (t !== undefined) return t;
    }
    // A reply whose parent is not in the archive: join the newest thread with the same subject.
    if (norm && norm !== s.subject.toLowerCase().trim()) {
      const t = this.stmt.threadBySubject.get(norm) as number | undefined;
      if (t !== undefined) return t;
    }
    return byKey("m:" + s.messageId);
  }

  private store(src: SourceRec, offset: number, length: number, filePath: string | null, s: Summary, dirFolder: string | null): number[] {
    const st = this.stmt;
    const dup = st.dup.get(s.messageId) as [number, number] | undefined;
    const threadId = this.threadId(s, dup?.[1]);
    const labels = s.labels ?? [];
    const lower = labels.map((l) => l.toLowerCase());
    const unread = lower.includes("unread") ? 1 : 0;
    const visible = s.attachments.filter((a) => !a.inline);
    const id = Number(
      st.insertMessage.run(
        src.id, offset, length, filePath, s.messageId, threadId, s.date, s.from.name, s.from.address,
        s.to, s.cc, s.subject, s.snippet, length, visible.length ? 1 : 0, unread, lower.includes("starred") ? 1 : 0, dup ? dup[0] : null,
      ).lastInsertRowid,
    );
    st.insertFts.run(
      id,
      s.subject,
      s.text,
      `${s.from.name} ${s.from.address}`.trim(),
      `${s.to} ${s.cc}`.trim(),
      s.attachments.filter((a) => !a.inline).map((a) => a.filename).join(" "),
    );
    const sortDate = s.date ?? 0;
    for (const a of s.attachments) {
      const dot = a.filename.lastIndexOf(".");
      const ext = dot > 0 ? a.filename.slice(dot + 1).toLowerCase().slice(0, 12) : "";
      st.insertAttachment.run(id, a.filename, ext, a.mime, a.size, a.path, a.inline ? 1 : 0, sortDate, a.inline || dup ? 1 : 0);
    }

    const target = new Set<number>();
    const hiddenFromAll = lower.includes("spam") || lower.includes("trash");
    if (!hiddenFromAll) target.add(this.folderId(src.id, "", "all", 0));
    for (const label of labels) {
      const k = label.toLowerCase();
      if (STATE_LABELS.has(k) || k.startsWith("imap_") || !label) continue;
      target.add(this.folderId(src.id, label));
    }
    if (dirFolder) target.add(this.folderId(src.id, dirFolder, "dir", 100));
    for (const fid of target) {
      st.insertMf.run(fid, sortDate, id);
      st.upsertFt.run(fid, threadId, sortDate, id);
    }

    if (!dup && s.from.address) {
      const at = s.from.address.lastIndexOf("@");
      st.upsertSender.run(s.from.address, s.from.name, at === -1 ? "" : s.from.address.slice(at + 1), s.date, s.date);
    }
    if (!dup) this.contacts.add(id, s.date, s.from, s.to, s.cc, s.text);
    return [...target];
  }

  private flushCounts(): void {
    for (const [fid, n] of this.folderCounts) this.stmt.bumpFolder.run(n, fid);
    this.folderCounts.clear();
  }

  /** Indexes one source from its resume point. Returns the state it was left in. */
  async run(sourceId: number, hooks: IndexHooks = {}): Promise<SourceState> {
    const db = this.db;
    const src = db.prepare("SELECT id, path, kind, size, resume_offset, message_count, error_count FROM source WHERE id = ?").get(sourceId) as
      | SourceRec
      | undefined;
    if (!src) return "error";
    const batchMessages = hooks.batchMessages ?? 400;
    const batchBytes = hooks.batchBytes ?? 48 * 1024 * 1024;
    let messages = src.message_count;
    let errors = src.error_count;
    const startedAt = Date.now();
    const startedFrom = src.resume_offset;
    let total = src.size;

    const report = (state: SourceState, done: number) => {
      const secs = (Date.now() - startedAt) / 1000;
      hooks.onProgress?.({ sourceId, state, done, total, messages, errors, rate: secs > 0.5 ? (done - startedFrom) / secs : 0 });
    };
    const fail = (reason: string): SourceState => {
      this.stmt.setState.run("error", reason, sourceId);
      report("error", src.resume_offset);
      return "error";
    };

    type Item = { offset: number; length: number; filePath: string | null; data: Buffer; truncated: boolean; folder: string | null };
    // Nested, so it is a savepoint: a message that fails halfway leaves no partial rows behind.
    const one = db.transaction((it: Item, s: Summary) => this.store(src, it.offset, it.length, it.filePath, s, it.folder));
    const commit = db.transaction((items: Item[], resume: number, state: SourceState) => {
      let added = 0;
      let failed = 0;
      for (const it of items) {
        try {
          const { body, fromLine } = stripEnvelope(it.data);
          const s = summarise(body, fromLine);
          let fids: number[];
          try {
            fids = one(it, s);
          } catch (e) {
            // Ids cached during the rolled-back attempt may no longer exist.
            this.folders.clear();
            this.threads.clear();
            throw e;
          }
          for (const fid of fids) this.folderCounts.set(fid, (this.folderCounts.get(fid) ?? 0) + 1);
          added++;
          if (it.truncated) {
            this.stmt.insertError.run(sourceId, it.offset, it.filePath, "Message too large to read in full; only its headers were indexed");
            failed++;
          } else if (s.date === null) {
            this.stmt.insertError.run(sourceId, it.offset, it.filePath, "No usable date; sorted last");
            failed++;
          }
        } catch (e) {
          this.stmt.insertError.run(sourceId, it.offset, it.filePath, String((e as Error).message ?? e).slice(0, 500));
          failed++;
        }
      }
      this.flushCounts();
      this.stmt.checkpoint.run(resume, added, failed, state, sourceId);
      messages += added;
      errors += failed;
    });

    this.stmt.setState.run("indexing", null, sourceId);
    report("indexing", src.resume_offset);

    let batch: Item[] = [];
    let bytes = 0;
    let stopped = false;
    const flush = async (resume: number, final: boolean): Promise<void> => {
      const state: SourceState = final ? "done" : "indexing";
      commit(batch, resume, state);
      batch = [];
      bytes = 0;
      report(state, resume);
      if (!final) {
        await hooks.yield?.();
        if (hooks.shouldStop?.()) stopped = true;
      }
    };

    try {
      if (src.kind === "dir") {
        if (!fs.existsSync(src.path)) return fail("Folder not found");
        const files = listDirMessages(src.path);
        total = files.length;
        db.prepare("UPDATE source SET size = ? WHERE id = ?").run(total, sourceId);
        for (let i = src.resume_offset; i < files.length && !stopped; i++) {
          const f = files[i];
          let data: Buffer;
          try {
            data = fs.readFileSync(path.join(src.path, f.rel));
          } catch (e) {
            this.stmt.insertError.run(sourceId, 0, f.rel, String((e as Error).message));
            errors++;
            continue;
          }
          batch.push({ offset: 0, length: data.length, filePath: f.rel, data, truncated: false, folder: f.folder || null });
          bytes += data.length;
          if (batch.length >= batchMessages || bytes >= batchBytes) await flush(i + 1, false);
        }
        if (!stopped) await flush(files.length, true);
      } else {
        let fd: number;
        try {
          fd = fs.openSync(src.path, "r");
        } catch {
          return fail("File not found");
        }
        try {
          const size = fs.fstatSync(fd).size;
          total = size;
          const it = splitMbox(fd, size, src.resume_offset, { chunkSize: hooks.chunkSize, maxMessageBytes: hooks.maxMessageBytes });
          let m: IteratorResult<RawMessage>;
          let end = src.resume_offset;
          while (!stopped && !(m = it.next()).done) {
            const msg = m.value;
            // The splitter reuses nothing, but a batch outlives the read buffer it points into.
            batch.push({ offset: msg.offset, length: msg.length, filePath: null, data: msg.data, truncated: msg.truncated, folder: null });
            bytes += msg.data.length;
            end = msg.offset + msg.length;
            if (batch.length >= batchMessages || bytes >= batchBytes) await flush(end, false);
          }
          if (!stopped) await flush(size, true);
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch (e) {
      return fail(String((e as Error).message ?? e).slice(0, 500));
    }

    if (stopped) {
      this.stmt.setState.run("paused", null, sourceId);
      const at = (db.prepare("SELECT resume_offset FROM source WHERE id = ?").pluck().get(sourceId) as number) ?? 0;
      report("paused", at);
      return "paused";
    }
    return "done";
  }
}
