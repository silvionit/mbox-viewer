// Cuts a release: bumps the version, dates the changelog, commits, tags and pushes.
// GitHub Actions then builds the installer and portable exe and publishes the release.
//   npm run release -- patch | minor | major | 1.2.3 | 1.3.0-beta.1
// A version with a suffix (1.3.0-beta.1) is published as a pre-release.
import { execSync } from "node:child_process";
import fs from "node:fs";

const sh = (cmd) => execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const arg = process.argv[2] ?? "patch";
if (sh("git branch --show-current") !== "master") fail("Release from master.");
if (sh("git status --porcelain")) fail("Commit or stash your changes first.");
sh("git fetch -q origin master");
if (sh("git rev-parse HEAD") !== sh("git rev-parse origin/master")) fail("master is not in step with origin/master; pull or push first.");

const pkgFile = new URL("../package.json", import.meta.url);
const raw = fs.readFileSync(pkgFile, "utf8");
const pkg = JSON.parse(raw);
const [a, b, c] = pkg.version.split("-")[0].split(".").map(Number);
const pre = pkg.version.includes("-");
const next =
  arg === "major" ? `${a + 1}.0.0` : arg === "minor" ? `${a}.${b + 1}.0` : arg === "patch" ? (pre ? `${a}.${b}.${c}` : `${a}.${b}.${c + 1}`) : /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(arg) ? arg : fail(`Not a version: ${arg}`);
if (sh(`git tag -l v${next}`)) fail(`v${next} already exists.`);

const eol = raw.includes("\r\n") ? "\r\n" : "\n";
fs.writeFileSync(pkgFile, raw.replace(`"version": "${pkg.version}"`, `"version": "${next}"`));
for (const lock of ["../package-lock.json"]) {
  const f = new URL(lock, import.meta.url);
  if (!fs.existsSync(f)) continue;
  const t = fs.readFileSync(f, "utf8");
  // The first two "version" fields are the project's own.
  let n = 0;
  fs.writeFileSync(f, t.replace(new RegExp(`"version": "${pkg.version.replace(/\./g, "\\.")}"`, "g"), (m) => (n++ < 2 ? `"version": "${next}"` : m)));
}

const logFile = new URL("../CHANGELOG.md", import.meta.url);
const log = fs.readFileSync(logFile, "utf8");
const today = new Date().toLocaleDateString("en-CA");
if (!/^## Unreleased\s*$/m.test(log)) fail("CHANGELOG.md has no '## Unreleased' section.");
// A pre-release leaves the changelog alone: its notes come from Unreleased, which the full release dates.
if (!next.includes("-")) fs.writeFileSync(logFile, log.replace(/^## Unreleased\s*$/m, `## Unreleased${eol}${eol}## ${next} — ${today}`));

sh("git add package.json package-lock.json CHANGELOG.md");
sh(`git commit -q -m "Release ${next}"`);
sh(`git tag -a v${next} -m "Mbox Viewer ${next}"`);
sh("git push -q origin master");
sh(`git push -q origin v${next}`);
console.log(`Tagged and pushed v${next}. GitHub Actions is building it:`);
console.log(`  ${sh("gh repo view --json url -q .url")}/actions`);
