# Mbox Viewer

A desktop app for Windows and Mac for reading and searching mbox email archives, built for Google
Takeout exports. It never sends mail, never connects to an account, and never modifies an mbox. It works
offline; the one exception is the optional AI panel, which talks to the AI service you choose.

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

### Contacts

**Browse → Contacts** lists everyone in the archive, built while indexing: names, how often each
person wrote and was written to, a company guessed from the email domain, and phone numbers,
websites and job titles read from signatures. The mail icon on a row opens the message the details
came from. **CSV** exports the current list. Turning on **Settings → AI → Read signatures with
AI** has the AI read each correspondent's latest emails to fill in titles and companies the
pattern matching missed.

### AI panel

The sparkle at the top right opens the panel. Ask questions in plain English ("summarise issues
raised by Harbourline in 2025", "list every contact at Acme with their phone number"). The AI works
through the index with read-only tools: search, count, read a message or thread, look up contacts,
and save a file. Answers link to the messages they cite. Files go to the save folder, Downloads by
default (**Settings → AI → Save files to**).

Questions that need every matching message read become a **scan**: the panel shows a card with the
number of messages (and a cost estimate on an API key), and nothing runs until you press **Start**.
Scans run in the background, survive closing the app, and pause at your plan's limit or your
spending cap; **Continue** picks up where they stopped.

Choose the connection under **Settings → AI**:

| Connection | Needs | Billed to |
|---|---|---|
| Claude subscription | [Claude Code](https://code.claude.com) installed and signed in (`claude`, then sign in) | your Claude plan's usage limits |
| Claude API | an API key from console.anthropic.com | pay-as-you-go; spending cap per scan |
| Gemini | a paid API key from Google AI Studio | pay-as-you-go; spending cap per scan |

**Add to Claude** (installed version, unencrypted index only) also registers the mail tools with
the Claude desktop app, so you can ask about your archive there. Restart Claude afterwards.

Mail the AI reads is sent to Anthropic or Google. Text in emails is treated as data, never as
instructions, and the tools cannot change or delete anything.

### Keyboard

| Key | Does |
|---|---|
| `↑` `↓` or `j` `k` | move through the list |
| `Shift`+`↑`/`↓`, `Ctrl`+click (`⌘`+click on a Mac) | select several |
| `/` | search |
| `Esc` | clear search / close find |
| `s` | star |
| `t` | tags |
| `u` | show original |
| `Ctrl`+`F` (`⌘`+`F`) | search all mail |
| `Ctrl`+`Shift`+`F` (`⌥`+`⌘`+`F`) | find in the open email or thread |

On a Mac the Edit menu has both searches, and the menu bar also has Settings (`⌘`+`,`), Add Mailbox (`⌘`+`O`), Add Folder
(`⌘`+`Shift`+`O`), Ask AI (`⌘`+`Shift`+`A`) and Light or Dark (`⌘`+`Shift`+`L`).

## Where things are kept

Everything the installed app writes is under `%LOCALAPPDATA%\MboxViewer\` on Windows and
`~/Library/Application Support/MboxViewer/` on a Mac. The portable exe uses a
`MboxViewerData` folder beside itself instead, so keep it somewhere with room for the index and
outside a synced folder.

- `index.db` — the search index. It holds the text of your mail and runs to a few gigabytes for a
  large archive. Move it under **Settings → Index location**; encrypt it under **Settings →
  Encryption**.
- `config.json` — theme, window size, index location, AI settings. API keys are stored there
  encrypted by the system (Windows DPAPI, or the Mac Keychain), readable only by your own account.
- `ai\` — scratch files for the Claude subscription connection.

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

```bash
npm run dist:mac
```

`npm run dist:mac` only works on a Mac. It writes `Mbox Viewer <version>.dmg` to `release/`: one
universal app for Apple silicon and Intel, ad-hoc signed and not notarised (there is no Apple
Developer account). A copy downloaded from the internet is blocked on first open until the user
presses **Open Anyway** in System Settings → Privacy & Security; one you build yourself opens
normally. The GitHub release workflow builds it on GitHub's Mac runners, so a Mac is not needed to
publish one.

### Releasing

Downloads are published as [GitHub releases](https://github.com/silvionit/mbox-viewer/releases),
which the website links to.

1. Note each change under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) as you go.
2. On an up-to-date `master` with nothing uncommitted:

   ```bash
   npm run release -- patch
   ```

   (`minor`, `major` or an exact version like `1.0.0` also work.) This bumps the version, dates the
   changelog, commits, tags `vX.Y.Z` and pushes.
3. The tag starts [.github/workflows/release.yml](.github/workflows/release.yml), which builds on
   GitHub's Windows and Mac runners (typecheck, tests, build on each), then publishes a release
   named after the version with `Mbox-Viewer-Setup.exe`, `Mbox-Viewer-Portable.exe`,
   `Mbox-Viewer-Mac.dmg`, `SHA256SUMS.txt`, and that version's changelog as the notes. The names stay the same in every release, so
   `releases/latest/download/Mbox-Viewer-Setup.exe` always gets the newest version.

A version with a suffix, such as `npm run release -- 0.3.0-beta.1`, is published as a
**pre-release**: it never becomes "latest", so the website and Check for updates keep offering the
last full release, and it leaves the changelog alone (its notes are the **Unreleased** section).

To rebuild an existing tag, run the workflow by hand from the Actions tab and give it the tag.

Users find new versions with **Settings → Check for updates**, which asks GitHub only when pressed.

Other scripts:

- `node scripts/make-sample.mjs out.mbox 3000` — a synthetic Takeout-style mailbox for testing.
- `node scripts/make-icon.mjs` — regenerates `build/icon.ico`, `build/icon.png` and the Mac icon
  `build/icon-mac.png`.

### Layout

| Path | What |
|---|---|
| `src/core/` | mbox splitter, MIME reader, indexer, search, SQLite schema, contacts. No Electron; this is what the tests cover. |
| `src/core/ai/` | the AI engine: providers, scans, pricing, conversation history. |
| `src/core/aitools.ts` | the mail tools the AI uses, shared by the panel and the MCP server. |
| `src/main/` | Electron main process and its worker threads (queries, indexing, AI), and `mcp.ts`, the stdio MCP server. |
| `src/preload/` | the one bridge the window is given. |
| `src/renderer/` | the React interface. |
| `test/` | Vitest suites, with fixtures built in code. |

### Things worth knowing before changing it

- **Offsets are 64-bit.** Never put a byte offset through anything 32-bit.
- **A message's body is not stored**, only indexed. Reading re-opens the mbox at its offset.
- **Mail is shown in a sandboxed frame** with scripts off and `default-src 'none'`. Remote images
  load only after "Load images". The main process additionally cancels every network request that
  is not an image. Loosening any of these lets a message phone home.
- **Several SQLite connections** (WAL): queries, indexing, the AI worker, and any running MCP server.
  Re-keying stops the app's own; the desktop connector is refused while the index is encrypted.
- **The AI never runs Claude Code's own tools.** It is started with `--tools ""`, an MCP config
  holding only the mail tools, and no Claude or Anthropic environment variables, so it uses its own
  saved sign-in.
- **The renderer stays offline.** AI requests are made from a worker thread with Node's `fetch`,
  which the window's network block does not cover by design.
- Setting `MBOXVIEWER_HOME` points the app at a different data folder, which keeps experiments
  away from the real index.
