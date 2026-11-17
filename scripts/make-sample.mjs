// Writes a synthetic Gmail-Takeout-style mbox for development and load testing.
//   node scripts/make-sample.mjs <out.mbox> [messages=500] [attachmentKB=40] [attachEvery=8]
// Nothing in it is real mail.
import fs from "node:fs";

const [out, countArg = "500", attKbArg = "40", everyArg = "8"] = process.argv.slice(2);
if (!out) {
  console.error("usage: node scripts/make-sample.mjs <out.mbox> [messages] [attachmentKB] [attachEvery]");
  process.exit(1);
}
const COUNT = parseInt(countArg, 10);
const ATT_BYTES = parseInt(attKbArg, 10) * 1024;
const ATT_EVERY = parseInt(everyArg, 10);

let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

const PEOPLE = [
  ["Priya Raman", "priya.raman@northwind.example"], ["Tom Okafor", "tom@okafor-design.example"], ["Mei Tanaka", "mei.tanaka@harbourline.example"],
  ["Lucas Ferreira", "lucas@ferreira.example"], ["Hannah Schmidt", "h.schmidt@blueridge.example"], ["Billing", "billing@cloudledger.example"],
  ["Sam Whitlock", "sam.whitlock@northwind.example"], ["Aroha Ngata", "aroha@kowhai.example"], ["Newsletter", "news@weeklydigest.example"],
  ["Zoë Lefèvre", "zoe.lefevre@atelier.example"], ["Dmitri Volkov", "dvolkov@harbourline.example"], ["Travel Desk", "bookings@skyways.example"],
  ["Grace O'Neill", "grace.oneill@blueridge.example"], ["Support", "support@cloudledger.example"], ["Yusuf Demir", "yusuf@demir.example"],
];
const ME = ["Jordan Avery", "jordan.avery@example.com"];
const USER_LABELS = ["Work", "Work/Clients", "Work/Clients/Northwind", "Work/Clients/Harbourline", "Receipts", "Travel", "Family", "Projects/Kitchen", "Projects/Website"];
const TOPICS = [
  "Quarterly budget review", "Invoice for March", "Flight confirmation", "Kitchen renovation quote", "Website launch checklist", "Lunch on Thursday",
  "Contract renewal", "Photos from the weekend", "Meeting notes", "Server maintenance window", "Your receipt", "Draft proposal", "Holiday plans",
  "Feedback on the design", "Password reset", "Weekly digest", "Café booking", "Résumé for the open role", "Tax documents", "School newsletter",
];
const WORDS = (
  "the quick review of our plan shows that budget figures need another pass before friday and the client has asked for a revised timeline " +
  "please find attached invoice report schedule photos contract draft agenda minutes proposal estimate receipt itinerary and let me know " +
  "thanks again for your help with this project meeting tomorrow morning afternoon call update status delivery payment confirm booking " +
  "kitchen cabinets tiles website launch domain hosting design feedback colour layout mobile testing deadline holiday flight hotel café"
).split(" ");

const sentence = () => {
  const n = int(6, 18);
  const w = Array.from({ length: n }, () => pick(WORDS)).join(" ");
  return w[0].toUpperCase() + w.slice(1) + ".";
};
const paragraph = () => Array.from({ length: int(2, 5) }, sentence).join(" ");
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const p2 = (n) => String(n).padStart(2, "0");
const rfc = (d) => `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} +0000`;
const env = (d) => `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} +0000 ${d.getUTCFullYear()}`;
const enc = (s) => (/[^\x20-\x7e]/.test(s) ? `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=` : s);
const addr = ([n, a]) => `${/[^\x20-\x7e]/.test(n) ? enc(n) : `"${n}"`} <${a}>`;
const b64 = (buf) => buf.toString("base64").replace(/(.{76})/g, "$1\r\n");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAAMklEQVR42mNkYPhfz0BFwMRAZTBq4KiBowaOGjhq4KiBowaOGjhq4KiBowaOGjgsDQQAS4sCLwDJ5FIAAAAASUVORK5CYII=", "base64");

const fd = fs.openSync(out, "w");
let pending = [];
let pendingBytes = 0;
const write = (s) => {
  pending.push(s);
  pendingBytes += s.length;
  if (pendingBytes > 4 * 1024 * 1024) flush();
};
const flush = () => {
  fs.writeSync(fd, pending.join(""));
  pending = [];
  pendingBytes = 0;
};

const START = Date.UTC(2014, 0, 6, 8, 0, 0);
const SPAN = Date.UTC(2026, 9, 30) - START;
let attBlob = null;
let n = 0;
let thread = 0;

while (n < COUNT) {
  thread++;
  const topic = pick(TOPICS);
  const other = pick(PEOPLE);
  const size = rnd() < 0.6 ? 1 : int(2, 6);
  const labelsBase = [];
  if (rnd() < 0.55) labelsBase.push(pick(USER_LABELS));
  const spam = rnd() < 0.03;
  const trash = !spam && rnd() < 0.03;
  let when = START + Math.floor((n / COUNT) * SPAN) + int(0, 3600_000);
  const ids = [];
  for (let k = 0; k < size && n < COUNT; k++, n++) {
    const mine = k % 2 === 1;
    const from = mine ? ME : other;
    const to = mine ? other : ME;
    when += int(600_000, 86_400_000);
    const d = new Date(when);
    const id = `${thread}.${k}.${n}@mail.example`;
    const labels = spam ? ["Spam"] : trash ? ["Trash"] : [mine ? "Sent" : "Inbox", ...labelsBase];
    if (!spam && !trash) {
      if (rnd() < 0.15) labels.push("Important");
      if (rnd() < 0.05) labels.push("Starred");
      labels.push(rnd() < 0.08 && !mine ? "Unread" : "Opened");
      if (rnd() < 0.1) labels.push(pick(["Category Promotions", "Category Updates", "Category Social"]));
    }
    const subject = (k ? "Re: " : "") + topic + (thread % 7 === 0 ? ` #${thread}` : "");
    const text = Array.from({ length: int(1, 4) }, paragraph).join("\r\n\r\n") + (rnd() < 0.05 ? "\r\nFrom here on, everything is on track." : "") + `\r\n\r\n${from[0].split(" ")[0]}`;
    const html = rnd() < 0.45;
    const attach = ATT_BYTES > 0 && n % ATT_EVERY === 0;
    const inline = html && rnd() < 0.2;
    const remote = html && rnd() < 0.4;

    const h = [
      `From ${1600000000000000000n + BigInt(n)}@xxx ${env(d)}`,
      `X-GM-THRID: ${1600000000000000000n + BigInt(thread)}`,
      `X-Gmail-Labels: ${labels.join(",")}`,
      `Delivered-To: ${ME[1]}`,
      `Received: by 2002:a05:example with SMTP id x${n}; ${rfc(d)}`,
      `Message-ID: <${id}>`,
      `Date: ${rfc(d)}`,
      `From: ${addr(from)}`,
      `To: ${addr(to)}`,
      `Subject: ${enc(subject)}`,
      "MIME-Version: 1.0",
    ];
    if (ids.length) h.push(`In-Reply-To: <${ids[ids.length - 1]}>`, `References: ${ids.map((i) => `<${i}>`).join(" ")}`);
    ids.push(id);

    const textPart = `Content-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${text}\r\n`;
    const htmlBody =
      `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">` +
      text.split("\r\n\r\n").map((p) => `<p>${p}</p>`).join("") +
      (inline ? `<p><img src="cid:logo${n}@mail.example" width="24" height="24" alt="logo"></p>` : "") +
      (remote ? `<p><img src="https://tracker.invalid/open.gif?m=${n}" width="1" height="1"><a href="https://example.com/view/${n}">View online</a></p>` : "") +
      `</div>`;
    const htmlPart = `Content-Type: text/html; charset="UTF-8"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${htmlBody}\r\n`;

    let body;
    let type;
    if (html) {
      const alt = `--alt${n}\r\n${textPart}--alt${n}\r\n${htmlPart}--alt${n}--\r\n`;
      if (inline) {
        type = `multipart/related; boundary="rel${n}"`;
        body = `--rel${n}\r\nContent-Type: multipart/alternative; boundary="alt${n}"\r\n\r\n${alt}--rel${n}\r\nContent-Type: image/png\r\nContent-ID: <logo${n}@mail.example>\r\nContent-Disposition: inline\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(PNG)}\r\n--rel${n}--\r\n`;
      } else {
        type = `multipart/alternative; boundary="alt${n}"`;
        body = alt;
      }
    } else {
      type = null;
      body = textPart;
    }
    if (attach) {
      if (!attBlob || attBlob.length !== ATT_BYTES) {
        attBlob = Buffer.alloc(ATT_BYTES);
        for (let i = 0; i < ATT_BYTES; i++) attBlob[i] = (i * 31 + 7) & 0xff;
        attBlob.write("%PDF-1.4\n");
      }
      const name = pick(["invoice", "report", "itinerary", "contract", "résumé", "quote"]) + `-${n}.` + pick(["pdf", "pdf", "xlsx", "docx", "zip", "jpg"]);
      const inner = type ? `Content-Type: ${type}\r\n\r\n${body}` : body;
      body = `--mix${n}\r\n${inner}--mix${n}\r\nContent-Type: application/octet-stream; name="${enc(name)}"\r\nContent-Disposition: attachment; filename*=UTF-8''${encodeURIComponent(name)}\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(attBlob)}\r\n--mix${n}--\r\n`;
      type = `multipart/mixed; boundary="mix${n}"`;
    }
    const msg = h.join("\r\n") + "\r\n" + (type ? `Content-Type: ${type}\r\n\r\n${body}` : body);
    // Gmail quotes body lines that would read as a separator.
    write(msg.replace(/\r\nFrom /g, "\r\n>From ") + "\r\n");
  }
}
flush();
fs.closeSync(fd);
console.log(`${out}: ${n} messages, ${(fs.statSync(out).size / 1048576).toFixed(1)} MB`);
