// Contacts: every address seen in the archive, with details read from signatures. No AI here.
import type { DB } from "./db";
import { parseAddresses } from "./mime";

const WEBMAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.com.au", "yahoo.co.uk", "ymail.com", "hotmail.com", "hotmail.co.uk",
  "outlook.com", "outlook.com.au", "live.com", "live.com.au", "msn.com", "icloud.com", "me.com", "mac.com", "aol.com",
  "bigpond.com", "bigpond.net.au", "optusnet.com.au", "iinet.net.au", "tpg.com.au", "protonmail.com", "proton.me",
  "gmx.com", "gmx.net", "mail.com", "zoho.com", "yandex.com", "qq.com", "163.com", "fastmail.com", "hey.com",
]);

const SECOND_LEVEL = new Set(["com", "co", "org", "net", "gov", "edu", "ac", "asn", "id", "ltd", "plc"]);

const AUTOMATED = /(^|[._+-])(no-?reply|do-?not-?reply|donotreply|notifications?|notify|alerts?|mailer-daemon|postmaster|bounces?|newsletters?|marketing|updates|receipts?|automated|mailer)([._+-]|@)/i;

export function isAutomated(addr: string): boolean {
  return AUTOMATED.test(addr.toLowerCase());
}

/** A company name guessed from the domain: "acme-group.com.au" → "Acme Group". */
export function companyFromDomain(domain: string): string {
  const d = domain.toLowerCase();
  if (!d || WEBMAIL.has(d)) return "";
  const parts = d.split(".");
  // Drop the public suffix: com, com.au, co.uk, org.nz …
  if (parts.length >= 3 && parts[parts.length - 1].length === 2 && SECOND_LEVEL.has(parts[parts.length - 2])) parts.splice(-2);
  else if (parts.length >= 2) parts.pop();
  const name = parts[parts.length - 1] ?? "";
  return name
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

const QUOTE_START = [
  /^on .{4,200}wrote:?\s*$/i,
  /^-{2,}\s*(original|forwarded) message/i,
  /^_{8,}\s*$/,
  /^from:\s+\S/i,
  /^sent from my /i,
  /^>/,
  /^le .{4,200} a écrit\s*:/i,
  /^am .{4,200} schrieb/i,
];

const SIGNOFF = /^(kind(est)?\s+regards|warm(est)?\s+regards|best\s+regards|regards|best( wishes)?|many thanks|thanks( again| so much)?|thank you|cheers|sincerely|yours (sincerely|faithfully|truly)|br|ta|talk soon|speak soon|all the best|with thanks|respectfully)[,.!]?\s*$/i;

/** The part of a message body the sender wrote, without the quoted reply below it. */
export function ownText(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (QUOTE_START.some((re) => re.test(t))) break;
    // "On Mon, 1 Jan 2024 at 10:00, Alice <a@b.com>" split over two lines.
    if (/^on .{4,120}$/i.test(t) && /wrote:?\s*$/i.test((lines[i + 1] ?? "").trim())) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}

/** The signature block: what follows the last sign-off or "-- ", within the last lines written. */
export function signatureBlock(text: string): string[] {
  const lines = ownText(text)
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const tail = lines.slice(-18);
  let start = -1;
  for (let i = tail.length - 1; i >= 0; i--) {
    const t = tail[i].trim();
    if (t === "--" || t === "-- " || SIGNOFF.test(t)) {
      start = i + 1;
      break;
    }
  }
  if (start === -1) return [];
  return tail
    .slice(start)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 12);
}

export interface SignatureInfo {
  phones: string[];
  websites: string[];
  title: string;
  company: string;
}

const PHONE = /(?:\+|\(?\b0)\d[\d\s().-]{6,18}\d|\b\d{2,4}[\s.-]\d{3,4}[\s.-]\d{3,4}\b/g;
const URL = /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|co|biz|info|au|uk|nz|ph|sg|ca|us|de|fr|app|dev|ai)(?:\.[a-z]{2})?(?:\/[^\s<>"')]*)?/gi;
const TITLE_WORDS = /\b(director|manager|ceo|cfo|cto|coo|founder|co-founder|owner|partner|president|vice|head|lead|officer|engineer|developer|consultant|accountant|analyst|coordinator|co-ordinator|administrator|assistant|specialist|executive|advisor|adviser|principal|associate|supervisor|representative|agent|architect|designer|recruiter|teacher|lawyer|solicitor|nurse|doctor|sales|marketing|operations|finance|hr|support|account)\b/i;

function looksLikeName(line: string, name: string): boolean {
  if (!name) return false;
  const l = line.toLowerCase();
  const parts = name.toLowerCase().split(/[\s,]+/).filter((p) => p.length > 1);
  return parts.length > 0 && parts.some((p) => l.includes(p)) && line.length <= name.length + 12;
}

export function parseSignature(block: string[], name = ""): SignatureInfo {
  const phones: string[] = [];
  const websites: string[] = [];
  let title = "";
  let company = "";
  const plain: string[] = [];
  for (const line of block) {
    if (/\bfax\b|(?:^|[^a-z])f\s*:/i.test(line) && !/\b(mob|mobile|ph|phone|tel)\b|(?:^|[^a-z])[mtp]\s*:/i.test(line)) continue;
    let hit = false;
    for (const m of line.match(PHONE) ?? []) {
      const digits = m.replace(/\D/g, "");
      if (digits.length < 8 || digits.length > 15) continue;
      if (/^(19|20)\d{2}$/.test(m.trim())) continue;
      const clean = m.replace(/\s+/g, " ").trim();
      if (!phones.includes(clean)) phones.push(clean);
      hit = true;
    }
    for (const m of line.replace(/\S+@\S+/g, " ").match(URL) ?? []) {
      const u = m.replace(/[.,;]+$/, "");
      if (!/[a-z]/i.test(u.split(".")[0])) continue;
      if (!websites.includes(u)) websites.push(u);
      hit = true;
    }
    if (!hit && !/@/.test(line)) plain.push(line);
  }
  // Title and company: short plain lines after the name.
  const nameAt = plain.findIndex((l) => looksLikeName(l, name));
  const rest = (nameAt >= 0 ? plain.slice(nameAt + 1) : plain).filter((l) => l.length <= 70 && !/\d{4,}/.test(l) && !looksLikeName(l, name));
  for (const l of rest) {
    if (!title && TITLE_WORDS.test(l)) {
      // "Sales Manager | Acme Pty Ltd"
      const [a, b] = l.split(/\s+[|·•–—]\s+|\s+-\s+|,\s+(?=[A-Z])/);
      title = a.trim();
      if (b && !company) company = b.trim();
    } else if (!company && (title || nameAt >= 0) && /^[A-Z0-9]/.test(l) && l.split(/\s+/).length <= 7) company = l.trim();
    if (title && company) break;
  }
  return { phones: phones.slice(0, 4), websites: websites.slice(0, 3), title, company };
}

/** Updates the contacts table for one indexed message. Called inside the indexer's transaction. */
export class ContactWriter {
  private st;

  constructor(private db: DB) {
    this.st = {
      from: db.prepare(
        `INSERT INTO contact(addr, name, domain, from_count, to_count, first_date, last_date, automated) VALUES(?,?,?,1,0,?,?,?)
         ON CONFLICT(addr) DO UPDATE SET from_count = from_count + 1,
           name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE name END,
           first_date = CASE WHEN excluded.first_date IS NULL THEN first_date WHEN first_date IS NULL OR excluded.first_date < first_date THEN excluded.first_date ELSE first_date END,
           last_date = CASE WHEN excluded.last_date IS NULL THEN last_date WHEN last_date IS NULL OR excluded.last_date > last_date THEN excluded.last_date ELSE last_date END`,
      ),
      to: db.prepare(
        `INSERT INTO contact(addr, name, domain, from_count, to_count, first_date, last_date, automated) VALUES(?,?,?,0,1,?,?,?)
         ON CONFLICT(addr) DO UPDATE SET to_count = to_count + 1,
           name = CASE WHEN name = '' THEN excluded.name ELSE name END,
           first_date = CASE WHEN excluded.first_date IS NULL THEN first_date WHEN first_date IS NULL OR excluded.first_date < first_date THEN excluded.first_date ELSE first_date END,
           last_date = CASE WHEN excluded.last_date IS NULL THEN last_date WHEN last_date IS NULL OR excluded.last_date > last_date THEN excluded.last_date ELSE last_date END`,
      ),
      sigDate: db.prepare("SELECT sig_date FROM contact WHERE addr = ?").pluck(),
      sig: db.prepare("UPDATE contact SET phones = ?, websites = ?, title = ?, company = ?, sig_message_id = ?, sig_date = ? WHERE addr = ?"),
    };
  }

  add(messageId: number, date: number | null, from: { name: string; address: string }, to: string, cc: string, text: string): void {
    const fromAddr = from.address.toLowerCase();
    if (fromAddr.includes("@")) {
      const domain = fromAddr.slice(fromAddr.lastIndexOf("@") + 1);
      this.st.from.run(fromAddr, from.name.slice(0, 200), domain, date, date, isAutomated(fromAddr) ? 1 : 0);
      const known = this.st.sigDate.get(fromAddr) as number | null | undefined;
      if (text && (known == null || (date ?? 0) >= known)) {
        const sig = parseSignature(signatureBlock(text.slice(0, 200_000)), from.name);
        if (sig.phones.length || sig.websites.length || sig.title || sig.company) {
          this.st.sig.run(JSON.stringify(sig.phones), JSON.stringify(sig.websites), sig.title, sig.company, messageId, date ?? 0, fromAddr);
        }
      }
    }
    const seen = new Set<string>([fromAddr]);
    for (const a of [...parseAddresses(to), ...parseAddresses(cc)]) {
      const addr = a.address.toLowerCase();
      if (!addr.includes("@") || seen.has(addr) || addr.length > 200) continue;
      seen.add(addr);
      this.st.to.run(addr, a.name.slice(0, 200), addr.slice(addr.lastIndexOf("@") + 1), date, date, isAutomated(addr) ? 1 : 0);
    }
  }
}

/**
 * Fills the contacts table from messages already indexed, a slice at a time. The cursor and the
 * upper bound live in `setting`, so the work resumes after a restart. Returns true when finished.
 */
export function backfillContacts(db: DB, slice = 2000): { done: boolean; processed: number; total: number } {
  const get = (k: string) => db.prepare("SELECT value FROM setting WHERE key = ?").pluck().get(k) as string | undefined;
  const set = db.prepare("INSERT INTO setting(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  let upto = Number(get("contacts_upto") ?? -1);
  if (upto < 0) return { done: true, processed: 0, total: 0 };
  const cursor = Number(get("contacts_cursor") ?? 0);
  const rows = db
    .prepare(
      `SELECT m.id, m.date, m.from_name AS fromName, m.from_addr AS fromAddr, m.to_text AS toText, m.cc_text AS ccText, f.body
       FROM message m LEFT JOIN message_fts f ON f.rowid = m.id
       WHERE m.id > ? AND m.id <= ? AND m.dup_of IS NULL ORDER BY m.id LIMIT ?`,
    )
    .all(cursor, upto, slice) as { id: number; date: number | null; fromName: string; fromAddr: string; toText: string; ccText: string; body: string | null }[];
  const w = new ContactWriter(db);
  db.transaction(() => {
    for (const r of rows) w.add(r.id, r.date, { name: r.fromName, address: r.fromAddr }, r.toText, r.ccText, r.body ?? "");
    if (rows.length < slice) {
      set.run("contacts_upto", "-1");
      set.run("contacts_cursor", "0");
    } else set.run("contacts_cursor", String(rows[rows.length - 1].id));
  })();
  const total = db.prepare("SELECT COUNT(*) FROM message WHERE id <= ? AND dup_of IS NULL").pluck().get(upto) as number;
  const processed = rows.length ? (db.prepare("SELECT COUNT(*) FROM message WHERE id <= ? AND dup_of IS NULL").pluck().get(rows[rows.length - 1].id) as number) : total;
  return { done: rows.length < slice, processed, total };
}

/** Empties the contacts table and schedules a rebuild from everything indexed so far. */
export function scheduleContactsRebuild(db: DB): void {
  const max = (db.prepare("SELECT COALESCE(MAX(id), 0) FROM message").pluck().get() as number) ?? 0;
  const set = db.prepare("INSERT INTO setting(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  db.prepare("DELETE FROM contact").run();
  set.run("contacts_upto", String(max));
  set.run("contacts_cursor", "0");
}
