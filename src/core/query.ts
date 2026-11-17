// Turns what is typed in the search box into an FTS5 MATCH expression plus ordinary SQL conditions.

export interface ParsedQuery {
  /** FTS5 expression for everything that must match, or null when the query is filters only. */
  match: string | null;
  /** FTS5 expressions for excluded terms; each is applied as NOT IN. */
  exclude: string[];
  where: string[];
  params: (string | number)[];
  /** Plain words to highlight in results. */
  terms: string[];
  empty: boolean;
}

const COLUMN: Record<string, string> = {
  from: "sender",
  to: "recipients",
  cc: "recipients",
  subject: "subject",
  filename: "attachments",
  body: "body",
};

function phrase(v: string, prefix = false): string {
  return `"${v.replace(/"/g, '""')}"${prefix ? "*" : ""}`;
}

function parseSize(v: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*([kmg]?)b?$/i.exec(v.trim());
  if (!m) return null;
  const mult = { "": 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[m[2].toLowerCase()] ?? 1;
  return Math.round(parseFloat(m[1]) * mult);
}

/** `2024-03-05`, `2024/3/5` or `2024` → local midnight, epoch ms. */
function parseDay(v: string): number | null {
  const m = /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?$/.exec(v.trim());
  if (!m) return null;
  const d = new Date(parseInt(m[1], 10), m[2] ? parseInt(m[2], 10) - 1 : 0, m[3] ? parseInt(m[3], 10) : 1);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

const hasWord = (s: string) => /[\p{L}\p{N}]/u.test(s);

export function parseQuery(input: string): ParsedQuery {
  const q: ParsedQuery = { match: null, exclude: [], where: [], params: [], terms: [], empty: true };
  const must: string[] = [];
  const re = /(-)?(?:([A-Za-z]+):)?(?:"([^"]*)"?|(\S+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input))) {
    const neg = !!m[1];
    let op = (m[2] ?? "").toLowerCase();
    let val = m[3] ?? m[4] ?? "";
    const quoted = m[3] !== undefined;
    if (!val && !op) continue;
    q.empty = false;
    const not = neg ? "NOT " : "";

    if (op === "has" && /^attachments?$/i.test(val)) {
      q.where.push(`m.has_attach = ${neg ? 0 : 1}`);
      continue;
    }
    if (op === "is") {
      const v = val.toLowerCase();
      if (v === "starred") q.where.push(`m.starred = ${neg ? 0 : 1}`);
      else if (v === "unread") q.where.push(`m.unread = ${neg ? 0 : 1}`);
      else if (v === "read") q.where.push(`m.unread = ${neg ? 1 : 0}`);
      else q.where.push("0");
      continue;
    }
    if (op === "before" || op === "after") {
      const t = parseDay(val);
      if (t === null) q.where.push("0");
      else {
        const cmp = (op === "before") !== neg ? "<" : ">=";
        q.where.push(`m.date ${cmp} ?`);
        q.params.push(t);
      }
      continue;
    }
    if (op === "larger" || op === "smaller") {
      const n = parseSize(val);
      if (n === null) q.where.push("0");
      else {
        const cmp = (op === "larger") !== neg ? ">=" : "<";
        q.where.push(`m.size ${cmp} ?`);
        q.params.push(n);
      }
      continue;
    }
    if (op === "label" || op === "in") {
      q.where.push(
        `${not}EXISTS (SELECT 1 FROM message_folder mf JOIN folder f ON f.id = mf.folder_id
           WHERE mf.message_id = m.id AND (f.full_name = ? COLLATE NOCASE OR f.name = ? COLLATE NOCASE))`,
      );
      q.params.push(val, val);
      continue;
    }
    if (op === "tag") {
      q.where.push(`${not}EXISTS (SELECT 1 FROM message_tag mt JOIN tag t ON t.id = mt.tag_id WHERE mt.message_id = m.id AND t.name = ? COLLATE NOCASE)`);
      q.params.push(val);
      continue;
    }

    let column = COLUMN[op];
    if (op && !column) {
      // Not an operator we know ("http://…", "re:"): search for the text as typed.
      val = `${m[2]}:${val}`;
      op = "";
    }
    const prefix = !quoted && val.length > 1 && val.endsWith("*");
    if (prefix) val = val.slice(0, -1);
    if (!hasWord(val)) continue;
    const expr = (column ? `${column} : ` : "") + phrase(val, prefix);
    if (neg) q.exclude.push(expr);
    else {
      must.push(expr);
      if (!column || column === "subject" || column === "body") {
        for (const w of val.split(/[^\p{L}\p{N}]+/u)) if (w) q.terms.push(w.toLowerCase());
      }
    }
  }
  if (must.length) q.match = must.join(" AND ");
  return q;
}
