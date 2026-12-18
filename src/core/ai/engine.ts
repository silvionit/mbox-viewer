// Runs conversations and scans. Lives in the AI worker, with its own connection to the index.
import fs from "node:fs";
import path from "node:path";
import { MailTools, ToolResult, toolDefs } from "../aitools";
import { ownText } from "../contacts";
import type { DB } from "../db";
import { Store } from "../store";
import type { AiEvent, AiJob, AiProvider } from "../../shared/types";
import { History } from "./history";
import { cost } from "./pricing";
import {
  Keys,
  LimitError,
  MailText,
  StoppedError,
  batchResults,
  batchStatus,
  claudeApiTurn,
  claudeCodeTurn,
  createBatch,
  describeTool,
  enrichPrompt,
  extract,
  geminiTurn,
  parseItems,
  resultSummary,
  scanPrompt,
  sleep,
} from "./providers";

export interface EngineConfig {
  provider: AiProvider;
  chatModel: Record<string, string>;
  scanModel: Record<string, string>;
  cap: number;
  saveDir: string;
  enrich: boolean;
  keys: Keys;
  claudePath: string | null;
  workDir: string;
  /** How Claude Code reaches the mail tools: this app's executable run as Node with the MCP script. */
  mcp: { execPath: string; script: string; dbPath: string; key: string };
  /** Scans of more than this many messages go through the Claude batch API. */
  batchOver?: number;
  /** Tests replace the network and shorten the wait between batch checks. */
  fetch?: typeof fetch;
  pollMs?: number;
}

const CHUNK_MAILS = 25;
const CHUNK_CHARS = 40_000;
const MAIL_CHARS = 6_000;
const BATCH_MAILS = 4_000;
const ENRICH_PEOPLE = 10;

export class Engine {
  private history: History;
  private store: Store;
  private cfg: EngineConfig | null = null;
  private turns = new Map<number, AbortController>();
  private jobAbort: AbortController | null = null;
  private currentJob: number | null = null;
  private pauseWanted = new Set<number>();
  private looping = false;
  private timers = new Map<number, ReturnType<typeof setTimeout>>();

  constructor(
    private db: DB,
    private emit: (ev: AiEvent) => void,
  ) {
    this.history = new History(db);
    this.store = new Store(db);
    this.history.pauseInterrupted();
  }

  configure(cfg: EngineConfig): void {
    const first = !this.cfg;
    this.cfg = cfg;
    if (first) {
      // Pick up what was running when the app last closed.
      for (const j of this.history.jobs()) if (j.state === "paused" && j.pauseReason === "closed" && this.usable(j.provider)) this.history.updateJob(j.id, { state: "running", pause_reason: null });
      for (const j of this.history.jobs()) if (j.state === "paused" && j.resumeAt) this.scheduleResume(j);
    }
    this.syncEnrich();
    void this.loop();
  }

  private usable(p: AiProvider): boolean {
    const c = this.cfg;
    if (!c) return false;
    if (p === "claude-code") return !!c.claudePath;
    if (p === "claude-api") return !!c.keys["claude-api"];
    if (p === "gemini") return !!c.keys.gemini;
    return false;
  }

  // ------------------------------------------------------------ reads

  chats(search: string) {
    return this.history.listChats(search);
  }

  chat(id: number) {
    const c = this.history.chat(id);
    if (!c) throw new Error("That conversation no longer exists.");
    return { chat: { id: c.id, title: c.title, provider: c.provider, model: c.model, updated: c.updated }, messages: this.history.messages(id), jobs: this.history.jobs(id), busy: this.turns.has(id) };
  }

  jobs(): AiJob[] {
    return this.history.jobs();
  }

  rename(id: number, title: string): void {
    this.history.renameChat(id, title);
    this.emit({ type: "chats" });
  }

  remove(id: number): void {
    this.turns.get(id)?.abort();
    this.history.deleteChat(id);
    this.emit({ type: "chats" });
  }

  // ------------------------------------------------------------ conversation

  /** Starts a turn. Returns the conversation id at once; the answer arrives as events. */
  send(chatId: number | null, text: string, opts: { hidden?: boolean } = {}): number {
    const cfg = this.cfg;
    if (!cfg) throw new Error("The AI is still starting.");
    let id = chatId;
    if (id == null) {
      if (cfg.provider === "off") throw new Error("Choose an AI connection in Settings first.");
      id = this.history.createChat(cfg.provider, cfg.chatModel[cfg.provider] ?? "", text.replace(/\s+/g, " ").trim().slice(0, 60) || "Conversation");
      this.emit({ type: "chats" });
    }
    if (this.turns.has(id)) throw new Error("Wait for the current answer, or stop it.");
    const chat = this.history.chat(id);
    if (!chat) throw new Error("That conversation no longer exists.");
    if (!opts.hidden) this.post(id, "user", text);
    const ctrl = new AbortController();
    this.turns.set(id, ctrl);
    this.emit({ type: "busy", chatId: id, busy: true });
    void this.turn(id, chat.provider, chat.model || cfg.chatModel[chat.provider] || "", text, ctrl).finally(() => {
      this.turns.delete(id!);
      this.emit({ type: "busy", chatId: id!, busy: false });
    });
    return id;
  }

  stop(chatId: number): void {
    this.turns.get(chatId)?.abort();
  }

  private post(chatId: number, role: "user" | "assistant" | "step" | "file" | "job" | "error", text: string, meta?: Record<string, unknown>): void {
    this.emit({ type: "message", chatId, message: this.history.add(chatId, role, text, meta) });
  }

  private announceJobs(chatId: number): void {
    for (const j of this.history.unannounced(chatId)) {
      this.post(chatId, "job", j.title, { jobId: j.id });
      this.emit({ type: "job", job: j });
    }
  }

  private async turn(chatId: number, provider: AiProvider, model: string, text: string, ctrl: AbortController): Promise<void> {
    const cfg = this.cfg!;
    const tools = new MailTools(this.db, "panel", { saveDir: cfg.saveDir, chatId, provider, scanModel: cfg.scanModel[provider] ?? "", cap: cfg.cap });
    const hooks = {
      signal: ctrl.signal,
      text: (t: string) => this.post(chatId, "assistant", t),
      step: (tool: string, input: Record<string, any>, res: ToolResult) => {
        const summary = resultSummary(res.text);
        this.post(chatId, "step", describeTool(tool, input), { tool, detail: summary });
        if (res.file) this.post(chatId, "file", path.basename(res.file), { path: res.file });
        if (tool === "start_scan") this.announceJobs(chatId);
      },
      usage: () => {},
    };
    try {
      if (!this.usable(provider)) {
        throw new Error(
          provider === "claude-code"
            ? "Claude Code was not found on this PC. Install it and sign in, then try again."
            : provider === "off"
              ? "Choose an AI connection in Settings first."
              : "This conversation's API key has been removed. Add it in Settings, or start a new conversation.",
        );
      }
      if (provider === "claude-code") {
        const chat = this.history.chat(chatId)!;
        const mcpConfig = this.writeMcpConfig(chatId, provider);
        try {
          await claudeCodeTurn({
            claudePath: cfg.claudePath!,
            model,
            session: chat.cliSession,
            user: text,
            workDir: path.join(cfg.workDir, "claude"),
            mcpConfig,
            hooks,
            onSession: (s) => this.history.setCliSession(chatId, s),
          });
        } finally {
          fs.rmSync(mcpConfig, { force: true });
        }
      } else {
        const run = provider === "claude-api" ? claudeApiTurn : geminiTurn;
        await run({
          keys: cfg.keys,
          model,
          transcript: this.history.transcript(chatId),
          save: (m) => this.history.add(chatId, "api", "", m),
          user: text,
          tools: toolDefs("panel"),
          runTool: (name, input) => tools.run(name, input),
          hooks,
          fetch: cfg.fetch,
        });
      }
    } catch (e) {
      if (e instanceof StoppedError) this.post(chatId, "step", "Stopped");
      else if (e instanceof LimitError) this.post(chatId, "error", e.resetAt ? `Your Claude plan's limit is reached. It resets at ${new Date(e.resetAt).toLocaleString()}.` : `Your Claude plan's limit is reached. ${e.message}`);
      else this.post(chatId, "error", String((e as Error).message ?? e));
    } finally {
      this.announceJobs(chatId);
    }
  }

  private writeMcpConfig(chatId: number, provider: AiProvider): string {
    const cfg = this.cfg!;
    fs.mkdirSync(cfg.workDir, { recursive: true });
    const file = path.join(cfg.workDir, `mcp-${chatId}-${Date.now()}.json`);
    const env: Record<string, string> = {
      ELECTRON_RUN_AS_NODE: "1",
      MBOX_DB: cfg.mcp.dbPath,
      MBOX_PROFILE: "panel",
      MBOX_SAVE_DIR: cfg.saveDir,
      MBOX_CHAT_ID: String(chatId),
      MBOX_PROVIDER: provider,
      MBOX_SCAN_MODEL: cfg.scanModel[provider] ?? "",
      MBOX_CAP: String(cfg.cap),
    };
    if (cfg.mcp.key) env.MBOX_KEY = cfg.mcp.key;
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { mbox: { type: "stdio", command: cfg.mcp.execPath, args: [cfg.mcp.script], env } } }, null, 2));
    return file;
  }

  // ------------------------------------------------------------ jobs

  jobAction(id: number, action: "start" | "pause" | "continue" | "stop"): AiJob | undefined {
    const j = this.history.job(id);
    if (!j) throw new Error("No such scan.");
    if (action === "start" && j.state === "waiting") this.history.updateJob(id, { state: "running" });
    else if (action === "continue" && (j.state === "paused" || j.state === "error")) {
      const raise = j.pauseReason === "cap" ? { cap: j.cost + (this.cfg?.cap ?? j.cap) } : {};
      this.history.updateJob(id, { state: "running", pause_reason: null, resume_at: null, error: null, ...raise });
    } else if (action === "pause" && j.state === "running") {
      if (this.currentJob === id) this.pauseWanted.add(id);
      else this.history.updateJob(id, { state: "paused", pause_reason: "paused" });
    } else if (action === "stop" && j.state !== "done") {
      if (this.currentJob === id) this.jobAbort?.abort();
      this.history.updateJob(id, { state: "stopped" });
    }
    clearTimeout(this.timers.get(id));
    const now = this.history.job(id)!;
    this.emit({ type: "job", job: now });
    void this.loop();
    return now;
  }

  private scheduleResume(j: AiJob): void {
    if (!j.resumeAt) return;
    clearTimeout(this.timers.get(j.id));
    const ms = Math.max(5_000, j.resumeAt - Date.now() + 60_000);
    this.timers.set(
      j.id,
      setTimeout(() => {
        const now = this.history.job(j.id);
        if (now?.state === "paused" && now.pauseReason === "limit") this.jobAction(j.id, "continue");
      }, Math.min(ms, 2 ** 31 - 1)),
    );
  }

  private syncEnrich(): void {
    const cfg = this.cfg!;
    const active = this.history.jobs().find((j) => j.kind === "enrich" && ["running", "paused", "waiting"].includes(j.state));
    if (cfg.enrich && cfg.provider !== "off" && this.usable(cfg.provider)) {
      if (!active) {
        const total = this.store.enrichCount();
        if (total > 0) this.emit({ type: "job", job: this.history.job(this.history.createEnrichJob(cfg.provider, cfg.scanModel[cfg.provider] ?? "", total, cfg.cap))! });
      } else if (active.state === "paused" && active.pauseReason === "off") this.jobAction(active.id, "continue");
    } else if (!cfg.enrich && active && active.state !== "paused") {
      this.jobAction(active.id, "pause");
      if (this.currentJob !== active.id) this.history.updateJob(active.id, { pause_reason: "off" });
    }
  }

  private async loop(): Promise<void> {
    if (this.looping || !this.cfg) return;
    this.looping = true;
    try {
      for (;;) {
        const next = this.db.prepare("SELECT id FROM ai_job WHERE state = 'running' ORDER BY updated LIMIT 1").pluck().get() as number | undefined;
        if (next === undefined) break;
        await this.runJob(next);
      }
    } finally {
      this.looping = false;
    }
  }

  private async runJob(id: number): Promise<void> {
    const job = this.history.raw(id);
    this.currentJob = id;
    this.jobAbort = new AbortController();
    const signal = this.jobAbort.signal;
    const emit = () => this.emit({ type: "job", job: this.history.job(id)! });
    try {
      if (!this.usable(job.provider)) {
        this.history.updateJob(id, { state: "paused", pause_reason: "connection" });
        return;
      }
      if (job.kind === "enrich") await this.runEnrich(id, signal, emit);
      else await this.runScan(id, signal, emit);
    } catch (e) {
      if (e instanceof StoppedError) {
        if (this.history.raw(id)?.state === "running") this.history.updateJob(id, { state: "stopped" });
      } else if (e instanceof LimitError) {
        this.history.updateJob(id, { state: "paused", pause_reason: "limit", resume_at: e.resetAt, error: e.message.slice(0, 300) });
        this.scheduleResume(this.history.job(id)!);
      } else {
        this.history.updateJob(id, { state: "paused", pause_reason: "error", error: String((e as Error).message ?? e).slice(0, 500) });
      }
    } finally {
      this.pauseWanted.delete(id);
      this.currentJob = null;
      this.jobAbort = null;
      emit();
    }
    const done = this.history.job(id)!;
    if (done.state === "done" && done.kind === "scan" && done.chatId && this.history.chat(done.chatId)) {
      this.post(done.chatId, "step", `Scan finished: ${done.done} messages read, ${done.items} items found`);
      try {
        this.send(
          done.chatId,
          `[Scan ${done.id} "${done.title}" has finished: ${done.done} messages read, ${done.items} items found. ` +
            `Read the results with read_scan_results (or write them out with export_scan_csv if the list is long) and answer my original question.]`,
          { hidden: true },
        );
      } catch {
        /* a turn is already running; the user can ask */
      }
    }
  }

  /** True when the job should stop between waves: paused, cap reached. Sets the state. */
  private checkpoint(id: number): boolean {
    const j = this.history.raw(id);
    if (j.state !== "running") return true;
    if (this.pauseWanted.has(id)) {
      this.history.updateJob(id, { state: "paused", pause_reason: this.cfg?.enrich === false && j.kind === "enrich" ? "off" : "paused" });
      return true;
    }
    if ((j.provider === "claude-api" || j.provider === "gemini") && j.cap > 0 && j.cost >= j.cap) {
      this.history.updateJob(id, { state: "paused", pause_reason: "cap" });
      return true;
    }
    return false;
  }

  private concurrency(provider: AiProvider): number {
    return provider === "claude-code" ? 2 : 4;
  }

  private chunk(mails: MailText[]): MailText[][] {
    const out: MailText[][] = [];
    let cur: MailText[] = [];
    let chars = 0;
    for (const m of mails) {
      const n = m.text.length + m.subject.length + 200;
      if (cur.length && (cur.length >= CHUNK_MAILS || chars + n > CHUNK_CHARS)) {
        out.push(cur);
        cur = [];
        chars = 0;
      }
      cur.push(m);
      chars += n;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  private async callExtract(job: any, prompt: string, signal: AbortSignal): Promise<{ items: Record<string, unknown>[]; cost: number }> {
    const cfg = this.cfg!;
    const model = job.model || cfg.scanModel[job.provider] || "";
    for (let attempt = 0; ; attempt++) {
      const r = await extract(job.provider, model, cfg.keys, prompt, { signal, claudePath: cfg.claudePath ?? undefined, workDir: path.join(cfg.workDir, "scan"), fetch: cfg.fetch });
      const c = cost(job.provider, model, r.input, r.output);
      try {
        return { items: parseItems(r.text), cost: c };
      } catch {
        if (attempt >= 1) return { items: [], cost: c };
      }
    }
  }

  /** Runs chunks in parallel and commits the finished ones in order, so a retry never duplicates items. */
  private async wave<T extends { last: number | string }>(
    id: number,
    chunks: T[],
    run: (c: T) => Promise<{ items: Record<string, unknown>[]; cost: number }>,
    commit: (c: T, items: Record<string, unknown>[]) => void,
  ): Promise<number> {
    const settled = await Promise.allSettled(chunks.map(run));
    let committed = 0;
    let spent = 0;
    let failure: unknown = null;
    for (let i = 0; i < settled.length; i++) {
      const s = settled[i];
      if (s.status === "fulfilled") spent += s.value.cost;
      if (failure) continue;
      if (s.status === "rejected") {
        failure = s.reason;
        continue;
      }
      commit(chunks[i], s.value.items);
      committed++;
    }
    if (spent) this.db.prepare("UPDATE ai_job SET cost = cost + ? WHERE id = ?").run(spent, id);
    if (failure) throw failure;
    return committed;
  }

  private async runScan(id: number, signal: AbortSignal, emit: () => void): Promise<void> {
    const cfg = this.cfg!;
    for (;;) {
      const job = this.history.raw(id);
      const fields: string[] = JSON.parse(job.fields || "[]");
      const extra = JSON.parse(job.batch || "{}");
      // Finished work is done, not paused, even if it ended past the cap.
      if (!extra.batchId && !this.store.scanIds(job.query, job.cursor, 1).length) break;
      if (this.checkpoint(id)) return;
      if (job.provider === "claude-api" && (extra.batchId || job.total - job.done > (cfg.batchOver ?? 500))) {
        const more = await this.batchStep(id, job, fields, extra, signal);
        emit();
        if (!more) break;
        continue;
      }
      const ids = this.store.scanIds(job.query, job.cursor, CHUNK_MAILS * this.concurrency(job.provider));
      if (!ids.length) break;
      const chunks = this.chunk(this.store.scanTexts(ids, MAIL_CHARS)).map((mails) => ({ mails, last: mails[mails.length - 1].id }));
      await this.wave(
        id,
        chunks,
        (c) => this.callExtract(job, scanPrompt(job.instruction, fields, c.mails), signal),
        (c, items) => {
          const valid = new Set(c.mails.map((m) => m.id));
          this.history.addItems(id, items.map((it) => ({ messageId: valid.has(Number(it.message_id)) ? Number(it.message_id) : null, data: it })));
          this.db.prepare("UPDATE ai_job SET cursor = ?, done = done + ? WHERE id = ?").run(c.last, c.mails.length, id);
        },
      );
      emit();
    }
    this.history.updateJob(id, { state: "done", done: this.history.raw(id).total });
  }

  /** One step of a batch scan: submit a batch, or wait for it and store its results. False when nothing is left. */
  private async batchStep(id: number, job: any, fields: string[], extra: any, signal: AbortSignal): Promise<boolean> {
    const cfg = this.cfg!;
    const key = cfg.keys["claude-api"]!;
    const model = job.model || cfg.scanModel["claude-api"] || "";
    if (!extra.batchId) {
      const ids = this.store.scanIds(job.query, job.cursor, BATCH_MAILS);
      if (!ids.length) return false;
      const chunks = this.chunk(this.store.scanTexts(ids, MAIL_CHARS));
      const map: Record<string, number[]> = {};
      const reqs = chunks.map((mails, i) => {
        map[`c${i}`] = mails.map((m) => m.id);
        return { custom_id: `c${i}`, prompt: scanPrompt(job.instruction, fields, mails) };
      });
      const batchId = await createBatch(key, model, reqs, signal, cfg.fetch);
      this.history.updateJob(id, { batch: JSON.stringify({ batchId, upto: ids[ids.length - 1], count: ids.length, chunks: map }) });
      return true;
    }
    // Wait for the batch, checking every 30 seconds, but let a pause through.
    for (;;) {
      const st = await batchStatus(key, extra.batchId, signal, cfg.fetch);
      if (st.ended && st.resultsUrl) {
        const results = await batchResults(key, st.resultsUrl, signal, cfg.fetch);
        let spent = 0;
        const failed: string[] = [];
        const items: { messageId: number | null; data: unknown }[] = [];
        for (const r of results) {
          spent += cost("claude-api", model, r.input, r.output, true);
          const valid = new Set<number>(extra.chunks[r.id] ?? []);
          if (r.text == null) {
            failed.push(r.id);
            continue;
          }
          let parsed: Record<string, unknown>[] = [];
          try {
            parsed = parseItems(r.text);
          } catch {
            failed.push(r.id);
            continue;
          }
          for (const it of parsed) items.push({ messageId: valid.has(Number(it.message_id)) ? Number(it.message_id) : null, data: it });
        }
        // Anything the batch did not answer goes again, directly, before the cursor moves on.
        for (const cid of [...failed, ...Object.keys(extra.chunks).filter((c) => !results.some((r) => r.id === c))]) {
          const mails = this.store.scanTexts(extra.chunks[cid], MAIL_CHARS);
          const r = await this.callExtract(job, scanPrompt(job.instruction, fields, mails), signal);
          spent += r.cost;
          const valid = new Set(mails.map((m) => m.id));
          for (const it of r.items) items.push({ messageId: valid.has(Number(it.message_id)) ? Number(it.message_id) : null, data: it });
        }
        this.history.addItems(id, items);
        this.db.prepare("UPDATE ai_job SET cursor = ?, done = done + ?, cost = cost + ?, batch = '{}' WHERE id = ?").run(extra.upto, extra.count, spent, id);
        return true;
      }
      if (this.pauseWanted.has(id)) return true;
      await sleep(cfg.pollMs ?? 30_000, signal);
    }
  }

  private async runEnrich(id: number, signal: AbortSignal, emit: () => void): Promise<void> {
    const upsert = this.db.prepare(
      `INSERT INTO contact_ai(addr, name, title, company, phones, message_id, date, at) VALUES(?,?,?,?,?,?,?,?)
       ON CONFLICT(addr) DO UPDATE SET name = excluded.name, title = excluded.title, company = excluded.company, phones = excluded.phones,
         message_id = excluded.message_id, date = excluded.date, at = excluded.at`,
    );
    const dateOf = this.db.prepare("SELECT date FROM message WHERE id = ?").pluck();
    for (;;) {
      if (this.checkpoint(id)) return;
      const job = this.history.raw(id);
      const extra = JSON.parse(job.batch || "{}");
      const people = this.store.enrichTargets(String(extra.cursorAddr ?? ""), ENRICH_PEOPLE * this.concurrency(job.provider));
      if (!people.length) break;
      const groups: { people: typeof people; last: string }[] = [];
      for (let i = 0; i < people.length; i += ENRICH_PEOPLE) {
        const g = people.slice(i, i + ENRICH_PEOPLE);
        groups.push({ people: g, last: g[g.length - 1].addr });
      }
      await this.wave(
        id,
        groups,
        (g) => {
          const withMail = g.people.map((p) => ({
            addr: p.addr,
            name: p.name,
            mails: this.store.scanTexts(p.messageIds, 200_000).map((m) => ({ ...m, text: ownText(m.text).trim().slice(-1500) })),
          }));
          return this.callExtract(job, enrichPrompt(withMail), signal);
        },
        (g, items) => {
          const addrs = new Set(g.people.map((p) => p.addr));
          const now = Date.now();
          this.db.transaction(() => {
            for (const it of items) {
              const addr = String(it.addr ?? "").toLowerCase();
              if (!addrs.has(addr)) continue;
              const phones = Array.isArray(it.phones) ? it.phones.map(String).filter(Boolean).slice(0, 4) : [];
              const mid = Number(it.message_id) || null;
              if (!it.title && !it.company && !phones.length && !it.name) continue;
              upsert.run(addr, String(it.name ?? ""), String(it.title ?? ""), String(it.company ?? ""), JSON.stringify(phones), mid, mid ? (dateOf.get(mid) as number | null) : null, now);
            }
            this.db.prepare("UPDATE ai_job SET done = done + ?, items = items + ?, batch = ? WHERE id = ?").run(g.people.length, items.length, JSON.stringify({ cursorAddr: g.last }), id);
          })();
        },
      );
      emit();
    }
    this.history.updateJob(id, { state: "done", done: this.history.raw(id).total });
  }

  /** Ends every turn and scan, for shutdown. */
  shutdown(): void {
    for (const c of this.turns.values()) c.abort();
    this.jobAbort?.abort();
    for (const t of this.timers.values()) clearTimeout(t);
  }
}
