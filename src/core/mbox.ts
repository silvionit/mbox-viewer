import fs from "node:fs";

export interface RawMessage {
  /** Absolute byte offset of the message's `From ` line. Exceeds 32 bits on large archives. */
  offset: number;
  length: number;
  /** The message bytes, or only its first part when `truncated`. */
  data: Buffer;
  truncated: boolean;
}

export interface SplitOptions {
  chunkSize?: number;
  /** Messages larger than this are reported with only their head in `data`. */
  maxMessageBytes?: number;
}

const NEEDLE = Buffer.from("\nFrom ", "latin1");
const HEADERISH = /^[\x21-\x39\x3b-\x7e]+:/;

/** A separator is `From <sender> <date>`. Requiring a time or year, and a header on the next line,
 *  keeps a body line that merely starts with "From " from splitting a message in two. */
export function isSeparator(line: string, next: string): boolean {
  if (!line.startsWith("From ")) return false;
  const rest = line.slice(5).trim();
  if (!rest) return false;
  const sp = rest.indexOf(" ");
  if (sp !== -1) {
    const tail = rest.slice(sp + 1);
    if (!/\d\d:\d\d/.test(tail) && !/\b(19|20)\d\d\b/.test(tail)) return false;
  }
  return HEADERISH.test(next) || next.startsWith(">From ");
}

/** Streams an mbox from `start`, yielding one message at a time. Nothing but the current message
 *  and one read chunk is ever held in memory. */
export function* splitMbox(fd: number, size: number, start = 0, opts: SplitOptions = {}): Generator<RawMessage> {
  const chunkSize = opts.chunkSize ?? 8 * 1024 * 1024;
  const maxBytes = opts.maxMessageBytes ?? 192 * 1024 * 1024;
  const HEAD = Math.min(1024 * 1024, maxBytes);

  let buf: Buffer = Buffer.alloc(0);
  let bufStart = start; // absolute offset of buf[0]
  let msgStart = start; // absolute offset of the message being accumulated
  let head: Buffer | null = null; // set once a message outgrows maxBytes
  let readPos = start;
  let scan = 0;
  let eof = start >= size;

  const fill = (): void => {
    const want = Math.min(chunkSize, size - readPos);
    if (want <= 0) {
      eof = true;
      return;
    }
    const chunk = Buffer.allocUnsafe(want);
    const got = fs.readSync(fd, chunk, 0, want, readPos);
    if (got <= 0) {
      eof = true;
      return;
    }
    readPos += got;
    buf = buf.length ? Buffer.concat([buf, chunk.subarray(0, got)]) : chunk.subarray(0, got);
    if (readPos >= size) eof = true;
  };

  const emit = (endInBuf: number): RawMessage | null => {
    const endAbs = bufStart + endInBuf;
    const msg: RawMessage = head
      ? { offset: msgStart, length: endAbs - msgStart, data: head, truncated: true }
      : { offset: msgStart, length: endAbs - msgStart, data: buf.subarray(0, endInBuf), truncated: false };
    buf = buf.subarray(endInBuf);
    bufStart = endAbs;
    msgStart = endAbs;
    head = null;
    scan = 0;
    if (msg.length < 6) return null;
    // Whitespace between messages, or trailing the file, is not a message.
    const probe = msg.data.subarray(0, Math.min(msg.data.length, 256));
    let blank = msg.data.length <= 256;
    if (blank) for (const b of probe) if (b !== 0x0a && b !== 0x0d && b !== 0x20 && b !== 0x09) { blank = false; break; }
    return blank ? null : msg;
  };

  while (true) {
    if (buf.length - scan < NEEDLE.length + 1 && !eof) {
      fill();
      continue;
    }
    const idx = buf.indexOf(NEEDLE, scan);
    if (idx === -1) {
      if (eof) {
        if (buf.length || head) {
          const m = emit(buf.length);
          if (m) yield m;
        }
        return;
      }
      scan = Math.max(0, buf.length - NEEDLE.length);
      if (buf.length > maxBytes || head) {
        // Stop accumulating: keep the head for its headers and only a tail to finish the scan.
        if (!head) head = Buffer.from(buf.subarray(0, HEAD));
        const drop = scan;
        buf = Buffer.from(buf.subarray(drop));
        bufStart += drop;
        scan = 0;
      }
      fill();
      continue;
    }
    const cand = idx + 1;
    let lineEnd = buf.indexOf(0x0a, cand);
    if (lineEnd === -1) {
      if (!eof) {
        scan = idx;
        fill();
        continue;
      }
      lineEnd = buf.length;
    }
    let nextEnd = lineEnd + 1 <= buf.length ? buf.indexOf(0x0a, lineEnd + 1) : -1;
    if (nextEnd === -1) {
      if (!eof) {
        scan = idx;
        fill();
        continue;
      }
      nextEnd = buf.length;
    }
    const line = buf.toString("latin1", cand, Math.min(lineEnd, cand + 400)).replace(/\r$/, "");
    const next = buf.toString("latin1", Math.min(lineEnd + 1, buf.length), Math.min(nextEnd, lineEnd + 401));
    if (isSeparator(line, next)) {
      const m = emit(cand);
      if (m) yield m;
    } else {
      scan = cand;
    }
  }
}

/** Reads `length` bytes at a 64-bit `offset`. */
export function readRange(path: string, offset: number, length: number): Buffer {
  const fd = fs.openSync(path, "r");
  try {
    const out = Buffer.allocUnsafe(length);
    let got = 0;
    while (got < length) {
      const n = fs.readSync(fd, out, got, length - got, offset + got);
      if (n <= 0) break;
      got += n;
    }
    return got === length ? out : out.subarray(0, got);
  } finally {
    fs.closeSync(fd);
  }
}
