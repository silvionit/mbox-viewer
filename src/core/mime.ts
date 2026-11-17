// A small MIME reader that works on byte ranges of one Buffer and never copies a part unless it is
// asked to decode it. Indexing 14 GB of mail must not base64-decode every attachment just to learn
// its name, which is what a general-purpose parser does.

export interface Address {
  name: string;
  address: string;
}

export class Headers {
  private map = new Map<string, string[]>();
  add(name: string, value: string): void {
    const k = name.toLowerCase();
    const list = this.map.get(k);
    if (list) list.push(value);
    else this.map.set(k, [value]);
  }
  get(name: string): string {
    return this.map.get(name.toLowerCase())?.[0] ?? "";
  }
  all(name: string): string[] {
    return this.map.get(name.toLowerCase()) ?? [];
  }
  has(name: string): boolean {
    return this.map.has(name.toLowerCase());
  }
}

export interface MimeNode {
  path: string;
  headers: Headers;
  type: string;
  params: Record<string, string>;
  disposition: string;
  filename: string;
  encoding: string;
  cid: string;
  bodyStart: number;
  bodyEnd: number;
  children: MimeNode[];
}

// ---------------------------------------------------------------- charsets

const decoders = new Map<string, TextDecoder | null>();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
const latin1 = new TextDecoder("windows-1252");

const CHARSET_ALIASES: Record<string, string> = {
  utf8: "utf-8",
  "us-ascii": "utf-8",
  ascii: "utf-8",
  "ansi_x3.4-1968": "utf-8",
  cp932: "shift_jis",
  "ms932": "shift_jis",
  "windows-31j": "shift_jis",
  cp936: "gbk",
  cp949: "euc-kr",
  cp950: "big5",
  "iso-8859-8-i": "iso-8859-8",
  "unicode-1-1-utf-8": "utf-8",
};

const LATIN_LIKE = new Set(["iso-8859-1", "windows-1252", "latin1", "cp1252", "iso8859-1", "iso_8859-1"]);

function hasHighByte(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) if (bytes[i] >= 0x80) return true;
  return false;
}

/** Decode bytes in a declared charset, surviving charsets that are unknown or simply wrong. */
export function decodeCharset(bytes: Uint8Array, charset: string): string {
  let label = (charset || "utf-8").trim().toLowerCase().replace(/^["']|["']$/g, "");
  const star = label.indexOf("*");
  if (star > 0) label = label.slice(0, star);
  label = CHARSET_ALIASES[label] ?? label;

  if (label === "utf-8") {
    try {
      return strictUtf8.decode(bytes);
    } catch {
      return latin1.decode(bytes);
    }
  }
  // Mail that says Latin-1 but is valid multi-byte UTF-8 is far more often mislabelled UTF-8 than
  // genuine Latin-1 that happens to form valid sequences.
  if (LATIN_LIKE.has(label) && hasHighByte(bytes)) {
    try {
      return strictUtf8.decode(bytes);
    } catch {
      return latin1.decode(bytes);
    }
  }
  let dec = decoders.get(label);
  if (dec === undefined) {
    try {
      dec = new TextDecoder(label);
    } catch {
      dec = null;
    }
    decoders.set(label, dec);
  }
  if (dec) return dec.decode(bytes);
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return latin1.decode(bytes);
  }
}

// ---------------------------------------------------------------- headers

/** Offsets of the end of the header block and the start of the body. */
export function findHeaderEnd(buf: Buffer, start: number, end: number): { headerEnd: number; bodyStart: number } {
  if (start >= end) return { headerEnd: start, bodyStart: start };
  if (buf[start] === 0x0a) return { headerEnd: start, bodyStart: start + 1 };
  if (buf[start] === 0x0d && buf[start + 1] === 0x0a) return { headerEnd: start, bodyStart: start + 2 };
  let i = start;
  while (i < end) {
    const nl = buf.indexOf(0x0a, i);
    if (nl === -1 || nl >= end) break;
    const next = nl + 1;
    if (next < end && buf[next] === 0x0a) return { headerEnd: next, bodyStart: next + 1 };
    if (next + 1 < end && buf[next] === 0x0d && buf[next + 1] === 0x0a) return { headerEnd: next, bodyStart: next + 2 };
    i = next;
  }
  return { headerEnd: end, bodyStart: end };
}

export function parseHeaders(buf: Buffer, start: number, end: number): Headers {
  const headers = new Headers();
  const bytes = buf.subarray(start, end);
  let text: string;
  try {
    text = strictUtf8.decode(bytes);
  } catch {
    text = latin1.decode(bytes);
  }
  const lines = text.split(/\r?\n/);
  let name = "";
  let value = "";
  const flush = () => {
    if (name) headers.add(name, value.trim());
    name = "";
    value = "";
  };
  for (const line of lines) {
    if (line === "") continue;
    if ((line[0] === " " || line[0] === "\t") && name) {
      value += " " + line.trim();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    flush();
    name = line.slice(0, colon).trim();
    value = line.slice(colon + 1);
  }
  flush();
  return headers;
}

function qDecode(s: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "_") out.push(0x20);
    else if (c === "=" && i + 2 < s.length + 0 && /^[0-9A-Fa-f]{2}$/.test(s.substr(i + 1, 2))) {
      out.push(parseInt(s.substr(i + 1, 2), 16));
      i += 2;
    } else out.push(s.charCodeAt(i) & 0xff);
  }
  return Uint8Array.from(out);
}

/** RFC 2047 encoded words. Adjacent words in one charset are joined before decoding, because
 *  encoders split multi-byte characters across words. */
export function decodeWords(input: string): string {
  if (!input || input.indexOf("=?") === -1) return input;
  const s = input.replace(/(\?=)\s+(?==\?)/g, "$1");
  const re = /=\?([^?\s]+)\?([bBqQ])\?([^?]*)\?=/g;
  let out = "";
  let last = 0;
  let pendingCharset = "";
  let pending: Uint8Array[] = [];
  const flush = () => {
    if (!pending.length) return;
    out += decodeCharset(Buffer.concat(pending), pendingCharset);
    pending = [];
  };
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) {
      flush();
      out += s.slice(last, m.index);
    }
    const charset = m[1].toLowerCase();
    if (pending.length && charset !== pendingCharset) flush();
    pendingCharset = charset;
    try {
      pending.push(m[2].toLowerCase() === "b" ? Buffer.from(m[3], "base64") : qDecode(m[3]));
    } catch {
      flush();
      out += m[0];
    }
    last = m.index + m[0].length;
  }
  flush();
  out += s.slice(last);
  return out;
}

/** `text/plain; charset="x"; name*=utf-8''a%20b` → value plus decoded parameters. */
export function parseParams(header: string): { value: string; params: Record<string, string> } {
  const params: Record<string, string> = {};
  let i = header.indexOf(";");
  const value = (i === -1 ? header : header.slice(0, i)).trim().toLowerCase();
  if (i === -1) return { value, params };
  const raw: Record<string, string> = {};
  const n = header.length;
  while (i < n) {
    i++;
    while (i < n && /\s/.test(header[i])) i++;
    let k = "";
    while (i < n && header[i] !== "=" && header[i] !== ";") k += header[i++];
    k = k.trim().toLowerCase();
    let v = "";
    if (header[i] === "=") {
      i++;
      while (i < n && /\s/.test(header[i])) i++;
      if (header[i] === '"') {
        i++;
        while (i < n && header[i] !== '"') {
          if (header[i] === "\\" && i + 1 < n) i++;
          v += header[i++];
        }
        i++;
        while (i < n && header[i] !== ";") i++;
      } else {
        while (i < n && header[i] !== ";") v += header[i++];
        v = v.trim();
      }
    }
    if (k) raw[k] = v;
  }
  const pct = (s: string, charset: string) => {
    const bytes: number[] = [];
    for (let j = 0; j < s.length; j++) {
      if (s[j] === "%" && /^[0-9A-Fa-f]{2}$/.test(s.substr(j + 1, 2))) {
        bytes.push(parseInt(s.substr(j + 1, 2), 16));
        j += 2;
      } else bytes.push(s.charCodeAt(j) & 0xff);
    }
    return decodeCharset(Uint8Array.from(bytes), charset || "utf-8");
  };
  const continued = new Map<string, { idx: number; v: string; ext: boolean }[]>();
  for (const [k, v] of Object.entries(raw)) {
    const m = /^([^*]+)\*(\d+)?(\*)?$/.exec(k);
    if (!m) {
      if (!(k in params)) params[k] = decodeWords(v);
      continue;
    }
    const list = continued.get(m[1]) ?? [];
    list.push({ idx: m[2] ? parseInt(m[2], 10) : 0, v, ext: m[2] ? !!m[3] : true });
    continued.set(m[1], list);
  }
  for (const [k, list] of continued) {
    list.sort((a, b) => a.idx - b.idx);
    let charset = "";
    let result = "";
    list.forEach((seg, n2) => {
      let v = seg.v;
      if (seg.ext) {
        if (n2 === 0) {
          const m = /^([^']*)'[^']*'(.*)$/.exec(v);
          if (m) {
            charset = m[1];
            v = m[2];
          }
        }
        result += pct(v, charset);
      } else result += v;
    });
    params[k] = result;
  }
  return { value, params };
}

function splitTopLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote = false;
  let angle = 0;
  let paren = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      cur += c;
      if (c === "\\" && i + 1 < s.length) cur += s[++i];
      else if (c === '"') quote = false;
      continue;
    }
    if (c === '"') quote = true;
    else if (c === "<") angle++;
    else if (c === ">") angle = Math.max(0, angle - 1);
    else if (c === "(") paren++;
    else if (c === ")") paren = Math.max(0, paren - 1);
    if (c === sep && !angle && !paren) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

export function parseAddresses(header: string): Address[] {
  const out: Address[] = [];
  if (!header) return out;
  for (let part of splitTopLevel(header, ",")) {
    part = part.trim();
    if (!part) continue;
    // Group syntax: "Team: a@x, b@y;" — keep the members, drop the label.
    const group = /^[^<"@]*:(.*)$/.exec(part);
    if (group) part = group[1];
    part = part.replace(/;\s*$/, "").trim();
    if (!part) continue;
    const m = /^(.*)<([^>]*)>[^<]*$/.exec(part);
    if (m) {
      let name = m[1].trim();
      if (name.startsWith('"') && name.endsWith('"') && name.length >= 2) name = name.slice(1, -1).replace(/\\(.)/g, "$1");
      out.push({ name: decodeWords(name).trim(), address: m[2].trim().toLowerCase() });
    } else {
      const bare = part.replace(/\([^)]*\)/g, "").trim();
      if (bare.includes("@")) out.push({ name: "", address: bare.toLowerCase() });
      else if (bare) out.push({ name: decodeWords(bare), address: "" });
    }
  }
  return out;
}

export function formatAddresses(list: Address[]): string {
  return list.map((a) => (a.name && a.address ? `${a.name} <${a.address}>` : a.address || a.name)).join(", ");
}

const MIN_DATE = Date.UTC(1971, 0, 1);

/** Milliseconds since the epoch, or null when the header is missing or nonsense. */
export function parseDate(header: string): number | null {
  if (!header) return null;
  let s = header.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  let t = Date.parse(s);
  if (Number.isNaN(t)) {
    s = s.replace(/^[A-Za-z]{3,9},?\s*/, "").replace(/\b(UT|GMT)\b.*$/, "+0000");
    t = Date.parse(s);
  }
  if (Number.isNaN(t)) return null;
  if (t < MIN_DATE || t > Date.now() + 2 * 86400_000) return null;
  return t;
}

// ---------------------------------------------------------------- structure

function stripTrailingNewline(buf: Buffer, start: number, end: number): number {
  if (end > start && buf[end - 1] === 0x0a) {
    end--;
    if (end > start && buf[end - 1] === 0x0d) end--;
  }
  return end;
}

export function parseEntity(buf: Buffer, start: number, end: number, path = "1", depth = 0): MimeNode {
  const { headerEnd, bodyStart } = findHeaderEnd(buf, start, end);
  const headers = parseHeaders(buf, start, headerEnd);
  const ct = parseParams(headers.get("content-type") || "text/plain");
  const cd = parseParams(headers.get("content-disposition"));
  const node: MimeNode = {
    path,
    headers,
    type: ct.value || "text/plain",
    params: ct.params,
    disposition: cd.value,
    filename: (cd.params.filename || ct.params.name || "").replace(/[\r\n\t]+/g, " ").trim(),
    encoding: headers.get("content-transfer-encoding").trim().toLowerCase(),
    cid: headers.get("content-id").replace(/^<|>$/g, "").trim(),
    bodyStart,
    bodyEnd: end,
    children: [],
  };
  const boundary = ct.params.boundary;
  if (node.type.startsWith("multipart/") && boundary && depth < 24) {
    const delim = Buffer.from("--" + boundary, "latin1");
    let pos = bodyStart;
    let partStart = -1;
    let n = 0;
    while (pos < end) {
      const at = buf.indexOf(delim, pos);
      if (at === -1 || at >= end) break;
      pos = at + delim.length;
      if (at !== bodyStart && buf[at - 1] !== 0x0a) continue;
      if (partStart !== -1) {
        const partEnd = stripTrailingNewline(buf, partStart, at);
        node.children.push(parseEntity(buf, partStart, Math.max(partStart, partEnd), `${path}.${++n}`, depth + 1));
      }
      const closing = buf[pos] === 0x2d && buf[pos + 1] === 0x2d;
      if (closing) {
        partStart = -1;
        break;
      }
      const nl = buf.indexOf(0x0a, pos);
      if (nl === -1 || nl >= end) {
        partStart = -1;
        break;
      }
      partStart = nl + 1;
    }
    // A truncated message has no closing delimiter; keep what there is.
    if (partStart !== -1 && partStart < end) {
      node.children.push(parseEntity(buf, partStart, end, `${path}.${++n}`, depth + 1));
    }
    if (!node.children.length) node.type = "text/plain";
  }
  return node;
}

export function findPart(node: MimeNode, path: string): MimeNode | null {
  if (node.path === path) return node;
  for (const c of node.children) {
    if (path === c.path || path.startsWith(c.path + ".")) {
      const hit = findPart(c, path);
      if (hit) return hit;
    }
  }
  return null;
}

export function decodeQuotedPrintable(buf: Buffer, start: number, end: number): Buffer {
  const out = Buffer.allocUnsafe(end - start);
  let o = 0;
  const hex = (c: number) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);
  for (let i = start; i < end; i++) {
    const c = buf[i];
    if (c !== 0x3d) {
      out[o++] = c;
      continue;
    }
    if (i + 1 < end && buf[i + 1] === 0x0a) {
      i += 1;
      continue;
    }
    if (i + 2 < end && buf[i + 1] === 0x0d && buf[i + 2] === 0x0a) {
      i += 2;
      continue;
    }
    if (i + 2 < end) {
      const h = hex(buf[i + 1]);
      const l = hex(buf[i + 2]);
      if (h >= 0 && l >= 0) {
        out[o++] = (h << 4) | l;
        i += 2;
        continue;
      }
    }
    out[o++] = c;
  }
  return out.subarray(0, o);
}

/** The part's content with its transfer encoding removed. */
export function decodeBody(buf: Buffer, node: MimeNode): Buffer {
  const { bodyStart: s, bodyEnd: e } = node;
  if (node.encoding === "base64") return Buffer.from(buf.toString("latin1", s, e), "base64");
  if (node.encoding === "quoted-printable") return decodeQuotedPrintable(buf, s, e);
  return buf.subarray(s, e);
}

export function decodeText(buf: Buffer, node: MimeNode): string {
  return decodeCharset(decodeBody(buf, node), node.params.charset || "utf-8");
}

/** Decoded size without decoding: base64 is 57 bytes per 78-byte line. */
export function estimateSize(node: MimeNode): number {
  const len = node.bodyEnd - node.bodyStart;
  return node.encoding === "base64" ? Math.round(len * (57 / 78)) : len;
}

// ---------------------------------------------------------------- html → text

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", trade: "™",
  hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•",
  middot: "·", euro: "€", pound: "£", yen: "¥", cent: "¢", deg: "°", laquo: "«", raquo: "»",
  zwnj: "", zwj: "", shy: "", ensp: " ", emsp: " ", thinsp: " ",
};

export function decodeEntities(s: string): string {
  if (s.indexOf("&") === -1) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "";
      try {
        return String.fromCodePoint(code);
      } catch {
        return "";
      }
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/blockquote|\/table)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ");
  s = decodeEntities(s);
  return s
    .replace(/[ \t ​‌͏﻿]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
