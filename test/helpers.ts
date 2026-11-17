import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RawMessage, SplitOptions, splitMbox } from "../src/core/mbox";

export function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mboxviewer-test-"));
}

export function writeTmp(dir: string, name: string, data: Buffer | string): string {
  const p = path.join(dir, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return p;
}

export function split(data: Buffer | string, opts?: SplitOptions, start = 0): RawMessage[] {
  const dir = tmpDir();
  const p = writeTmp(dir, "t.mbox", data);
  const fd = fs.openSync(p, "r");
  try {
    // Copy: the generator hands out views of a buffer it goes on to reuse.
    return [...splitMbox(fd, fs.statSync(p).size, start, opts)].map((m) => ({ ...m, data: Buffer.from(m.data) }));
  } finally {
    fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export interface Fake {
  from?: string;
  to?: string;
  subject?: string;
  date?: string | null;
  id?: string | null;
  labels?: string;
  thrid?: string;
  headers?: string[];
  body?: string;
  sep?: string;
}

let counter = 0;

/** One Gmail-style mbox message, LF line endings. */
export function fake(f: Fake = {}): string {
  counter++;
  const lines = [f.sep ?? `From ${1000 + counter}@xxx Mon Jan 01 10:00:00 +0000 2024`];
  if (f.thrid) lines.push(`X-GM-THRID: ${f.thrid}`);
  if (f.labels !== undefined) lines.push(`X-Gmail-Labels: ${f.labels}`);
  if (f.id !== null) lines.push(`Message-ID: <${f.id ?? `m${counter}@example.com`}>`);
  if (f.date !== null) lines.push(`Date: ${f.date ?? "Mon, 1 Jan 2024 10:00:00 +0000"}`);
  lines.push(`From: ${f.from ?? "Alice Example <alice@example.com>"}`);
  lines.push(`To: ${f.to ?? "bob@example.com"}`);
  lines.push(`Subject: ${f.subject ?? `Message ${counter}`}`);
  for (const h of f.headers ?? []) lines.push(h);
  if (!(f.headers ?? []).some((h) => /^content-type:/i.test(h))) lines.push("Content-Type: text/plain; charset=utf-8");
  lines.push("", f.body ?? `Body of message ${counter}.`, "");
  return lines.join("\n") + "\n";
}
