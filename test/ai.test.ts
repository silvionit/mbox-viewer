import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MailTools, toolDefs } from "../src/core/aitools";
import { Engine, EngineConfig } from "../src/core/ai/engine";
import { History } from "../src/core/ai/history";
import { estimateCost } from "../src/core/ai/pricing";
import { defaultModel, limitReset, parseItems } from "../src/core/ai/providers";
import { backfillContacts, companyFromDomain, isAutomated, ownText, parseSignature, signatureBlock } from "../src/core/contacts";
import { DB, openDb } from "../src/core/db";
import { Indexer } from "../src/core/indexer";
import { Store, expandMailboxPaths, sourceName } from "../src/core/store";
import type { AiEvent } from "../src/shared/types";
import { fake, tmpDir, writeTmp } from "./helpers";

let dir: string;
let db: DB;
let store: Store;

beforeEach(() => {
  dir = tmpDir();
  db = openDb(path.join(dir, "index.db"));
  store = new Store(db);
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function add(name: string, content: string): Promise<number> {
  const p = writeTmp(dir, name, content);
  store.addSources([p]);
  const id = store.listSources().find((s) => s.path === p)!.id;
  await new Indexer(db).run(id);
  return id;
}

const SIGNED = `Hi Pat,

The delivery is late again — third time this month.

Kind regards,
Dana Lee
Operations Manager | Acme Logistics Pty Ltd
M: +61 412 345 678
F: 02 9999 0000
www.acmelogistics.com.au

On Mon, 1 Jan 2024 at 10:00, Pat <pat@me.test> wrote:
> Any news on the shipment?
> Regards, Pat
> M: 0400 000 000`;

const MAIL = [
  fake({ subject: "Shipment delayed", from: "Dana Lee <dana@acmelogistics.com.au>", to: "Pat <pat@me.test>", labels: "Inbox", date: "Mon, 1 Jan 2024 10:00:00 +0000", body: SIGNED }),
  fake({ subject: "Re: Shipment delayed", from: "Pat <pat@me.test>", to: "Dana Lee <dana@acmelogistics.com.au>, ops@acmelogistics.com.au", labels: "Sent", date: "Mon, 1 Jan 2024 12:00:00 +0000", body: "Thanks Dana, noted." }),
  fake({ subject: "Your receipt", from: "Shop <no-reply@shop.test>", to: "pat@me.test", labels: "Inbox", date: "Tue, 2 Jan 2024 09:00:00 +0000", body: "Receipt 123 total $40" }),
  fake({ subject: "Invoice overdue", from: "Accounts <accounts@acmelogistics.com.au>", to: "pat@me.test", labels: "Inbox", date: "Wed, 3 Jan 2024 09:00:00 +0000", body: "Invoice 4471 is overdue." }),
].join("");

describe("signatures", () => {
  it("separates what was written from the quoted reply and finds the signature", () => {
    expect(ownText(SIGNED)).not.toContain("Any news");
    const block = signatureBlock(SIGNED);
    expect(block[0]).toBe("Dana Lee");
    const sig = parseSignature(block, "Dana Lee");
    expect(sig.phones).toEqual(["+61 412 345 678"]);
    expect(sig.websites).toEqual(["www.acmelogistics.com.au"]);
    expect(sig.title).toBe("Operations Manager");
    expect(sig.company).toBe("Acme Logistics Pty Ltd");
  });

  it("finds nothing in a message without a sign-off", () => {
    expect(signatureBlock("Just a quick note.\nSee you Tuesday at 0400 123 456?")).toEqual([]);
  });

  it("guesses companies from domains and spots automated senders", () => {
    expect(companyFromDomain("acme-logistics.com.au")).toBe("Acme Logistics");
    expect(companyFromDomain("mail.brightway.co.uk")).toBe("Brightway");
    expect(companyFromDomain("example.com")).toBe("Example");
    expect(companyFromDomain("gmail.com")).toBe("");
    expect(isAutomated("no-reply@shop.test")).toBe(true);
    expect(isAutomated("notifications@github.com")).toBe(true);
    expect(isAutomated("dana@acme.com")).toBe(false);
  });
});

describe("contacts", () => {
  it("are built during indexing, with signature details and who wrote to whom", async () => {
    await add("a.mbox", MAIL);
    const all = store.listContacts({ search: "", filter: "all", sort: "messages", dir: "desc", offset: 0, limit: 50 });
    const dana = all.rows.find((c) => c.addr === "dana@acmelogistics.com.au")!;
    expect(dana).toMatchObject({ name: "Dana Lee", fromCount: 1, toCount: 1, title: "Operations Manager", company: "Acme Logistics Pty Ltd", phones: ["+61 412 345 678"] });
    expect(dana.detailsMessageId).toBeGreaterThan(0);
    expect(all.rows.find((c) => c.addr === "accounts@acmelogistics.com.au")!.company).toBe("Acmelogistics");
    const people = store.listContacts({ search: "", filter: "people", sort: "name", dir: "asc", offset: 0, limit: 50 });
    expect(people.rows.some((c) => c.addr === "no-reply@shop.test")).toBe(false);
    const written = store.listContacts({ search: "", filter: "written", sort: "name", dir: "asc", offset: 0, limit: 50 });
    expect(written.rows.map((c) => c.addr).sort()).toEqual(["dana@acmelogistics.com.au", "ops@acmelogistics.com.au", "pat@me.test"]);
    expect(store.contactsCsv({ filter: "phone" })).toContain("+61 412 345 678");
  });

  it("are rebuilt from the index for mail indexed before contacts existed", async () => {
    await add("a.mbox", MAIL);
    const before = store.listContacts({ search: "", filter: "all", sort: "messages", dir: "desc", offset: 0, limit: 50 }).rows;
    // Simulate an index from version 1: no contacts yet, rebuild pending.
    db.exec("DELETE FROM contact; DELETE FROM setting WHERE key LIKE 'contacts_%'");
    db.close();
    db = openDb(path.join(dir, "index.db"));
    store = new Store(db);
    expect(store.contactsStatus()).toEqual({ total: 0, building: true });
    let r;
    do r = backfillContacts(db, 2);
    while (!r.done);
    const after = store.listContacts({ search: "", filter: "all", sort: "messages", dir: "desc", offset: 0, limit: 50 }).rows;
    expect(after).toEqual(before);
    expect(store.contactsStatus().building).toBe(false);
  });

  it("rebuild after a source is removed", async () => {
    const a = await add("a.mbox", MAIL);
    await add("b.mbox", fake({ from: "Zoe <zoe@other.test>", to: "pat@me.test" }));
    store.removeSource(a);
    let r;
    do r = backfillContacts(db);
    while (!r.done);
    expect(store.listContacts({ search: "", filter: "all", sort: "messages", dir: "desc", offset: 0, limit: 50 }).rows.map((c) => c.addr).sort()).toEqual(["pat@me.test", "zoe@other.test"]);
  });
});

describe("mail tools", () => {
  const ctx = () => ({ saveDir: path.join(dir, "out"), chatId: null, provider: "claude-api", scanModel: "claude-haiku-5-5", cap: 20 });

  it("search, count, read and look up contacts", async () => {
    await add("a.mbox", MAIL);
    const t = new MailTools(db, "panel", ctx());
    expect(t.run("search_messages", { query: "from:acmelogistics.com.au" }).text).toMatch(/^2 messages match/);
    expect(t.run("count_messages", { query: "", group_by: "domain" }).text).toContain("acmelogistics.com.au: 2");
    const id = store.list({ scope: { kind: "all" }, search: "subject:overdue", sort: "date", dir: "desc", threaded: false, offset: 0, limit: 1 }).rows[0].id;
    expect(t.run("read_message", { id }).text).toContain("Invoice 4471 is overdue.");
    expect(t.run("read_thread", { message_id: id }).text).toMatch(/^1 messages in the conversation/);
    expect(t.run("find_contacts", { search: "acme", filter: "phone" }).text).toContain("ph +61 412 345 678");
    expect(t.run("archive_overview", {}).text).toContain("Messages: 4");
    expect(t.run("nope", {}).text).toBe("Unknown tool: nope");
  });

  it("write files only into the save folder", () => {
    const t = new MailTools(db, "panel", ctx());
    const r = t.run("save_file", { filename: "..\\..\\evil.bat", content: "x" });
    expect(r.file).toBeDefined();
    expect(path.dirname(r.file!)).toBe(path.join(dir, "out"));
    expect(path.basename(r.file!)).toBe("evil.bat.md");
  });

  it("propose a scan that waits for Start, and leave scans out of the desktop connector", async () => {
    await add("a.mbox", MAIL);
    const t = new MailTools(db, "panel", ctx());
    const r = t.run("start_scan", { title: "Issues", query: "acmelogistics", instruction: "Find complaints", fields: ["issue"] });
    expect(r.jobId).toBeGreaterThan(0);
    expect(new History(db).job(r.jobId!)).toMatchObject({ state: "waiting", total: 3, fields: ["issue"] });
    expect(toolDefs("desktop").some((d) => d.name === "start_scan")).toBe(false);
    expect(new MailTools(db, "desktop", ctx()).run("start_scan", {}).text).toBe("Unknown tool: start_scan");
  });
});

describe("providers", () => {
  it("read JSON items through fences and prose", () => {
    expect(parseItems('```json\n{"items":[{"a":1}]}\n```')).toEqual([{ a: 1 }]);
    expect(parseItems('Here you go: [{"a":2}] done')).toEqual([{ a: 2 }]);
    expect(() => parseItems("no json here")).toThrow();
  });

  it("read when a plan limit resets", () => {
    expect(limitReset("Claude AI usage limit reached|1767225600")).toBe(1767225600000);
    const now = new Date(2026, 11, 18, 14, 0);
    expect(new Date(limitReset("5-hour limit reached ∙ resets 3pm", now)!).getHours()).toBe(15);
    expect(limitReset("something else")).toBeNull();
  });

  it("pick sensible default models and estimate costs", () => {
    expect(defaultModel("claude-api", ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"], "chat")).toBe("claude-opus-5-5");
    expect(defaultModel("claude-api", ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"], "scan")).toBe("claude-haiku-5-5");
    expect(defaultModel("claude-code", [], "scan")).toBe("haiku");
    // 150,000 messages with Haiku 5.5 through the batch API: about ten dollars.
    expect(estimateCost("claude-api", "claude-haiku-5-5", 150_000, true)).toBeGreaterThan(5);
    expect(estimateCost("claude-api", "claude-haiku-5-5", 150_000, true)).toBeLessThan(15);
  });
});

// ---------------------------------------------------------------- engine, against a fake API

type Handler = (url: string, body: any) => unknown;

function fakeFetch(handler: Handler): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const out = handler(String(url), body);
    const text = typeof out === "string" ? out : JSON.stringify(out);
    return new Response(text, { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

function engineFor(fetchImpl: typeof fetch, extra: Partial<EngineConfig> = {}) {
  const events: AiEvent[] = [];
  const e = new Engine(db, (ev) => events.push(ev));
  e.configure({
    provider: "claude-api",
    chatModel: { "claude-api": "claude-opus-5-5", gemini: "gemini-4-carbon" },
    scanModel: { "claude-api": "claude-haiku-5-5", gemini: "gemini-3.8-flash" },
    cap: 20,
    saveDir: path.join(dir, "out"),
    enrich: false,
    keys: { "claude-api": "test-key", gemini: "test-key" },
    claudePath: null,
    workDir: path.join(dir, "work"),
    mcp: { execPath: "", script: "", dbPath: "", key: "" },
    fetch: fetchImpl,
    pollMs: 5,
    ...extra,
  });
  return { e, events };
}

const until = async (fn: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("engine", () => {
  it("runs a Claude API conversation through the mail tools and keeps it in history", async () => {
    await add("a.mbox", MAIL);
    let call = 0;
    const { e } = engineFor(
      fakeFetch((url, body) => {
        expect(url).toBe("https://api.anthropic.com/v1/messages");
        call++;
        if (call === 1) return { content: [{ type: "tool_use", id: "t1", name: "search_messages", input: { query: "overdue" } }], stop_reason: "tool_use", usage: {} };
        const last = body.messages[body.messages.length - 1];
        expect(last.content[0].content).toMatch(/^1 messages match/);
        return { content: [{ type: "text", text: "One overdue invoice: [4471](msg:4)." }], stop_reason: "end_turn", usage: {} };
      }),
    );
    const chatId = e.send(null, "Any overdue invoices?");
    await until(() => !e.chat(chatId).busy && e.chat(chatId).messages.some((m) => m.role === "assistant"));
    const msgs = e.chat(chatId).messages.map((m) => `${m.role}:${m.text}`);
    expect(msgs).toEqual(["user:Any overdue invoices?", 'step:Searched "overdue"', "assistant:One overdue invoice: [4471](msg:4)."]);
    expect(e.chats("4471").map((c) => c.id)).toEqual([chatId]);
    expect(e.chats("Any overdue")[0].title).toBe("Any overdue invoices?");
  });

  it("runs a Gemini conversation with function calls", async () => {
    await add("a.mbox", MAIL);
    let call = 0;
    const { e } = engineFor(
      fakeFetch((url, body) => {
        expect(url).toContain("generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent");
        expect(body.tools[0].functionDeclarations.find((d: any) => d.name === "search_messages").parameters.type).toBe("OBJECT");
        call++;
        if (call === 1) return { candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "count_messages", args: { query: "" } } }] } }] };
        expect(body.contents[2].parts[0].functionResponse.response.result).toMatch(/^4 messages match/);
        return { candidates: [{ content: { role: "model", parts: [{ text: "There are 4 messages." }] } }] };
      }),
      { provider: "gemini" },
    );
    const chatId = e.send(null, "How many?");
    await until(() => e.chat(chatId).messages.some((m) => m.role === "assistant"));
    expect(e.chat(chatId).chat.provider).toBe("gemini");
    expect(e.chat(chatId).messages.at(-1)!.text).toBe("There are 4 messages.");
  });

  it("runs a scan only after Start, stores items, and tells the conversation when done", async () => {
    await add("a.mbox", MAIL);
    let turn = 0;
    const { e } = engineFor(
      fakeFetch((_url, body) => {
        const prompt = body.messages?.[0]?.content;
        if (typeof prompt === "string" && prompt.startsWith("Instruction:")) {
          const ids = [...prompt.matchAll(/<email id="(\d+)">/g)].map((m) => Number(m[1]));
          return { content: [{ type: "text", text: JSON.stringify({ items: ids.map((id) => ({ message_id: id, issue: `issue ${id}` })) }) }], usage: { input_tokens: 1000, output_tokens: 100 } };
        }
        turn++;
        if (turn === 1) return { content: [{ type: "tool_use", id: "s", name: "start_scan", input: { title: "Acme issues", query: "acmelogistics", instruction: "List issues", fields: ["issue"] } }], stop_reason: "tool_use", usage: {} };
        if (turn === 2) return { content: [{ type: "text", text: "Press Start." }], stop_reason: "end_turn", usage: {} };
        expect(body.messages.at(-1).content).toContain("has finished: 3 messages read, 3 items found");
        return { content: [{ type: "text", text: "Two issues found." }], stop_reason: "end_turn", usage: {} };
      }),
    );
    const chatId = e.send(null, "Summarise issues with Acme");
    await until(() => !e.chat(chatId).busy && e.chat(chatId).messages.some((m) => m.text === "Press Start."));
    const job = e.chat(chatId).jobs[0];
    expect(job.state).toBe("waiting");
    expect(e.chat(chatId).messages.some((m) => m.role === "job" && m.meta?.jobId === job.id)).toBe(true);
    e.jobAction(job.id, "start");
    await until(() => e.chat(chatId).messages.some((m) => m.text === "Two issues found."));
    const done = e.chat(chatId).jobs[0];
    expect(done).toMatchObject({ state: "done", done: 3, items: 3 });
    expect(done.cost).toBeGreaterThan(0);
    const t = new MailTools(db, "panel", { saveDir: path.join(dir, "out"), chatId, provider: "claude-api", scanModel: "", cap: 0 });
    expect(t.run("read_scan_results", { scan_id: job.id }).text).toContain('"issue":"issue');
    const csvPath = t.run("export_scan_csv", { scan_id: job.id, filename: "issues.csv" }).file!;
    expect(fs.readFileSync(csvPath, "utf8")).toMatch(/^\uFEFFissue,message_id,Message date/);
  });

  it("sends large Claude scans through the batch API and pauses at the spending cap", async () => {
    await add("a.mbox", MAIL);
    const batches: any[] = [];
    const { e } = engineFor(
      fakeFetch((url, body) => {
        if (url.endsWith("/v1/messages/batches")) {
          batches.push(body);
          return { id: "b1", processing_status: "in_progress" };
        }
        if (url.endsWith("/batches/b1")) return { id: "b1", processing_status: "ended", results_url: "https://api.anthropic.com/v1/messages/batches/b1/results" };
        if (url.endsWith("/results")) {
          return batches[0].requests
            .map((r: any) => {
              const ids = [...r.params.messages[0].content.matchAll(/<email id="(\d+)">/g)].map((m: any) => Number(m[1]));
              return JSON.stringify({ custom_id: r.custom_id, result: { type: "succeeded", message: { content: [{ type: "text", text: JSON.stringify({ items: ids.map((id) => ({ message_id: id, x: 1 })) }) }], usage: { input_tokens: 4_000_000, output_tokens: 10 } } } });
            })
            .join("\n");
        }
        throw new Error("unexpected " + url);
      }),
      { batchOver: 0, cap: 0.1 },
    );
    const t = new MailTools(db, "panel", { saveDir: dir, chatId: null, provider: "claude-api", scanModel: "claude-haiku-5-5", cap: 0.1 });
    const { jobId } = t.run("start_scan", { title: "All", query: "", instruction: "x", fields: ["x"] });
    e.jobAction(jobId!, "start");
    await until(() => ["done", "paused"].includes(new History(db).job(jobId!)!.state));
    const j = new History(db).job(jobId!)!;
    expect(batches).toHaveLength(1);
    expect(j).toMatchObject({ done: 4, items: 4 });
    // 4M input tokens at Haiku's batch price is $0.20, past the $0.10 cap: but the scan had nothing
    // left, so it is done rather than paused.
    expect(j.state).toBe("done");
    expect(j.cost).toBeCloseTo(0.2, 5);
  });

  it("stores AI enrichment apart from the contacts it improves", async () => {
    await add("a.mbox", MAIL);
    const { e } = engineFor(
      fakeFetch((_url, body) => {
        const prompt: string = body.messages[0].content;
        expect(prompt).toContain('<person addr="dana@acmelogistics.com.au"');
        expect(prompt).not.toContain("Any news on the shipment");
        return { content: [{ type: "text", text: JSON.stringify({ items: [{ addr: "dana@acmelogistics.com.au", name: "Dana Lee", title: "Head of Operations", company: "Acme Logistics", phones: ["+61 412 345 678"], message_id: 1 }] }) }], usage: { input_tokens: 10, output_tokens: 10 } };
      }),
      { enrich: true },
    );
    await until(() => e.jobs().some((j) => j.kind === "enrich" && j.state === "done"));
    const dana = store.listContacts({ search: "dana", filter: "all", sort: "name", dir: "asc", offset: 0, limit: 5 }).rows[0];
    expect(dana).toMatchObject({ title: "Head of Operations", company: "Acme Logistics", detailsFromAi: true });
  });
});

describe("Apple Mail exports", () => {
  it("are read from the mbox file inside each .mbox package, including nested ones", async () => {
    const root = path.join(dir, "Export");
    for (const p of ["Inbox.mbox", "Work.mbox", "Work.mbox/Clients.mbox"]) fs.mkdirSync(path.join(root, p), { recursive: true });
    fs.writeFileSync(path.join(root, "Inbox.mbox", "mbox"), fake({ subject: "In" }));
    fs.writeFileSync(path.join(root, "Inbox.mbox", "table_of_contents"), "x");
    fs.writeFileSync(path.join(root, "Work.mbox", "mbox"), fake({ subject: "Work" }));
    fs.writeFileSync(path.join(root, "Work.mbox", "Clients.mbox", "mbox"), fake({ subject: "Clients" }));
    const found = expandMailboxPaths([root]);
    expect(found.map(sourceName)).toEqual(["Inbox", "Work", "Clients"]);
    expect(expandMailboxPaths([path.join(root, "Work.mbox", "Clients.mbox")]).map(sourceName)).toEqual(["Clients"]);
    // A plain folder is passed through for the Maildir / .eml reader.
    const plain = path.join(dir, "plain");
    fs.mkdirSync(plain);
    expect(expandMailboxPaths([plain])).toEqual([plain]);
    store.addSources([root]);
    expect(store.listSources().map((s) => `${s.name}:${s.kind}`)).toEqual(["Inbox:mbox", "Work:mbox", "Clients:mbox"]);
    for (const s of store.listSources()) await new Indexer(db).run(s.id);
    expect(store.listSources().map((s) => s.messageCount)).toEqual([1, 1, 1]);
  });
});
