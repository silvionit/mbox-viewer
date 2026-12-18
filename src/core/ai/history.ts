// Conversations, their messages and scan jobs, as stored in the index.
import type { DB } from "../db";
import type { AiChat, AiJob, AiMessage, AiProvider, AiRole } from "../../shared/types";
import { estimateCost } from "./pricing";

export class History {
  constructor(private db: DB) {}

  // ------------------------------------------------------------ chats

  createChat(provider: AiProvider, model: string, title: string): number {
    const now = Date.now();
    return Number(this.db.prepare("INSERT INTO ai_chat(title, provider, model, created, updated) VALUES(?,?,?,?,?)").run(title.slice(0, 80), provider, model, now, now).lastInsertRowid);
  }

  chat(id: number): (AiChat & { cliSession: string | null }) | undefined {
    const r = this.db.prepare("SELECT id, title, provider, model, cli_session AS cliSession, updated FROM ai_chat WHERE id = ?").get(id) as any;
    return r ?? undefined;
  }

  /** Newest first. With a search, only chats whose messages or title match. */
  listChats(search = "", limit = 200): AiChat[] {
    const s = search.trim();
    if (!s) return this.db.prepare("SELECT id, title, provider, model, updated FROM ai_chat ORDER BY updated DESC LIMIT ?").all(limit) as AiChat[];
    const terms = s
      .split(/\s+/)
      .map((w) => w.replace(/["*]/g, ""))
      .filter(Boolean)
      .map((w) => `"${w}"*`)
      .join(" ");
    return this.db
      .prepare(
        `SELECT id, title, provider, model, updated FROM ai_chat
         WHERE title LIKE ? OR id IN (SELECT m.chat_id FROM ai_message_fts f JOIN ai_message m ON m.id = f.rowid WHERE ai_message_fts MATCH ?)
         ORDER BY updated DESC LIMIT ?`,
      )
      .all(`%${s}%`, terms || '""', limit) as AiChat[];
  }

  renameChat(id: number, title: string): void {
    this.db.prepare("UPDATE ai_chat SET title = ? WHERE id = ?").run(title.trim().slice(0, 80) || "Conversation", id);
  }

  setCliSession(id: number, session: string): void {
    this.db.prepare("UPDATE ai_chat SET cli_session = ? WHERE id = ?").run(session, id);
  }

  deleteChat(id: number): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM ai_message_fts WHERE rowid IN (SELECT id FROM ai_message WHERE chat_id = ?)").run(id);
      this.db.prepare("DELETE FROM ai_message WHERE chat_id = ?").run(id);
      this.db.prepare("DELETE FROM ai_job_item WHERE job_id IN (SELECT id FROM ai_job WHERE chat_id = ? AND state <> 'running')").run(id);
      this.db.prepare("DELETE FROM ai_job WHERE chat_id = ? AND state <> 'running'").run(id);
      this.db.prepare("UPDATE ai_job SET chat_id = NULL WHERE chat_id = ?").run(id);
      this.db.prepare("DELETE FROM ai_chat WHERE id = ?").run(id);
    })();
  }

  // ------------------------------------------------------------ messages

  /** Adds a message. Rows with role "api" hold the provider's own transcript and are never shown. */
  add(chatId: number, role: AiRole | "api", text: string, data?: unknown): AiMessage {
    const now = Date.now();
    const id = Number(
      this.db.prepare("INSERT INTO ai_message(chat_id, role, text, data, created) VALUES(?,?,?,?,?)").run(chatId, role, text, data === undefined ? null : JSON.stringify(data), now).lastInsertRowid,
    );
    if (role === "user" || role === "assistant") this.db.prepare("INSERT INTO ai_message_fts(rowid, text) VALUES(?, ?)").run(id, text);
    this.db.prepare("UPDATE ai_chat SET updated = ? WHERE id = ?").run(now, chatId);
    return { id, chatId, role: role as AiRole, text, meta: role === "api" ? undefined : (data as Record<string, unknown>), created: now };
  }

  messages(chatId: number): AiMessage[] {
    const rows = this.db.prepare("SELECT id, chat_id AS chatId, role, text, data, created FROM ai_message WHERE chat_id = ? AND role <> 'api' ORDER BY id").all(chatId) as any[];
    return rows.map((r) => ({ id: r.id, chatId: r.chatId, role: r.role, text: r.text, meta: r.data ? JSON.parse(r.data) : undefined, created: r.created }));
  }

  transcript<T>(chatId: number): T[] {
    return (this.db.prepare("SELECT data FROM ai_message WHERE chat_id = ? AND role = 'api' ORDER BY id").pluck().all(chatId) as string[]).map((d) => JSON.parse(d) as T);
  }

  // ------------------------------------------------------------ jobs

  job(id: number): AiJob | undefined {
    const r = this.db.prepare("SELECT * FROM ai_job WHERE id = ?").get(id) as any;
    return r ? toJob(r) : undefined;
  }

  raw(id: number): any {
    return this.db.prepare("SELECT * FROM ai_job WHERE id = ?").get(id);
  }

  jobs(chatId?: number): AiJob[] {
    const rows = (chatId === undefined ? this.db.prepare("SELECT * FROM ai_job ORDER BY id DESC LIMIT 200").all() : this.db.prepare("SELECT * FROM ai_job WHERE chat_id = ? ORDER BY id").all(chatId)) as any[];
    return rows.map(toJob);
  }

  /** Jobs proposed by a tool call that no message in their chat refers to yet. */
  unannounced(chatId: number): AiJob[] {
    const shown = new Set(
      (this.db.prepare("SELECT data FROM ai_message WHERE chat_id = ? AND role = 'job'").pluck().all(chatId) as string[]).map((d) => (JSON.parse(d) as { jobId: number }).jobId),
    );
    return this.jobs(chatId).filter((j) => !shown.has(j.id));
  }

  updateJob(id: number, patch: Record<string, unknown>): void {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    this.db.prepare(`UPDATE ai_job SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated = ? WHERE id = ?`).run(...keys.map((k) => patch[k] as any), Date.now(), id);
  }

  addItems(jobId: number, items: { messageId: number | null; data: unknown }[]): void {
    const st = this.db.prepare("INSERT INTO ai_job_item(job_id, message_id, data) VALUES(?,?,?)");
    this.db.transaction(() => {
      for (const it of items) st.run(jobId, it.messageId, JSON.stringify(it.data));
      this.db.prepare("UPDATE ai_job SET items = items + ? WHERE id = ?").run(items.length, jobId);
    })();
  }

  createEnrichJob(provider: AiProvider, model: string, total: number, cap: number): number {
    const now = Date.now();
    return Number(
      this.db
        .prepare(
          `INSERT INTO ai_job(chat_id, kind, title, fields, provider, model, state, total, cap, batch, created, updated)
           VALUES(NULL, 'enrich', 'Contact details', '["addr","name","title","company","phones"]', ?, ?, 'running', ?, ?, '{}', ?, ?)`,
        )
        .run(provider, model, total, cap, now, now).lastInsertRowid,
    );
  }

  /** At startup nothing is running yet: what was running is paused, to be continued. */
  pauseInterrupted(): void {
    this.db.prepare("UPDATE ai_job SET state = 'paused', pause_reason = 'closed' WHERE state = 'running'").run();
  }
}

function toJob(r: any): AiJob {
  let fields: string[] = [];
  try {
    fields = JSON.parse(r.fields);
  } catch {
    /* none */
  }
  return {
    id: r.id,
    chatId: r.chat_id,
    kind: r.kind,
    title: r.title,
    query: r.query,
    instruction: r.instruction,
    fields,
    provider: r.provider,
    model: r.model,
    state: r.state,
    total: r.total,
    done: r.done,
    items: r.items,
    cost: r.cost,
    cap: r.cap,
    estimate: r.provider === "claude-api" || r.provider === "gemini" ? estimateCost(r.provider, r.model, r.total - r.done, r.total > 500 && r.provider === "claude-api") : null,
    pauseReason: r.pause_reason,
    resumeAt: r.resume_at,
    error: r.error,
  };
}
