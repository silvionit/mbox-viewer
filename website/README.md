# mbox.atroesx.com

Plain static site: no build step. Upload the contents of this folder to the web root of
`mbox.atroesx.com`.

| Path | What |
|---|---|
| `index.html` | the product page |
| `privacy/index.html` | privacy policy |
| `style.css` | Atroesx house style (shared with vMeet), with mBox's teal accent |
| `fonts/bricolage.woff2` | Bricolage Grotesque, the same file vMeet uses (SIL Open Font License) |
| `img/` | screenshots of the app, taken on a synthetic mailbox |
| `favicon.svg` | the mark: an envelope on a stack, on a teal tile |

## Downloads

The download buttons point at two files that are not in this folder. Copy them from `../release/`
into a `download/` folder on the server with these names:

- `download/mbox-project-setup-0.2.0.exe` ← `Mbox Viewer Setup 0.2.0.exe`
- `download/mbox-project-portable-0.2.0.exe` ← `Mbox Viewer Portable 0.2.0.exe`

For a new version, change the version in both links and in the two download cards in `index.html`.

## Brand

| Token | Value | Use |
|---|---|---|
| `--ink` | `#0B1B3A` | text, headings (shared with vMeet) |
| `--paper` | `#FAFBFE` | page background (shared) |
| `--teal` | `#0F766E` | mBox accent: buttons, links, the mark |
| `--teald` | `#115E59` | hover |
| `--mist` | `#E6F4F1` | bands, notes, citation chips |
| `--line` | `#D6DEEE` | rules and borders (shared) |
| `--muted` | `#475577` | secondary text (shared) |

The wordmark is "m**Box** Project", with "Box" in teal.

## Preview locally

```bash
npx serve website -l 4321
```
