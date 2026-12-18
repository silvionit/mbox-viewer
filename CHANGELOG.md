# Changelog

Each version's section becomes its GitHub release notes. Add changes under **Unreleased** as you
go; `npm run release` turns that heading into the new version.

## Unreleased

## 0.3.0 — 2026-12-18
- **Mac version** (Apple silicon and Intel, macOS 12 or later), as a `.dmg`. Not notarised by
  Apple: the first launch needs Open Anyway in System Settings → Privacy & Security.
- Mac menu bar with Settings (⌘,), Add Mailbox (⌘O), Ask AI and the usual Edit commands; ⌘ in place
  of Ctrl for find, select all and multi-select.
- Apple Mail exports: a `.mbox` package, or a folder of them, adds each mailbox by its name.
- Double-clicking a `.mbox` file on a Mac, or dropping it on the Dock icon, adds it.
- Claude Code is found in its usual Mac locations, and the Claude desktop connector works on a Mac.
- **Ctrl+F (⌘F) now searches all mail.** Finding text in the open email or thread moved to
  Ctrl+Shift+F (⌥⌘F).

## 0.2.0 — 2026-12-18

- **AI panel** beside the reading pane: ask questions about the archive and get answers with links
  to the emails used, plus lists and reports saved as files. Connects to your Claude subscription
  (through Claude Code), a Claude API key or a Gemini API key.
- **Scans** for questions that need every matching email read: shown with a message count (and a
  cost estimate on an API key), started only when you press Start, resumable, and paused at your
  plan's limit or spending cap.
- **Contacts** under Browse: everyone in the archive, with phone numbers, websites and titles read
  from signatures, filters and CSV export. Optional AI enrichment.
- **Add to Claude** registers the mail tools with the Claude desktop app.
- Conversation history is kept in the index and searchable.
- Settings → **Check for updates** asks GitHub for the latest release when you press it.
- Releases are built and published on GitHub.
- Teal and navy colours and a new icon, matching mbox.atroesx.com, in both light and dark themes.

## 0.1.0 — 2026-11-17

- First version: index Gmail Takeout and other mbox files, labels as folders, conversations, fast
  search with operators, attachments browser, senders, stars, tags, saved searches, export to
  mbox, EML and PDF, encrypted index, light and dark themes.
- Portable exe that keeps its data in a folder beside itself.
