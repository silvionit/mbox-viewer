import crypto from "node:crypto";
import {
  Address,
  MimeNode,
  decodeBody,
  decodeCharset,
  decodeText,
  decodeWords,
  estimateSize,
  findPart,
  formatAddresses,
  htmlToText,
  parseAddresses,
  parseDate,
  parseEntity,
} from "./mime";

export interface AttachmentInfo {
  path: string;
  filename: string;
  mime: string;
  size: number;
  inline: boolean;
  cid: string;
}

export interface Summary {
  messageId: string;
  hasRealId: boolean;
  inReplyTo: string;
  references: string[];
  gmailThread: string;
  /** null when the message carries no Gmail label header at all. */
  labels: string[] | null;
  date: number | null;
  dateFallback: boolean;
  from: Address;
  to: string;
  cc: string;
  subject: string;
  text: string;
  snippet: string;
  attachments: AttachmentInfo[];
}

export interface DisplayMessage {
  subject: string;
  from: string;
  to: string;
  cc: string;
  bcc: string;
  replyTo: string;
  date: number | null;
  dateRaw: string;
  labels: string[];
  html: string | null;
  text: string;
  hasRemoteContent: boolean;
  attachments: AttachmentInfo[];
}

const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_INDEX_CHARS = 400_000;
const ESCAPED = Buffer.from("\n>From ", "latin1");

/** Removes the mbox `From ` separator line and undoes `>From ` quoting. */
export function stripEnvelope(data: Buffer): { body: Buffer; fromLine: string } {
  let start = 0;
  while (start < data.length && (data[start] === 0x0a || data[start] === 0x0d)) start++;
  let fromLine = "";
  if (data.length - start >= 5 && data.toString("latin1", start, start + 5) === "From ") {
    let nl = data.indexOf(0x0a, start);
    if (nl === -1) nl = data.length;
    fromLine = data.toString("latin1", start, Math.min(nl, start + 400)).replace(/\r$/, "");
    start = Math.min(nl + 1, data.length);
  }
  let body = data.subarray(start);
  let at = body.indexOf(ESCAPED);
  if (at !== -1) {
    const pieces: Buffer[] = [];
    let from = 0;
    while (at !== -1) {
      pieces.push(body.subarray(from, at + 1));
      from = at + 2;
      at = body.indexOf(ESCAPED, from);
    }
    pieces.push(body.subarray(from));
    body = Buffer.concat(pieces);
  }
  return { body, fromLine };
}

function ids(header: string): string[] {
  return (header.match(/<[^<>\s]+>/g) ?? []).map((s) => s.slice(1, -1));
}

export function parseLabels(header: string): string[] {
  const s = decodeWords(header);
  const out: string[] = [];
  let cur = "";
  let quote = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (quote && s[i + 1] === '"') {
        cur += '"';
        i++;
      } else quote = !quote;
    } else if (c === "," && !quote) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** `From 123@xxx Mon Jan 01 00:00:00 +0000 2024` → epoch ms. */
export function envelopeDate(fromLine: string): number | null {
  const m = /^From \S+\s+(?:[A-Za-z]{3},?\s+)?([A-Za-z]{3})\s+(\d{1,2})\s+(\d\d:\d\d(?::\d\d)?)\s+(?:([+-]\d{4})\s+)?(\d{4})/.exec(fromLine);
  if (!m) return null;
  return parseDate(`${m[2]} ${m[1]} ${m[5]} ${m[3]} ${m[4] ?? "+0000"}`);
}

const EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg",
  "application/pdf": "pdf", "text/calendar": "ics", "text/plain": "txt", "text/html": "html", "message/rfc822": "eml",
  "application/zip": "zip", "text/csv": "csv", "application/json": "json",
};

interface Parts {
  plain: MimeNode[];
  html: MimeNode[];
  attachments: AttachmentInfo[];
  nodes: Map<string, MimeNode>;
}

function collect(node: MimeNode, parts: Parts): void {
  if (node.children.length) {
    for (const c of node.children) collect(c, parts);
    return;
  }
  const isBody = (node.type === "text/plain" || node.type === "text/html") && node.disposition !== "attachment" && !node.filename;
  if (isBody) {
    (node.type === "text/html" ? parts.html : parts.plain).push(node);
    return;
  }
  if (node.type.startsWith("multipart/")) return;
  const inline = !!node.cid && node.type.startsWith("image/") && node.disposition !== "attachment";
  let filename = node.filename;
  if (!filename) {
    const ext = EXT[node.type] ?? "bin";
    filename = node.type === "message/rfc822" ? "message.eml" : `${inline ? "image" : "part"}-${node.path}.${ext}`;
  }
  parts.attachments.push({ path: node.path, filename, mime: node.type, size: estimateSize(node), inline, cid: node.cid });
  parts.nodes.set(node.path, node);
}

function textOf(buf: Buffer, node: MimeNode): string {
  if (node.bodyEnd - node.bodyStart > MAX_TEXT_BYTES) {
    return decodeText(buf, { ...node, bodyEnd: node.bodyStart + MAX_TEXT_BYTES });
  }
  return decodeText(buf, node);
}

function open(buf: Buffer): { root: MimeNode; parts: Parts } {
  const root = parseEntity(buf, 0, buf.length);
  const parts: Parts = { plain: [], html: [], attachments: [], nodes: new Map() };
  collect(root, parts);
  return { root, parts };
}

/** Everything the index needs from one message. `body` must already have its envelope stripped. */
export function summarise(body: Buffer, fromLine = ""): Summary {
  const { root, parts } = open(body);
  const h = root.headers;

  let text = parts.plain.map((n) => textOf(body, n)).join("\n").trim();
  if (!text && parts.html.length) text = htmlToText(parts.html.map((n) => textOf(body, n)).join("\n"));
  if (text.length > MAX_INDEX_CHARS) text = text.slice(0, MAX_INDEX_CHARS);
  // Lone surrogates and NULs make SQLite reject or truncate the string.
  text = text.replace(/\u0000/g, " ").toWellFormed();

  let date = parseDate(h.get("date"));
  let dateFallback = false;
  if (date === null) {
    dateFallback = true;
    date = envelopeDate(fromLine);
    if (date === null) {
      for (const r of h.all("received")) {
        const semi = r.lastIndexOf(";");
        if (semi !== -1) date = parseDate(r.slice(semi + 1));
        if (date !== null) break;
      }
    }
  }

  const from = parseAddresses(h.get("from"))[0] ?? { name: "", address: "" };
  const to = formatAddresses(parseAddresses(h.get("to")));
  const cc = formatAddresses(parseAddresses(h.get("cc")));
  const subject = decodeWords(h.get("subject")).replace(/\s+/g, " ").trim().toWellFormed();

  let messageId = ids(h.get("message-id"))[0] ?? "";
  const hasRealId = !!messageId;
  if (!messageId) {
    // No Message-ID: a stable stand-in so duplicates across overlapping exports still match.
    const basis = `${date ?? ""}|${from.address}|${subject}|${body.length}`;
    messageId = "h:" + crypto.createHash("sha1").update(basis).digest("hex").slice(0, 24);
  }

  return {
    messageId,
    hasRealId,
    inReplyTo: ids(h.get("in-reply-to"))[0] ?? "",
    references: ids(h.get("references")),
    gmailThread: h.get("x-gm-thrid").trim(),
    labels: h.has("x-gmail-labels") ? parseLabels(h.get("x-gmail-labels")) : null,
    date,
    dateFallback,
    from: { name: from.name.toWellFormed(), address: from.address.toWellFormed() },
    to: to.toWellFormed(),
    cc: cc.toWellFormed(),
    subject,
    text,
    snippet: text.replace(/\s+/g, " ").slice(0, 220),
    attachments: parts.attachments.map((a) => ({ ...a, filename: a.filename.toWellFormed() })),
  };
}

// ---------------------------------------------------------------- display

const MAX_INLINE_BYTES = 20 * 1024 * 1024;

/** Removes what must never reach the reading pane. Scripts could not run there anyway — the frame
 *  is sandboxed and its CSP is `default-src 'none'` — but nothing is gained by shipping them. */
export function sanitiseHtml(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*>/gi, "")
    .replace(/<(iframe|frame|frameset|object|embed|applet)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(iframe|frame|object|embed|applet|base|link)\b[^>]*>/gi, "")
    .replace(/<meta\b[^>]*http-equiv[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src|action)\s*=\s*(["']?)\s*javascript:[^"'>\s]*/gi, "$1=$2#");
}

const REMOTE = /(?:src|background|poster)\s*=\s*["']?\s*(?:https?:)?\/\/|url\(\s*["']?\s*(?:https?:)?\/\//i;

export function render(body: Buffer): DisplayMessage {
  const { root, parts } = open(body);
  const h = root.headers;
  const text = parts.plain.map((n) => textOf(body, n)).join("\n\n");
  let html: string | null = null;
  if (parts.html.length) {
    html = sanitiseHtml(parts.html.map((n) => textOf(body, n)).join("<hr>"));
    let budget = MAX_INLINE_BYTES;
    const byCid = new Map(parts.attachments.filter((a) => a.cid).map((a) => [a.cid, a]));
    html = html.replace(/cid:([^"'\s)>]+)/gi, (m, cid: string) => {
      const att = byCid.get(decodeURIComponentSafe(cid));
      const node = att && parts.nodes.get(att.path);
      if (!att || !node || !att.mime.startsWith("image/") || att.size > budget) return m;
      budget -= att.size;
      return `data:${att.mime};base64,${decodeBody(body, node).toString("base64")}`;
    });
  }
  return {
    subject: decodeWords(h.get("subject")).replace(/\s+/g, " ").trim(),
    from: formatAddresses(parseAddresses(h.get("from"))),
    to: formatAddresses(parseAddresses(h.get("to"))),
    cc: formatAddresses(parseAddresses(h.get("cc"))),
    bcc: formatAddresses(parseAddresses(h.get("bcc"))),
    replyTo: formatAddresses(parseAddresses(h.get("reply-to"))),
    date: parseDate(h.get("date")),
    dateRaw: h.get("date"),
    labels: h.has("x-gmail-labels") ? parseLabels(h.get("x-gmail-labels")) : [],
    html,
    text: text || (html ? htmlToText(html) : ""),
    hasRemoteContent: html ? REMOTE.test(html) : false,
    attachments: parts.attachments,
  };
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** The decoded bytes of one attachment, addressed by its part path. */
export function extractPart(body: Buffer, path: string): Buffer | null {
  const node = findPart(parseEntity(body, 0, body.length), path);
  return node ? decodeBody(body, node) : null;
}

/** Raw source as text, for "show original". */
export function rawText(body: Buffer, limit = 3 * 1024 * 1024): { text: string; truncated: boolean } {
  const slice = body.length > limit ? body.subarray(0, limit) : body;
  return { text: decodeCharset(slice, "utf-8"), truncated: body.length > limit };
}
