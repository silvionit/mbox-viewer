# Mbox Viewer — Project Specification

Status: scope finalised 2026-11-16; built to this scope the same day. Section 12 lists where the
build differs from what was first written here.

## 1. Purpose

A local, offline Windows desktop app for reading and searching mbox email archives. It is a
viewer, not a mail client: it never sends mail, never connects to an account, and never modifies
an mbox file.

## 2. Known inputs and constraints

| Item | Value |
|---|---|
| Source | Google Takeout (Gmail) |
| Size | 14 GB, expected as a single "All mail" mbox |
| Platform | Windows 11 only |
| Audience | Personal use (assumed) — no code signing, no auto-updater |
| Network | None required. The only network access is opt-in remote image loading per message |

Consequences of these inputs:

- Byte offsets exceed 32 bits. Offsets and lengths are 64-bit throughout (SQLite `INTEGER`, JS
  numbers, never 32-bit buffers or `Int32`).
- The file is never loaded into memory. All reading is streamed or by seek.
- Indexing is a long-running job, so it must be resumable, cancellable and show progress.
- The index database lives in `%LOCALAPPDATA%\MboxViewer\`, not in a synced folder. It will be
  several gigabytes and must not be uploaded by OneDrive. The location can be changed in Settings,
  because the system drive may not have the room.

## 3. Stack

- **Shell:** Electron, TypeScript, React.
- **Index:** SQLite with FTS5 through `better-sqlite3-multiple-ciphers` (a drop-in build of
  `better-sqlite3` that also supports encryption, see 6.12).
- **Parsing:** a custom streaming mbox splitter in a worker thread; `mailparser` for MIME.
- **List rendering:** virtualised (only visible rows are in the DOM).
- **Tests:** Vitest.
- **Packaging:** `electron-builder`, x64: an NSIS installer and a portable single exe. The portable
  exe keeps its index and settings in `MboxViewerData` beside itself rather than in
  `%LOCALAPPDATA%`.

Process layout: the renderer has no Node access (`contextIsolation` on, `nodeIntegration` off).
All file and database work happens in the main process and worker threads behind a typed IPC API.

## 4. Data model

One SQLite database. The mbox files are the source of truth for message content; the database
holds what is needed to list, search and locate messages.

| Table | Holds |
|---|---|
| `source` | One row per added mbox: path, size, modified time, index state, resume offset |
| `message` | Offset and length in its source, Message-ID, Gmail thread id, date, from, to, cc, subject, snippet, size, has-attachment flag, duplicate-of |
| `folder` | Folder tree nodes: source, parent, name, kind (label / system / file) |
| `message_folder` | Many-to-many: a Gmail message can carry several labels |
| `attachment` | Message, filename, MIME type, size, part path within the message |
| `message_fts` | FTS5 over subject, body text, from, to/cc, attachment names |
| `thread` | Thread id, subject, message count, latest date |
| `tag`, `message_tag` | User tags and stars |
| `saved_search` | Name and query |
| `index_error` | Source, byte offset, reason |
| `setting` | Schema version. Theme, window size and index location are in `config.json` beside the index, so they are readable before an encrypted index is unlocked |

Body text is stored in the FTS index (needed for highlighted snippets). Attachments and HTML are
not stored; they are re-read from the mbox by offset.

## 5. Gmail Takeout specifics

- **Folders come from `X-Gmail-Labels`.** Comma-separated, may be RFC 2047 encoded. Labels
  containing `/` are nested labels and become a tree. A message with several labels appears in
  each of those folders.
- **System labels** (Inbox, Sent, Drafts, Starred, Important, Spam, Trash, categories) are listed
  first, in that order; user labels follow alphabetically. An "All mail" node shows everything
  except Spam and Trash.
- **Threads come from `X-GM-THRID`** when present. Fallback for non-Gmail files: `References` /
  `In-Reply-To`, then normalised subject.
- **Read state** (`Unread` label) is shown as bold in the list but cannot be changed.
- **Separator lines** are `From <id>@xxx <date>`. Body lines beginning `From ` are escaped as
  `>From `; unescape on display.
- **Dates:** use the `Date` header; fall back to the separator line date, then to the first
  `Received` header. Missing or invalid dates sort last and are logged.

Non-Gmail mbox files still work: each is a single folder. Thunderbird mailboxes are added file by
file; `.sbd` nesting is not reconstructed.

## 6. Features in scope

### 6.1 Adding sources
- Add one or many mbox files by file picker or drag and drop.
- Remove a source (deletes its index rows only; never the mbox).
- Relocate a source whose file has moved.
- Detect a changed file (size or modified time) and offer to re-index.

### 6.2 Indexing
- Streaming, in a worker thread, with batched inserts in transactions.
- Progress: percent of bytes, message count, rate, estimated time remaining.
- Cancel and resume from the last committed offset, including after the app is closed.
- Messages are browsable and searchable as soon as their batch is committed.
- Failures are recorded in `index_error` and never abort the run.

### 6.3 Layout
- Left: folder tree, saved searches, sources, "Add mbox".
- Middle: message list with search box; sortable by date, sender, subject, size.
- Right: reading pane.
- Panes are resizable; sizes and the last selection are remembered.

### 6.4 Reading
- Headers, body, attachment strip.
- HTML in a sandboxed iframe: scripts disabled, no forms, links open in the default browser.
- Remote images blocked by default; "Load images" per message.
- Inline (`cid:`) images shown.
- Plain-text fallback, and a toggle between HTML and plain text.
- "Show original": full headers and raw source.

### 6.5 Threading
- List groups messages into conversations, toggleable to a flat list.
- Reading pane shows a thread as a stack of collapsible messages, newest expanded.

### 6.6 Search
- Full text over subject, body, sender, recipients, attachment names.
- Operators: `from:`, `to:`, `subject:`, `label:`, `has:attachment`, `filename:`, `before:`,
  `after:`, `larger:`, `smaller:`, quoted phrases, `-` to exclude.
- Scope: current folder, current source, or everything.
- Match highlighting in the list snippet and the reading pane.

### 6.7 Duplicate detection
- Messages sharing a Message-ID across sources are shown once.
- The message details list every source that contains it.
- Messages with no Message-ID are matched on a hash of date, from, subject and size.

### 6.8 Attachment browser
- A view of all attachments: name, type, size, date, sender.
- Filter by type and size, sort by any column, search by filename.
- Open the parent message, or save the attachment.
- Attachments are saved only on an explicit click and are never auto-opened.

### 6.9 Keyboard
- `↑`/`↓` or `j`/`k` move through the list; `Enter` opens; `/` focuses search; `Esc` clears.
- `s` star, `t` tag, `u` show original, `Ctrl+F` find within the open message.

### 6.10 Tags, stars and saved searches
- Stored only in the app database.
- Tags are filterable (`tag:`) and listed in the left panel.
- Any search can be saved and pinned in the left panel.

### 6.11 Sender view
- Browse by person or by domain, with message counts and date range; selecting one filters the
  list.

### 6.12 Database encryption
- Optional, off by default. When turned on, the index is encrypted with SQLCipher and a
  passphrase is asked for at launch.
- The passphrase is not stored and cannot be recovered; forgetting it means re-indexing.
- The mbox itself is not encrypted by the app. This is stated where the option is turned on.

### 6.13 Export
- Selected messages or a full search result to `.eml` files, a new mbox, or PDF.

### 6.14 Other formats
- Maildir folders and loose `.eml` files can be added as sources.

### 6.15 Theme
- Light and dark through CSS custom properties; no hardcoded colours.
- Follows the Windows setting by default; a manual override is remembered.
- Email HTML keeps its own colours on a light background in both themes, with a per-message
  option to force dark.

### 6.16 Error log
- A screen listing indexing failures per source with reason and offset, and "show raw bytes".

## 7. Out of scope

- Sending, replying, forwarding, composing.
- Account sync, IMAP, any cloud component or telemetry.
- Modifying, repairing or compacting mbox files.
- Outlook `.pst` / `.ost`.
- macOS and Linux builds, code signing, auto-update.
- Changing Gmail read state or labels.

## 8. Build order

Each phase ends in something usable.

1. **Core.** Electron shell, IPC, schema, add/remove sources, streaming indexer with progress,
   cancel and resume, Gmail label tree, virtualised list, plain-text reading, error log, theme.
   Parser fixtures and tests are written alongside the parser, not after.
2. **Search.** FTS5, operators, scopes, highlighting, keyboard navigation.
3. **Reading.** Safe HTML, inline images, attachments, show original, threading.
4. **Archive tools.** Duplicate detection, attachment browser, sender view, change detection and
   relocate.
5. **Personal layer.** Tags, stars, saved searches, export.
6. **Extras.** Database encryption, Maildir and `.eml` sources.
7. **Ship.** Windows installer, full run against the real 14 GB file, performance pass.

## 9. Acceptance criteria

- The 14 GB Takeout file indexes to completion without the app exceeding roughly 1 GB of memory,
  and the UI stays responsive throughout.
- Closing the app mid-index and reopening resumes rather than restarts.
- The message count matches an independent count of separator lines, less logged errors.
- A full-text search across the whole archive returns in under a second.
- Opening any message takes under 200 ms.
- Scrolling a folder of 100,000+ messages is smooth.
- No email HTML can run script, submit a form, or make a network request without "Load images".
- The mbox file's size and modified time are unchanged after any amount of use.
- Every screen is legible in both themes.

## 10. Parser test fixtures

Small hand-built mbox files covering: `From ` inside a body (escaped and unescaped), CRLF and LF
endings, missing `Date`, missing Message-ID, RFC 2047 subjects and labels, non-UTF-8 charsets
(windows-1252, ISO-2022-JP, GB2312), wrong declared charset, base64 and quoted-printable bodies,
nested multipart, `message/rfc822` attachments, inline `cid:` images, a very large attachment,
a truncated final message, an empty file, and a Thunderbird-style file without Gmail headers.

## 11. Open items

- Confirm personal use only (drives the absence of signing and auto-update).
- Confirm the Takeout is one mbox rather than several per-label files.
- Performance figures in section 9 are targets. They have been checked against a synthetic
  mailbox, not yet against the real 14 GB file.

## 12. As built

- **Message bodies are indexed, not stored separately.** The FTS table keeps the text so results
  can show the matching passage; HTML and attachments are always re-read from the mbox.
- **Folder paging** uses a per-folder table keyed by date, and a per-folder conversation table kept
  up to date during indexing, so neither a 100,000-message folder nor its threaded view needs a
  scan.
- **Duplicates** are hidden in cross-source views (All sources, search everywhere, attachments,
  senders). Inside its own source's folders every message is still listed, so folder counts match
  the file.
- **Threading fallback** for non-Gmail mail: `In-Reply-To`/`References`, then a reply's normalised
  subject. A parent that arrives after its reply does not merge two existing threads.
- **Search results are always a flat list**; conversation grouping applies when browsing a folder.
- **"Force dark" for a message** is one remembered toggle rather than a per-message setting.
- **Index location** is configurable (not in the original scope).
- **Maildir and .eml folders** are not watched for changes; use Re-index.
- **Thunderbird `.sbd` nesting** is not reconstructed (see section 5).
- **PDF export** renders one message per file with script disabled and no network access.
