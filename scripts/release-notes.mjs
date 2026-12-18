// Prints the CHANGELOG.md section for one version, as GitHub release notes.
// node scripts/release-notes.mjs 0.2.0
import fs from "node:fs";

const version = process.argv[2];
const text = fs.readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const start = text.search(new RegExp(`^## ${version.replace(/\./g, "\\.")}\\b.*$`, "m"));
let body = "";
if (start >= 0) {
  const rest = text.slice(start).split("\n").slice(1).join("\n");
  const end = rest.search(/^## /m);
  body = (end >= 0 ? rest.slice(0, end) : rest).trim();
}
const files = [
  "**Downloads**",
  "",
  "- `Mbox-Viewer-Setup.exe` — installer (per user, Start menu entry)",
  "- `Mbox-Viewer-Portable.exe` — single exe, nothing installed; keeps its data beside itself",
  "",
  "Windows 11, 64-bit. Not yet code-signed: Windows SmartScreen asks before the first run (More info → Run anyway). `SHA256SUMS.txt` lists the files' checksums.",
].join("\n");
process.stdout.write((body ? body + "\n\n" : "") + files + "\n");
