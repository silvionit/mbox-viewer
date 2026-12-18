// The mail tools the AI works through. Shared by the panel (in the AI worker) and the MCP server.
import fs from "node:fs";
import path from "node:path";
import type { DB } from "./db";
import { Store, safeFileName, uniquePath } from "./store";

export type ToolProfile = "panel" | "desktop";

export interface ToolDef {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
}

export interface ToolResult {
  text: string;
  /** A file the tool wrote, so the panel can show it. */
  file?: string;
  /** A scan the tool proposed. */
  jobId?: number;
}

const SEARCH_HELP =
  "Search syntax: plain words match anywhere (all words must match); \"quoted phrase\"; from:, to:, cc:, subject:, " +
  "filename:, body:; label:Name (Gmail label); tag:; has:attachment; is:starred / is:unread; before:YYYY-MM-DD, " +
  "after:YYYY-MM-DD; larger:5M, smaller:100K; -word excludes; word* matches a prefix. An empty search matches everything.";

const DEFS: (ToolDef & { profiles: ToolProfile[] })[] = [
  {
    name: "archive_overview",
    description: "Summary of the whole email archive: sources, message count, date range, top senders and labels. A good first call.",
    input_schema: { type: "object", properties: {} },
    profiles: ["panel", "desktop"],
  },
  {
    name: "search_messages",
    description: `Search the archive and list matching messages, newest first, with id, date, from, to, subject and a snippet. ${SEARCH_HELP}`,
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search in the syntax above" },
        limit: { type: "integer", description: "1 to 100, default 25" },
        offset: { type: "integer", description: "For paging, default 0" },
        sort: { type: "string", enum: ["newest", "oldest"], description: "Default newest" },
      },
      required: ["query"],
    },
    profiles: ["panel", "desktop"],
  },
  {
    name: "count_messages",
    description: `Count messages matching a search, optionally grouped by sender, domain, year, month or label. ${SEARCH_HELP}`,
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string" },
        group_by: { type: "string", enum: ["none", "sender", "domain", "year", "month", "label"] },
        limit: { type: "integer", description: "Groups to return, default 50, at most 500" },
      },
      required: ["query"],
    },
    profiles: ["panel", "desktop"],
  },
  {
    name: "read_message",
    description: "Read one message: headers, labels, attachment names and body text.",
    input_schema: {
      type: "object",
      properties: { id: { type: "integer" }, max_chars: { type: "integer", description: "Body text limit, default 12000" } },
      required: ["id"],
    },
    profiles: ["panel", "desktop"],
  },
  {
    name: "read_thread",
    description: "Read a whole conversation, oldest first. Give the id of any message in it.",
    input_schema: {
      type: "object",
      properties: { message_id: { type: "integer" }, max_chars: { type: "integer", description: "Total text limit, default 30000" } },
      required: ["message_id"],
    },
    profiles: ["panel", "desktop"],
  },
  {
    name: "find_contacts",
    description:
      "Look up people in the contacts table built from every message: name, email, company, title, phone numbers, websites, message counts and dates. " +
      "filter: people (default, leaves out automated senders), written (people the owner has written to), phone (has a phone number), all.",
    input_schema: {
      type: "object",
      properties: {
        search: { type: "string", description: "Matches name, email, company or title" },
        domain: { type: "string", description: "Only this email domain, e.g. acme.com" },
        filter: { type: "string", enum: ["people", "written", "phone", "all"] },
        sort: { type: "string", enum: ["messages", "name", "company", "last"] },
        limit: { type: "integer", description: "Default 50, at most 500" },
        offset: { type: "integer" },
      },
    },
    profiles: ["panel", "desktop"],
  },
  {
    name: "export_contacts_csv",
    description: "Write the contacts table (optionally filtered as in find_contacts) to a CSV file in the user's save folder. Use this for long contact lists.",
    input_schema: {
      type: "object",
      properties: {
        filename: { type: "string" },
        search: { type: "string" },
        domain: { type: "string" },
        filter: { type: "string", enum: ["people", "written", "phone", "all"] },
      },
      required: ["filename"],
    },
    profiles: ["panel", "desktop"],
  },
  {
    name: "list_labels",
    description: "Folders and Gmail labels with message counts.",
    input_schema: { type: "object", properties: {} },
    profiles: ["panel", "desktop"],
  },
  {
    name: "save_file",
    description: "Save a report, list or table as a file in the user's save folder. Use .md for reports, .csv for tables, or .txt, .html, .json.",
    input_schema: {
      type: "object",
      properties: { filename: { type: "string", description: "e.g. acme-issues.md" }, content: { type: "string" } },
      required: ["filename", "content"],
    },
    profiles: ["panel", "desktop"],
  },
  {
    name: "start_scan",
    description:
      "Propose a scan: the app sends every message matching the search (empty = the whole archive) through the AI in chunks and stores what the " +
      "instruction extracts from each, as items with the given fields. Use it when a question needs every matching message read, not a sample. " +
      "The user sees how many messages it covers and must press Start; when it finishes you are told, and can read the results.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short name for the scan" },
        query: { type: "string", description: "Which messages, in the search syntax. Narrow it as far as the question allows." },
        instruction: { type: "string", description: "What to extract from each message. Messages with nothing relevant yield no items." },
        fields: { type: "array", items: { type: "string" }, description: "Field names for each item, e.g. [\"name\", \"company\", \"issue\"]" },
      },
      required: ["title", "query", "instruction", "fields"],
    },
    profiles: ["panel"],
  },
  {
    name: "scan_status",
    description: "State of a scan: waiting, running, paused, done; how many messages are done and how many items were found.",
    input_schema: { type: "object", properties: { scan_id: { type: "integer" } }, required: ["scan_id"] },
    profiles: ["panel"],
  },
  {
    name: "read_scan_results",
    description: "Read the items a scan extracted, each with the message id it came from.",
    input_schema: {
      type: "object",
      properties: { scan_id: { type: "integer" }, offset: { type: "integer" }, limit: { type: "integer", description: "Default 200, at most 1000" } },
      required: ["scan_id"],
    },
    profiles: ["panel"],
  },
  {
    name: "export_scan_csv",
    description: "Write every item a scan extracted to a CSV file in the user's save folder, without retyping them.",
    input_schema: { type: "object", properties: { scan_id: { type: "integer" }, filename: { type: "string" } }, required: ["scan_id", "filename"] },
    profiles: ["panel"],
  },
];

export function toolDefs(profile: ToolProfile): ToolDef[] {
  return DEFS.filter((d) => d.profiles.includes(profile)).map(({ profiles, ...d }) => d);
}

const day = (t: number | null | undefined) => (t ? new Date(t).toISOString().slice(0, 10) : "undated");
const stamp = (t: number | null | undefined) => (t ? new Date(t).toISOString().slice(0, 16).replace("T", " ") : "undated");
const int = (v: unknown, d: number, lo: number, hi: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
};
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + `\n[… ${s.length - n} more characters]` : s);

export function csv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    const s = v == null ? "" : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

const ALLOWED_EXT = new Set([".md", ".csv", ".txt", ".html", ".json", ".tsv"]);

/** Writes into the save folder only, never anywhere else. */
export function writeSafe(dir: string, filename: string, content: string, defaultExt = ".md"): string {
  // Either separator, on any system: a name like "..\\x" must not climb out of the folder on a Mac.
  let name = safeFileName(String(filename || "report").split(/[\\/]/).pop() || "report", "report");
  if (!ALLOWED_EXT.has(path.extname(name).toLowerCase())) name += defaultExt;
  fs.mkdirSync(dir, { recursive: true });
  const p = uniquePath(dir, name);
  fs.writeFileSync(p, content);
  return p;
}

export interface ToolContext {
  saveDir: string;
  chatId: number | null;
  provider: string;
  scanModel: string;
  cap: number;
}

export class MailTools {
  private store: Store;

  constructor(
    private db: DB,
    private profile: ToolProfile,
    private ctx: ToolContext,
  ) {
    this.store = new Store(db);
  }

  setContext(ctx: Partial<ToolContext>): void {
    this.ctx = { ...this.ctx, ...ctx };
  }

  run(name: string, input: Record<string, any>): ToolResult {
    if (!DEFS.some((d) => d.name === name && d.profiles.includes(this.profile))) return { text: `Unknown tool: ${name}` };
    try {
      return (this as any)["t_" + name](input ?? {});
    } catch (e) {
      return { text: `Error: ${String((e as Error).message ?? e)}` };
    }
  }

  private t_archive_overview(): ToolResult {
    const db = this.db;
    const sources = this.store.listSources();
    const total = db.prepare("SELECT COUNT(*) FROM message WHERE dup_of IS NULL").pluck().get() as number;
    const range = db.prepare("SELECT MIN(date) AS a, MAX(date) AS b FROM message WHERE date IS NOT NULL").get() as { a: number; b: number };
    const top = db.prepare("SELECT addr, name, count FROM sender ORDER BY count DESC LIMIT 15").all() as { addr: string; name: string; count: number }[];
    const labels = db
      .prepare("SELECT full_name AS name, SUM(count) AS n FROM folder WHERE kind IN ('system','label') GROUP BY full_name ORDER BY n DESC LIMIT 25")
      .all() as { name: string; n: number }[];
    const contacts = this.store.contactsStatus();
    const lines = [
      `Messages: ${total} (duplicates across sources counted once)`,
      `Dates: ${day(range.a)} to ${day(range.b)}`,
      `Sources: ${sources.map((s) => `${s.name} (${s.messageCount} messages, ${s.state})`).join("; ")}`,
      `Contacts: ${contacts.total}${contacts.building ? " (still being built)" : ""}`,
      "Top senders: " + top.map((t) => `${t.name ? t.name + " " : ""}<${t.addr}> ${t.count}`).join("; "),
      "Labels: " + labels.map((l) => `${l.name} ${l.n}`).join("; "),
    ];
    return { text: lines.join("\n") };
  }

  private t_search_messages(i: Record<string, any>): ToolResult {
    const limit = int(i.limit, 25, 1, 100);
    const offset = int(i.offset, 0, 0, 1e9);
    const r = this.store.list({ scope: { kind: "all" }, search: String(i.query ?? ""), sort: "date", dir: i.sort === "oldest" ? "asc" : "desc", threaded: false, offset, limit });
    if (r.error) return { text: `Search error: ${r.error}` };
    const rows = r.rows.map((m) => {
      const snip = (m.match ?? m.snippet ?? "").replace(/[\u0002\u0003]/g, "").replace(/\s+/g, " ").slice(0, 220);
      return `id ${m.id} | ${stamp(m.date)} | from ${m.fromName ? `${m.fromName} <${m.fromAddr}>` : m.fromAddr} | to ${m.to.slice(0, 120)} | ${m.subject || "(no subject)"}${m.hasAttach ? " | has attachment" : ""}\n  ${snip}`;
    });
    const more = r.total > offset + rows.length ? `\n${r.total - offset - rows.length} more; use offset ${offset + rows.length}.` : "";
    return { text: `${r.total} messages match.\n${rows.join("\n")}${more}` };
  }

  private t_count_messages(i: Record<string, any>): ToolResult {
    const g = ["sender", "domain", "year", "month", "label"].includes(i.group_by) ? i.group_by : "";
    const r = this.store.aggregate(String(i.query ?? ""), g, int(i.limit, 50, 1, 500));
    return { text: `${r.total} messages match.` + (g ? "\n" + r.groups.map((x) => `${x.key}: ${x.count}`).join("\n") : "") };
  }

  private t_read_message(i: Record<string, any>): ToolResult {
    const d = this.store.getMessage(int(i.id, 0, 0, 1e12));
    const att = d.attachments.filter((a) => !a.inline).map((a) => `${a.filename} (${Math.round(a.size / 1024)} KB)`);
    const head = [
      `id ${d.row.id} | thread ${d.row.threadId}`,
      `Date: ${stamp(d.row.date)}`,
      `From: ${d.from}`,
      `To: ${d.to}`,
      d.cc ? `Cc: ${d.cc}` : "",
      `Subject: ${d.subject}`,
      d.labels.length ? `Labels: ${d.labels.join(", ")}` : "",
      att.length ? `Attachments: ${att.join(", ")}` : "",
    ].filter(Boolean);
    return { text: head.join("\n") + "\n\n" + clip(d.text.trim(), int(i.max_chars, 12000, 500, 100000)) };
  }

  private t_read_thread(i: Record<string, any>): ToolResult {
    const id = int(i.message_id, 0, 0, 1e12);
    const tid = this.db.prepare("SELECT thread_id FROM message WHERE id = ?").pluck().get(id) as number | undefined;
    if (tid === undefined) return { text: "No message with that id." };
    const rows = this.store.getThread(tid);
    const budget = int(i.max_chars, 30000, 2000, 200000);
    const per = Math.max(800, Math.floor(budget / Math.max(1, rows.length)));
    const parts = rows.map((m) => {
      let text = "";
      try {
        text = this.store.getMessage(m.id).text.trim();
      } catch (e) {
        text = `[could not read: ${(e as Error).message}]`;
      }
      return `--- id ${m.id} | ${stamp(m.date)} | from ${m.fromName ? `${m.fromName} <${m.fromAddr}>` : m.fromAddr} | ${m.subject}\n${clip(text, per)}`;
    });
    return { text: `${rows.length} messages in the conversation.\n${parts.join("\n\n")}` };
  }

  private contactQuery(i: Record<string, any>) {
    return {
      search: String(i.search ?? ""),
      domain: i.domain ? String(i.domain) : undefined,
      filter: (["people", "written", "phone", "all"].includes(i.filter) ? i.filter : "people") as "people",
      sort: (["messages", "name", "company", "last"].includes(i.sort) ? i.sort : "messages") as "messages",
      dir: (i.sort === "name" || i.sort === "company" ? "asc" : "desc") as "asc",
    };
  }

  private t_find_contacts(i: Record<string, any>): ToolResult {
    const limit = int(i.limit, 50, 1, 500);
    const offset = int(i.offset, 0, 0, 1e9);
    const r = this.store.listContacts({ ...this.contactQuery(i), offset, limit });
    const rows = r.rows.map(
      (c) =>
        `${c.name || "(no name)"} <${c.addr}>` +
        (c.company ? ` | ${c.company}` : "") +
        (c.title ? ` | ${c.title}` : "") +
        (c.phones.length ? ` | ph ${c.phones.join(", ")}` : "") +
        (c.websites.length ? ` | ${c.websites.join(", ")}` : "") +
        ` | sent ${c.fromCount}, received ${c.toCount} | ${day(c.firstDate)} to ${day(c.lastDate)}` +
        (c.detailsMessageId ? ` | details from msg ${c.detailsMessageId}${c.detailsFromAi ? " (AI)" : ""}` : ""),
    );
    const more = r.total > offset + rows.length ? `\n${r.total - offset - rows.length} more; use offset ${offset + rows.length}, or export_contacts_csv.` : "";
    return { text: `${r.total} contacts.\n${rows.join("\n")}${more}` };
  }

  private t_export_contacts_csv(i: Record<string, any>): ToolResult {
    const p = writeSafe(this.ctx.saveDir, String(i.filename ?? "contacts.csv"), this.store.contactsCsv(this.contactQuery(i)), ".csv");
    return { text: `Saved ${p}`, file: p };
  }

  private t_list_labels(): ToolResult {
    const rows = this.store.listFolders().filter((f) => f.kind !== "all");
    return { text: rows.map((f) => `${f.fullName}: ${f.count}`).join("\n") || "No labels." };
  }

  private t_save_file(i: Record<string, any>): ToolResult {
    const p = writeSafe(this.ctx.saveDir, String(i.filename ?? "report.md"), String(i.content ?? ""));
    return { text: `Saved ${p}`, file: p };
  }

  private t_start_scan(i: Record<string, any>): ToolResult {
    const query = String(i.query ?? "");
    const total = this.store.scanCount(query);
    if (!total) return { text: "No messages match that search, so there is nothing to scan." };
    const fields = (Array.isArray(i.fields) ? i.fields : []).map(String).filter(Boolean).slice(0, 20);
    const now = Date.now();
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO ai_job(chat_id, kind, title, query, instruction, fields, provider, model, state, total, cap, created, updated)
           VALUES(?, 'scan', ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?)`,
        )
        .run(this.ctx.chatId, String(i.title ?? "Scan").slice(0, 120), query, String(i.instruction ?? ""), JSON.stringify(fields.length ? fields : ["finding"]), this.ctx.provider, this.ctx.scanModel, total, this.ctx.cap, now, now).lastInsertRowid,
    );
    return {
      text: `Scan ${id} proposed over ${total} messages. It waits for the user to press Start on the card in the panel; you will be told when it finishes. Tell the user briefly what it will do.`,
      jobId: id,
    };
  }

  private job(id: number) {
    return this.db.prepare("SELECT * FROM ai_job WHERE id = ?").get(id) as any;
  }

  private t_scan_status(i: Record<string, any>): ToolResult {
    const j = this.job(int(i.scan_id, 0, 0, 1e12));
    if (!j) return { text: "No such scan." };
    return { text: `Scan ${j.id} "${j.title}": ${j.state}${j.pause_reason ? ` (${j.pause_reason})` : ""}, ${j.done} of ${j.total} messages, ${j.items} items.` };
  }

  private t_read_scan_results(i: Record<string, any>): ToolResult {
    const id = int(i.scan_id, 0, 0, 1e12);
    const j = this.job(id);
    if (!j) return { text: "No such scan." };
    const limit = int(i.limit, 200, 1, 1000);
    const offset = int(i.offset, 0, 0, 1e9);
    const rows = this.db.prepare("SELECT message_id, data FROM ai_job_item WHERE job_id = ? ORDER BY id LIMIT ? OFFSET ?").all(id, limit, offset) as { message_id: number; data: string }[];
    const more = j.items > offset + rows.length ? `\n${j.items - offset - rows.length} more; use offset ${offset + rows.length}.` : "";
    return { text: `Scan ${id}: ${j.state}, ${j.done} of ${j.total} messages, ${j.items} items.\n` + rows.map((r) => `msg ${r.message_id}: ${r.data}`).join("\n") + more };
  }

  private t_export_scan_csv(i: Record<string, any>): ToolResult {
    const id = int(i.scan_id, 0, 0, 1e12);
    const j = this.job(id);
    if (!j) return { text: "No such scan." };
    const p = writeSafe(this.ctx.saveDir, String(i.filename ?? `scan-${id}.csv`), scanCsv(this.db, id), ".csv");
    return { text: `Saved ${j.items} items to ${p}`, file: p };
  }
}

/** All of a scan's items as CSV, one column per field plus the message's date, sender and subject. */
export function scanCsv(db: DB, jobId: number): string {
  const j = db.prepare("SELECT fields FROM ai_job WHERE id = ?").get(jobId) as { fields: string } | undefined;
  let fields: string[] = [];
  try {
    fields = JSON.parse(j?.fields ?? "[]");
  } catch {
    /* keep empty */
  }
  const items = db
    .prepare(
      `SELECT i.message_id AS mid, i.data, m.date, m.from_addr AS fromAddr, m.subject
       FROM ai_job_item i LEFT JOIN message m ON m.id = i.message_id WHERE i.job_id = ? ORDER BY i.id`,
    )
    .all(jobId) as { mid: number; data: string; date: number | null; fromAddr: string; subject: string }[];
  const extra = new Set<string>();
  const parsed = items.map((it) => {
    let o: Record<string, unknown> = {};
    try {
      o = JSON.parse(it.data);
    } catch {
      o = { value: it.data };
    }
    for (const k of Object.keys(o)) if (!fields.includes(k)) extra.add(k);
    return o;
  });
  const cols = [...fields, ...extra];
  const rows: (string | number | null)[][] = [[...cols, "Message date", "Message from", "Message subject", "Message id"]];
  items.forEach((it, n) => {
    const o = parsed[n];
    rows.push([...cols.map((c) => (o[c] == null ? "" : typeof o[c] === "object" ? JSON.stringify(o[c]) : String(o[c]))), it.date ? new Date(it.date).toISOString().slice(0, 10) : "", it.fromAddr ?? "", it.subject ?? "", it.mid]);
  });
  return csv(rows);
}
