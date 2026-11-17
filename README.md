# Mbox Viewer

An offline Windows desktop app for reading and searching mbox email archives, built for Google
Takeout exports. It never sends mail, never connects to an account, and never modifies an mbox.

The full specification is in [docs/spec.md](docs/spec.md).

## Using it

1. **Add mbox** (or drag files onto the window). Maildir folders and folders of `.eml` files are
   under the arrow beside the button.
2. Indexing starts immediately and shows progress under the file's name. Mail is browsable and
   searchable as it arrives. Pause, close the app, or reopen — it carries on from where it stopped.
3. Folders come from Gmail labels. Pick one on the left, a message in the middle, read on the right.

### Search

Plain words must all match. Accents and case are ignored.

| Type | To find |
|---|---|
| `"exact phrase"` | the words together, in order |
| `invo*` | words starting with `invo` |
| `-word` | messages without it |
| `from:` `to:` `subject:` | a sender, a recipient (including Cc), the subject |
| `label:Inbox` `label:Work/Clients` | a Gmail label |
| `has:attachment` `filename:report` | attachments |
| `before:2024-03-01` `after:2023` | dates (`after:` includes the day, `before:` excludes it) |
| `larger:5M` `smaller:100K` | message size |
| `is:starred` `is:unread` `tag:name` | your stars and tags, Gmail's unread state |

### Keyboard

| Key | Does |
|---|---|
| `↑` `↓` or `j` `k` | move through the list |
| `Shift`+`↑`/`↓`, `Ctrl`+click | select several |
| `/` | search |
| `Esc` | clear search / close find |
| `s` | star |
| `t` | tags |
| `u` | show original |
| `Ctrl`+`F` | find in the open message |

## Where things are kept

Everything the installed app writes is under `%LOCALAPPDATA%\MboxViewer\`. The portable exe uses a
`MboxViewerData` folder beside itself instead, so keep it somewhere with room for the index and
outside a synced folder.

- `index.db` — the search index. It holds the text of your mail and runs to a few gigabytes for a
  large archive. Move it under **Settings → Index location**; encrypt it under **Settings →
  Encryption**.
- `config.json` — theme, window size, index location.

The mbox files stay where they are and are only ever opened for reading. Removing a source deletes
its index entries, never the file. Stars, tags and saved searches live in the index.

## Development

```bash
npm install
```

```bash
npm run dev
```

```bash
npm test
```

```bash
npm run dist
```

`npm run dist` writes two files to `release/`: the installer (`Mbox Viewer Setup <version>.exe`) and
a portable exe (`Mbox Viewer Portable <version>.exe`) that runs without installing. Both are
unsigned, so Windows SmartScreen will ask before running them the first time. The portable exe
unpacks itself to a temporary folder on each launch, so it starts more slowly than the installed
app.

Other scripts:

- `node scripts/make-sample.mjs out.mbox 3000` — a synthetic Takeout-style mailbox for testing.
- `node scripts/make-icon.mjs` — regenerates `build/icon.ico`.

### Layout

| Path | What |
|---|---|
| `src/core/` | mbox splitter, MIME reader, indexer, search, SQLite schema. No Electron; this is what the tests cover. |
| `src/main/` | Electron main process and its two worker threads (queries, indexing). |
| `src/preload/` | the one bridge the window is given. |
| `src/renderer/` | the React interface. |
| `test/` | Vitest suites, with fixtures built in code. |

### Things worth knowing before changing it

- **Offsets are 64-bit.** Never put a byte offset through anything 32-bit.
- **A message's body is not stored**, only indexed. Reading re-opens the mbox at its offset.
- **Mail is shown in a sandboxed frame** with scripts off and `default-src 'none'`. Remote images
  load only after "Load images". The main process additionally cancels every network request that
  is not an image. Loosening any of these lets a message phone home.
- **Two SQLite connections** (WAL): one worker reads, one indexes. Re-keying needs both stopped.
- Setting `MBOXVIEWER_HOME` points the app at a different data folder, which keeps experiments
  away from the real index.
