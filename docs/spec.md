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
| Platform | Windows 11; Mac (macOS 12 or later, Apple silicon and Intel) from 0.3.0 — see section 14 |
| Audience | Personal use (assumed) — no code signing, no auto-updater |
| Network | None required. Opt-in exceptions: remote images per message, the AI panel (section 13) when a connection is chosen, and Settings → Check for updates (one request to the GitHub releases API, only when pressed) |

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
- `s` star, `t` tag, `u` show original. `Ctrl+F` focuses search (all mail); `Ctrl+Shift+F` finds
  within the open message or thread (changed in 0.3.0; on a Mac ⌘F and ⌥⌘F).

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
- Follows the system setting by default; a manual override is remembered.
- Email HTML keeps its own colours on a light background in both themes, with a per-message
  option to force dark.

### 6.16 Error log
- A screen listing indexing failures per source with reason and offset, and "show raw bytes".

## 7. Out of scope

- Sending, replying, forwarding, composing.
- Account sync, IMAP, telemetry, or any cloud component other than the AI connection the user
  chooses in section 13.
- Modifying, repairing or compacting mbox files.
- Outlook `.pst` / `.ost`.
- Linux builds, code signing, Apple notarisation, the Mac App Store, auto-update.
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

## 13. AI panel and contacts (added 2026-12-18)

Ask questions about the archive in plain language and get answers, lists, reports and files back.
Everything in this section is off until the user chooses a connection.

### 13.1 Connections

One connection is active at a time, chosen in Settings → AI. A conversation keeps the connection
it was started with.

| Connection | How it connects | Billing | When the limit is reached |
|---|---|---|---|
| Claude subscription | Runs the user's installed Claude Code (`claude -p`) hidden, signed in with their own plan | The user's Claude plan | The job pauses and shows when the limit resets; Continue resumes it |
| Claude API key | Calls the Claude API directly | Pay as you go | Pauses at the per-job spending cap |
| Gemini API key | Calls the Gemini API directly | Pay as you go; a paid key is required | Pauses at the per-job spending cap |

- **Keys** are stored encrypted with Windows DPAPI (Electron `safeStorage`), never in plain text and
  never in the index.
- **Models** are listed from each provider and chosen in Settings: one for conversation and one for
  scans. Defaults: Claude Opus for conversation and Haiku for scans; for Gemini, the newest model
  the key can use.
- **Claude Code** is found in `PATH`, `%USERPROFILE%\.local\bin`, or `%APPDATA%\npm`. It runs in an
  empty working folder, with every built-in tool disabled, so it can use nothing except the
  viewer's mail tools.
- **Subscription terms.** Anthropic allows the unmodified Claude Code program to be used with the
  user's own plan. This app starts that program for its owner on their own PC; it never holds or
  forwards the login.

### 13.2 Mail tools

The AI works only through these tools, which run against the local index. Each tool returns at
most a bounded amount of text.

| Tool | Does |
|---|---|
| `archive_overview` | Sources, message count, date range, top senders and labels |
| `search_messages` | The viewer's search syntax (section 6.6), paged results with snippets and ids |
| `count_messages` | Counts for a search, optionally grouped by sender, domain, year, month or label |
| `read_message` | Headers, body text and attachment names of one message (trimmed) |
| `read_thread` | A whole conversation, oldest first (trimmed) |
| `find_contacts` | The contacts table (13.6), filtered and sorted |
| `list_labels` | Folders and labels with counts |
| `save_file` | Writes a Markdown, CSV, text, HTML or JSON file to the save location |
| `start_scan` | Proposes a scan (13.4) over every message a search matches |
| `scan_status`, `read_scan_results`, `export_scan_csv` | Results of a scan |

- **Email is untrusted input.** The system prompt says so, and no tool can send mail, run
  programs, or write outside the save location.
- **Message links.** The AI cites messages as `[text](msg:ID)`; in the panel these open the message
  in the reading pane.

### 13.3 The panel

- A fourth column to the right of the reading pane, with three states: collapsed (a narrow strip),
  open (resizable), and expanded (it takes the space of the message list and reading pane). The
  state and width are remembered.
- A conversation shows the user's questions, the AI's answers (Markdown: headings, lists, tables,
  links), a compact line for each tool step, file chips, and scan cards.
- **History** is kept in the index: every conversation and message is stored and full-text
  searchable from the panel's history list. Conversations can be renamed and deleted.
- Stop ends a turn in progress.
- **Files** go to the save location: Settings, default the Downloads folder. A file chip opens the
  file or shows it in Explorer.

### 13.4 Scans

For questions that need every matching message.

1. The AI calls `start_scan` with a search (empty means everything), an instruction, and the fields
   to extract.
2. The panel shows a card: how many messages, the connection, and for an API key an estimated cost.
   Nothing runs until the user presses Start.
3. Messages are sent in chunks of up to 25 (or about 40,000 characters), taking their text from
   the index, not the mbox. The model returns JSON items, which are stored in `ai_job_item` with
   the message they came from.
4. **Claude API:** a scan of more than 500 messages goes through the Message Batches API at half
   price; smaller scans call the API directly. **Gemini:** direct calls. **Subscription:** two
   `claude -p` calls at a time.
5. **Pausing:** on a plan limit, at the spending cap, on Pause, or when the app closes. Continue
   carries on from the last finished chunk; at the cap, Continue allows another cap's worth.
6. **When a scan finishes**, the panel sends the AI a follow-up turn automatically, so it can write
   the answer from `read_scan_results`. `export_scan_csv` writes all items without the AI retyping
   them.

### 13.5 Claude desktop connector

- The same mail tools (excluding scans) as a local MCP server. It is the viewer's own executable
  run as Node (`ELECTRON_RUN_AS_NODE`) with `out/main/mcp.js`, speaking JSON-RPC over stdio.
- **Settings → AI → Add to Claude** writes an `mbox-viewer` entry into the Claude desktop app's
  `claude_desktop_config.json` after backing it up. Remove takes it out again. Claude must be
  restarted.
- Not available in the portable build, whose executable moves on every launch. Not available while
  the index is encrypted.

### 13.6 Contacts

- **Built during indexing, no AI.** Every address seen as sender or recipient, with its display
  name, the messages it sent and received, first and last dates, and company from the domain
  (except webmail domains). The newest signature block from each sender is parsed for phone
  numbers, websites, job title and company. Automated senders (no-reply and the like) are flagged.
- **Existing indexes** fill the table in the background from the index, with no re-index needed.
  Removing or re-indexing a source rebuilds it.
- **AI enrichment** (Settings → AI, off by default). For each person the user has written to, the
  AI reads their latest two signed messages and fills in title, company and phone numbers. It runs
  as a scan with the same pausing rules. Results are kept separately (`contact_ai`), so they
  survive a rebuild.
- **Contacts view:** in Browse, next to Senders. Search, filters (all, written to, has a phone),
  sortable columns, and CSV export to the save location. Each detail shows the date of the message
  it came from, and links to that message.

### 13.7 Data added

`contact`, `contact_ai`, `ai_chat`, `ai_message` (+ `ai_message_fts`), `ai_job`, `ai_job_item`.
Settings: `config.json` gains `ai` (connection, models, cap, save folder, encrypted keys).

### 13.8 As built (2026-12-18)

- **Where the AI runs.** Conversations and scans run in a third worker thread with its own SQLite
  connection. API calls use Node's `fetch` from that worker; the window itself stays offline.
- **Claude subscription** runs `claude -p --output-format stream-json` per turn, resuming the
  conversation's Claude Code session with `--resume`. It is started with `--tools ""`,
  `--strict-mcp-config` and an MCP config naming only this app's server, `--permission-mode
  dontAsk`, no setting sources, an empty working folder under `ai\`, and an environment with every
  `CLAUDE*` and `ANTHROPIC*` variable removed, so it uses its own saved sign-in and never an API key
  or host session inherited from whatever launched the app. Sign-in failures are reported as
  "Claude Code is not signed in".
- **The MCP server** (`out/main/mcp.js`) is the app's own executable run with
  `ELECTRON_RUN_AS_NODE=1`. The panel profile includes the scan tools; the desktop profile leaves
  them out, since nobody would be watching for the Start card.
- **Scans proposed through Claude Code** are written to the index by the MCP server; the panel
  picks them up when the turn ends.
- **Cost** is computed from published per-model prices (`src/core/ai/pricing.ts`, dated); an
  unknown model is priced high so a cap still stops it. A scan that finishes past its cap is
  marked done, not paused.
- **The contacts table** is filled by the indexer for new mail and by a background backfill for
  mail indexed before version 0.2.0. On the 120,000-message synthetic index the backfill ran in the
  background on first open with no visible effect on browsing.
- **Not verified on this PC:** a full answer through the Claude subscription (Claude Code's own
  saved sign-in had expired, so the run stopped at authentication), real Claude API and Gemini
  calls (covered by tests against a fake service written to the documented request and response formats), and **Add to Claude** against the Store
  version of the Claude desktop app, whose settings file location is inferred.

## 14. Mac version (added 2026-12-18)

The same app, built for macOS from the same code. No separate codebase.

### 14.1 Distribution
- One universal `.dmg` (Apple silicon and Intel), macOS 12 or later, attached to each GitHub release
  as `Mbox-Viewer-Mac.dmg`. Built on GitHub's Mac runners.
- **Ad-hoc signed, not notarised.** Decision (Resolved): no Apple Developer account. Consequences
  accepted: a downloaded copy is blocked on first open until the user presses Open Anyway in System
  Settings → Privacy & Security, once per new version; the Keychain may ask once more after each
  update before the app can read a saved API key. The site and release notes describe the steps.
- No portable build on a Mac; the app is dragged to Applications.
- Not in the Mac App Store: its sandbox would stop the app opening mailboxes anywhere on disk and
  starting Claude Code.

### 14.2 Behaviour that differs on a Mac
- **Menu bar** with the app menu (About, Settings ⌘,, Hide, Quit), File (Add Mailbox ⌘O, Add
  Folder ⇧⌘O), Edit (needed for ⌘C/⌘V/⌘A in text boxes), View (Ask AI ⇧⌘A, Light or Dark ⇧⌘L),
  Window and Help.
- **⌘ replaces Ctrl** for search (⌘F), select all (⌘A) and adding to a selection (⌘-click).
  Find in the open email is ⌥⌘F (Ctrl+Shift+F on Windows). Both are in the Edit menu.
- **Closing the window keeps the app running**; the Dock icon brings it back.
- **Opening `.mbox` files** by double-click, Open With or a drop on the Dock icon adds them. They
  wait until the index is open or unlocked.
- **Data folder** is `~/Library/Application Support/MboxViewer/`, which iCloud does not sync.
- **API keys** are protected by the Keychain through Electron's safeStorage.
- **Labels** say Show in Finder; fonts fall back to the Mac system font and Menlo.

### 14.3 Apple Mail exports
- Apple Mail exports each mailbox as a `Name.mbox` package holding a file called `mbox` (plus a
  `table_of_contents` the app ignores), and several mailboxes as a folder of these, nested for
  sub-mailboxes. Adding a package or such a folder adds each `mbox` file inside as its own source,
  named after its mailbox. A folder with no packages inside is still read as Maildir or `.eml`.

### 14.4 AI on a Mac
- **Claude Code** is looked for on PATH, then in `~/.local/bin`, `~/.claude/local`,
  `/opt/homebrew/bin`, `/usr/local/bin` and the npm, Volta and Bun folders, then by asking the
  user's login shell. Apps opened from the Dock get a bare PATH, so these folders are also added to
  the PATH Claude Code starts with. It runs in its own process group, so Stop ends everything it
  started.
- **Add to Claude** writes `~/Library/Application Support/Claude/claude_desktop_config.json`, the
  documented location, after backing it up.

### 14.5 Not verified
- Built and tested on GitHub's Mac runners only. Running the app, its menus, the Keychain, Claude
  Code, Add to Claude and Open Anyway on a real Mac is the first pre-release's job.
