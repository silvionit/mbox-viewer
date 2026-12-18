import Database from "better-sqlite3-multiple-ciphers";

export type DB = Database.Database;

export const SCHEMA_VERSION = 2;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS source (
  id            INTEGER PRIMARY KEY,
  path          TEXT NOT NULL UNIQUE,
  kind          TEXT NOT NULL,            -- mbox | dir
  size          INTEGER NOT NULL DEFAULT 0,
  mtime         INTEGER NOT NULL DEFAULT 0,
  state         TEXT NOT NULL DEFAULT 'pending',  -- pending | indexing | paused | done | error
  resume_offset INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  error_count   INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  added_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS thread (
  id           INTEGER PRIMARY KEY,
  key          TEXT NOT NULL UNIQUE,
  subject_norm TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS thread_subject ON thread(subject_norm);

CREATE TABLE IF NOT EXISTS message (
  id         INTEGER PRIMARY KEY,
  source_id  INTEGER NOT NULL,
  offset     INTEGER NOT NULL,           -- 64-bit: byte position in the mbox
  length     INTEGER NOT NULL,
  file_path  TEXT,                       -- dir sources: path relative to the source root
  message_id TEXT NOT NULL,
  thread_id  INTEGER NOT NULL,
  date       INTEGER,                    -- epoch ms; NULL when no usable date exists
  from_name  TEXT NOT NULL DEFAULT '',
  from_addr  TEXT NOT NULL DEFAULT '',
  to_text    TEXT NOT NULL DEFAULT '',
  cc_text    TEXT NOT NULL DEFAULT '',
  subject    TEXT NOT NULL DEFAULT '',
  snippet    TEXT NOT NULL DEFAULT '',
  size       INTEGER NOT NULL DEFAULT 0,
  has_attach INTEGER NOT NULL DEFAULT 0,
  unread     INTEGER NOT NULL DEFAULT 0,
  starred    INTEGER NOT NULL DEFAULT 0,
  dup_of     INTEGER                     -- the first-indexed copy of the same Message-ID
);
CREATE INDEX IF NOT EXISTS message_mid ON message(message_id);
CREATE INDEX IF NOT EXISTS message_source ON message(source_id);
CREATE INDEX IF NOT EXISTS message_thread ON message(thread_id, date);
CREATE INDEX IF NOT EXISTS message_date ON message(date);
CREATE INDEX IF NOT EXISTS message_starred ON message(starred) WHERE starred = 1;
CREATE INDEX IF NOT EXISTS message_from ON message(from_addr COLLATE NOCASE, date);

CREATE TABLE IF NOT EXISTS folder (
  id        INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL,
  parent_id INTEGER,
  name      TEXT NOT NULL,
  full_name TEXT NOT NULL,
  kind      TEXT NOT NULL,               -- all | system | label | dir
  sort      INTEGER NOT NULL DEFAULT 100,
  count     INTEGER NOT NULL DEFAULT 0,
  UNIQUE(source_id, full_name)
);

-- The date is part of the key so a folder pages in date order straight off the index.
CREATE TABLE IF NOT EXISTS message_folder (
  folder_id  INTEGER NOT NULL,
  date       INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  PRIMARY KEY (folder_id, date, message_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS message_folder_msg ON message_folder(message_id);

CREATE TABLE IF NOT EXISTS folder_thread (
  folder_id       INTEGER NOT NULL,
  thread_id       INTEGER NOT NULL,
  last_date       INTEGER NOT NULL,
  count           INTEGER NOT NULL,
  last_message_id INTEGER NOT NULL,
  PRIMARY KEY (folder_id, thread_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS folder_thread_date ON folder_thread(folder_id, last_date);

CREATE TABLE IF NOT EXISTS attachment (
  id         INTEGER PRIMARY KEY,
  message_id INTEGER NOT NULL,
  filename   TEXT NOT NULL,
  ext        TEXT NOT NULL DEFAULT '',
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  part_path  TEXT NOT NULL,
  inline     INTEGER NOT NULL DEFAULT 0,
  date       INTEGER NOT NULL DEFAULT 0,
  hidden     INTEGER NOT NULL DEFAULT 0  -- inline image, or belongs to a duplicate message
);
CREATE INDEX IF NOT EXISTS attachment_msg ON attachment(message_id);
CREATE INDEX IF NOT EXISTS attachment_date ON attachment(hidden, date);
CREATE INDEX IF NOT EXISTS attachment_size ON attachment(hidden, size);

CREATE TABLE IF NOT EXISTS sender (
  addr       TEXT PRIMARY KEY,
  name       TEXT NOT NULL DEFAULT '',
  domain     TEXT NOT NULL DEFAULT '',
  count      INTEGER NOT NULL DEFAULT 0,
  first_date INTEGER,
  last_date  INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sender_domain ON sender(domain);
CREATE INDEX IF NOT EXISTS sender_count ON sender(count);

CREATE TABLE IF NOT EXISTS tag (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS message_tag (
  tag_id     INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  PRIMARY KEY (tag_id, message_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS message_tag_msg ON message_tag(message_id);

CREATE TABLE IF NOT EXISTS saved_search (
  id    INTEGER PRIMARY KEY,
  name  TEXT NOT NULL,
  query TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS index_error (
  id        INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL,
  offset    INTEGER NOT NULL,
  file_path TEXT,
  reason    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS index_error_source ON index_error(source_id);

CREATE TABLE IF NOT EXISTS setting (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

CREATE VIRTUAL TABLE IF NOT EXISTS message_fts USING fts5(
  subject, body, sender, recipients, attachments,
  tokenize = 'unicode61 remove_diacritics 2'
);

-- Every address seen as sender or recipient. Rebuilt from the index when sources change.
CREATE TABLE IF NOT EXISTS contact (
  addr           TEXT PRIMARY KEY,
  name           TEXT NOT NULL DEFAULT '',
  domain         TEXT NOT NULL DEFAULT '',
  from_count     INTEGER NOT NULL DEFAULT 0,
  to_count       INTEGER NOT NULL DEFAULT 0,
  first_date     INTEGER,
  last_date      INTEGER,
  automated      INTEGER NOT NULL DEFAULT 0,
  phones         TEXT NOT NULL DEFAULT '[]',
  websites       TEXT NOT NULL DEFAULT '[]',
  title          TEXT NOT NULL DEFAULT '',
  company        TEXT NOT NULL DEFAULT '',
  sig_message_id INTEGER,
  sig_date       INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS contact_domain ON contact(domain);
CREATE INDEX IF NOT EXISTS contact_last ON contact(last_date);

-- What AI enrichment found. Kept apart so a rebuild of contact does not lose it.
CREATE TABLE IF NOT EXISTS contact_ai (
  addr       TEXT PRIMARY KEY,
  name       TEXT NOT NULL DEFAULT '',
  title      TEXT NOT NULL DEFAULT '',
  company    TEXT NOT NULL DEFAULT '',
  phones     TEXT NOT NULL DEFAULT '[]',
  message_id INTEGER,
  date       INTEGER,
  at         INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS ai_chat (
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL DEFAULT '',
  provider    TEXT NOT NULL,
  model       TEXT NOT NULL DEFAULT '',
  cli_session TEXT,
  created     INTEGER NOT NULL,
  updated     INTEGER NOT NULL
);

-- role: user | assistant | step | file | job | error. data holds the provider's own message form.
CREATE TABLE IF NOT EXISTS ai_message (
  id      INTEGER PRIMARY KEY,
  chat_id INTEGER NOT NULL,
  role    TEXT NOT NULL,
  text    TEXT NOT NULL DEFAULT '',
  data    TEXT,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_message_chat ON ai_message(chat_id, id);
CREATE VIRTUAL TABLE IF NOT EXISTS ai_message_fts USING fts5(text, tokenize = 'unicode61 remove_diacritics 2');

-- state: waiting | running | paused | done | stopped | error
CREATE TABLE IF NOT EXISTS ai_job (
  id           INTEGER PRIMARY KEY,
  chat_id      INTEGER,
  kind         TEXT NOT NULL,             -- scan | enrich
  title        TEXT NOT NULL DEFAULT '',
  query        TEXT NOT NULL DEFAULT '',
  instruction  TEXT NOT NULL DEFAULT '',
  fields       TEXT NOT NULL DEFAULT '[]',
  provider     TEXT NOT NULL,
  model        TEXT NOT NULL DEFAULT '',
  state        TEXT NOT NULL,
  total        INTEGER NOT NULL DEFAULT 0,
  done         INTEGER NOT NULL DEFAULT 0,
  cursor       INTEGER NOT NULL DEFAULT 0,
  items        INTEGER NOT NULL DEFAULT 0,
  cost         REAL NOT NULL DEFAULT 0,
  cap          REAL NOT NULL DEFAULT 0,
  pause_reason TEXT,
  resume_at    INTEGER,
  batch        TEXT,
  error        TEXT,
  created      INTEGER NOT NULL,
  updated      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_job_item (
  id         INTEGER PRIMARY KEY,
  job_id     INTEGER NOT NULL,
  message_id INTEGER,
  data       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_job_item_job ON ai_job_item(job_id, id);
`;

/** First open after contacts were added: build them from what is already indexed. */
function initContacts(db: DB): void {
  const done = db.prepare("SELECT value FROM setting WHERE key = 'contacts_init'").pluck().get();
  if (done) return;
  const max = (db.prepare("SELECT COALESCE(MAX(id), 0) FROM message").pluck().get() as number) ?? 0;
  const set = db.prepare("INSERT INTO setting(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  db.transaction(() => {
    set.run("contacts_upto", max > 0 ? String(max) : "-1");
    set.run("contacts_cursor", "0");
    set.run("contacts_init", "1");
  })();
}

export class WrongKeyError extends Error {
  constructor() {
    super("The index is encrypted and the passphrase is wrong or missing.");
    this.name = "WrongKeyError";
  }
}

function quote(s: string): string {
  return "'" + s.replace(/'/g, "''") + "'";
}

export function applyKey(db: DB, key: string): void {
  db.pragma("cipher='sqlcipher'");
  db.pragma(`key=${quote(key)}`);
}

export interface OpenOptions {
  key?: string;
  /** Megabytes of page cache. The indexer wants much more than a reader does. */
  cacheMb?: number;
  readonly?: boolean;
}

/** Opens the index, creating the schema on first use. Throws WrongKeyError for a bad passphrase. */
export function openDb(file: string, opts: OpenOptions = {}): DB {
  const db = new Database(file, { readonly: !!opts.readonly });
  try {
    if (opts.key) applyKey(db, opts.key);
    try {
      db.prepare("SELECT count(*) FROM sqlite_master").get();
    } catch (e) {
      const msg = String((e as Error).message);
      if (/not a database|file is encrypted/i.test(msg)) throw new WrongKeyError();
      throw e;
    }
    db.pragma("busy_timeout = 15000");
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("temp_store = MEMORY");
    db.pragma(`cache_size = -${(opts.cacheMb ?? 64) * 1024}`);
    if (!opts.readonly) {
      db.exec(SCHEMA);
      const v = db.prepare("SELECT value FROM setting WHERE key = 'schema_version'").get() as { value: string } | undefined;
      if (!v) db.prepare("INSERT INTO setting(key, value) VALUES('schema_version', ?)").run(String(SCHEMA_VERSION));
      else if (Number(v.value) < SCHEMA_VERSION) db.prepare("UPDATE setting SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION));
      initContacts(db);
    }
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

/** Encrypts, re-keys or decrypts (empty key) the index in place. No other connection may be open. */
export function rekey(db: DB, newKey: string): void {
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.pragma("journal_mode = DELETE");
  if (newKey) db.pragma("cipher='sqlcipher'");
  db.pragma(`rekey=${quote(newKey)}`);
  db.pragma("journal_mode = WAL");
}
