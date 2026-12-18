// Prints the CHANGELOG.md section for one version, as GitHub release notes.
// node scripts/release-notes.mjs 0.2.0
import fs from "node:fs";

const version = process.argv[2];
const text = fs.readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
let start = text.search(new RegExp(`^## ${version.replace(/\./g, "\\.")}(?![-.\\w]).*$`, "m"));
// A pre-release (0.3.0-beta.1) has no section of its own: it ships what is under Unreleased.
if (start < 0 && version.includes("-")) start = text.search(/^## Unreleased\s*$/m);
let body = "";
if (start >= 0) {
  const rest = text.slice(start).split("\n").slice(1).join("\n");
  const end = rest.search(/^## /m);
  body = (end >= 0 ? rest.slice(0, end) : rest).trim();
}
const files = [
  "**Downloads**",
  "",
  "- `Mbox-Viewer-Setup.exe`: Windows installer (per user, Start menu entry)",
  "- `Mbox-Viewer-Portable.exe`: Windows, single exe, nothing installed; keeps its data beside itself",
  "- `Mbox-Viewer-Mac.dmg`: Mac, Apple silicon and Intel; drag to Applications",
  "",
  "Windows 11, 64-bit: not yet code-signed, so SmartScreen asks before the first run (More info → Run anyway).",
  "",
  "Mac (macOS 12 or later): not notarised by Apple. The first time you open it, macOS says it cannot verify the app. Choose Done, then open System Settings → Privacy & Security and press Open Anyway beside Mbox Viewer. Repeat once after each update.",
  "",
  "`SHA256SUMS.txt` lists the files' checksums.",
].join("\n");
process.stdout.write((body ? body + "\n\n" : "") + files + "\n");
