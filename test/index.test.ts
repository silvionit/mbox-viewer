import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DB, WrongKeyError, openDb, rekey } from "../src/core/db";
import { Indexer, normaliseSubject } from "../src/core/indexer";
import { parseQuery } from "../src/core/query";
import { Store } from "../src/core/store";
import type { ListQuery, Scope } from "../src/shared/types";
import { fake, split, tmpDir, writeTmp } from "./helpers";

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

async function add(name: string, content: string, hooks = {}): Promise<number> {
  const p = writeTmp(dir, name, content);
  store.addSources([p]);
  const id = store.listSources().find((s) => s.path === p)!.id;
  await new Indexer(db).run(id, hooks);
  return id;
}

const q = (scope: Scope, search = "", extra: Partial<ListQuery> = {}): ListQuery => ({
  scope, search, sort: "date", dir: "desc", threaded: false, offset: 0, limit: 100, ...extra,
});
const subjects = (scope: Scope, search = "", extra: Partial<ListQuery> = {}) => {
  const r = store.list(q(scope, search, extra));
  expect(r.error).toBeNull();
  return r.rows.map((m) => m.subject);
};
const folder = (sourceId: number, fullName: string) => store.listFolders().find((f) => f.sourceId === sourceId && f.fullName === fullName)!;

const GMAIL = [
  fake({ subject: "Lunch", labels: "Inbox,Important,Opened", thrid: "100", date: "Mon, 1 Jan 2024 10:00:00 +0000", body: "Shall we get lunch on Tuesday?" }),
  fake({ subject: "Re: Lunch", labels: "Sent,Opened", thrid: "100", date: "Mon, 1 Jan 2024 11:00:00 +0000", from: "Bob <bob@example.com>", to: "alice@example.com", body: "Tuesday works." }),
  fake({ subject: "Invoice 42", labels: "Inbox,Unread,Work/Clients/Acme", thrid: "200", date: "Tue, 2 Jan 2024 09:00:00 +0000", from: "Billing <billing@acme.test>",
    headers: ['Content-Type: multipart/mixed; boundary="B"'],
    body: '--B\nContent-Type: text/plain\n\nPlease find the invoice attached.\n--B\nContent-Type: application/pdf; name="invoice-42.pdf"\nContent-Disposition: attachment\nContent-Transfer-Encoding: base64\n\nJVBERi0xLjQK\n--B--' }),
  fake({ subject: "You won", labels: "Spam", thrid: "300", date: "Wed, 3 Jan 2024 09:00:00 +0000", from: "x@spam.test", body: "Claim your prize" }),
  fake({ subject: "Café menu", labels: "Inbox,Archived,Starred", thrid: "400", date: "Thu, 4 Jan 2024 09:00:00 +0000", body: "The café has a new menu with crème brûlée." }),
].join("");

describe("indexing a Gmail export", () => {
  it("builds folders from labels, nests them, and keeps spam out of All mail", async () => {
    const id = await add("gmail.mbox", GMAIL);
    const src = store.listSources()[0];
    expect(src).toMatchObject({ state: "done", messageCount: 5, errorCount: 0, missing: false, changed: false });
    const names = store.listFolders().map((f) => `${f.fullName}:${f.count}`);
    expect(names).toEqual([":4", "Inbox:3", "Important:1", "Sent:1", "Spam:1", "Work:0", "Work/Clients:0", "Work/Clients/Acme:1"]);
    expect(folder(id, "Work/Clients/Acme").parentId).toBe(folder(id, "Work/Clients").id);
    expect(folder(id, "Inbox").kind).toBe("system");
    expect(subjects({ kind: "folder", id: folder(id, "Inbox").id })).toEqual(["Café menu", "Invoice 42", "Lunch"]);
    expect(subjects({ kind: "source", id })).toEqual(["Café menu", "Invoice 42", "Re: Lunch", "Lunch"]);
    expect(subjects({ kind: "folder", id: folder(id, "Spam").id })).toEqual(["You won"]);
    const unread = store.list(q({ kind: "source", id })).rows.find((m) => m.subject === "Invoice 42")!;
    expect(unread).toMatchObject({ unread: true, hasAttach: true });
    // Gmail's star arrives as the message's own star, not as a folder.
    expect(subjects({ kind: "source", id }, "is:starred")).toEqual(["Café menu"]);
  });

  it("threads by Gmail thread id", async () => {
    const id = await add("gmail.mbox", GMAIL);
    const r = store.list(q({ kind: "source", id }, "", { threaded: true }));
    expect(r.total).toBe(3);
    expect(r.rows.map((m) => [m.subject, m.threadCount])).toEqual([["Café menu", 1], ["Invoice 42", 1], ["Re: Lunch", 2]]);
    expect(store.getThread(r.rows[2].threadId).map((m) => m.subject)).toEqual(["Lunch", "Re: Lunch"]);
    // In the Inbox the thread has one message, and it is the Inbox one.
    const inbox = store.list(q({ kind: "folder", id: folder(id, "Inbox").id }, "", { threaded: true }));
    expect(inbox.rows.map((m) => [m.subject, m.threadCount])).toContainEqual(["Lunch", 1]);
  });

  it("reads a message back from its offset, with attachments", async () => {
    const id = await add("gmail.mbox", GMAIL);
    const row = store.list(q({ kind: "source", id }, "invoice")).rows[0];
    const d = store.getMessage(row.id);
    expect(d.text.trim()).toBe("Please find the invoice attached.");
    expect(d.attachments.map((a) => a.filename)).toEqual(["invoice-42.pdf"]);
    expect(d.labels).toContain("Work/Clients/Acme");
    const out = path.join(dir, "out.pdf");
    store.saveAttachment(row.id, d.attachments[0].path, out);
    expect(fs.readFileSync(out, "utf8")).toBe("%PDF-1.4\n");
    expect(store.getRaw(row.id).text).toContain("Subject: Invoice 42");
    expect(store.listAttachments({ search: "invoice", kind: "pdf", minSize: 0, sort: "date", dir: "desc", offset: 0, limit: 10 }).rows[0]).toMatchObject({
      filename: "invoice-42.pdf", subject: "Invoice 42",
    });
    expect(store.listAttachments({ search: "", kind: "image", minSize: 0, sort: "date", dir: "desc", offset: 0, limit: 10 }).total).toBe(0);
  });

  it("leaves the mbox untouched", async () => {
    const p = writeTmp(dir, "ro.mbox", GMAIL);
    const before = fs.statSync(p);
    store.addSources([p]);
    await new Indexer(db).run(store.listSources()[0].id);
    for (const m of store.list(q({ kind: "all" })).rows) store.getMessage(m.id);
    const after = fs.statSync(p);
    expect([after.size, after.mtimeMs]).toEqual([before.size, before.mtimeMs]);
  });
});

describe("search", () => {
  let id: number;
  beforeEach(async () => {
    id = await add("gmail.mbox", GMAIL);
  });
  const find = (s: string) => subjects({ kind: "source", id }, s).sort();

  it("matches words, phrases and prefixes, ignoring accents and case", () => {
    expect(find("tuesday")).toEqual(["Lunch", "Re: Lunch"]);
    expect(find('"lunch on tuesday"')).toEqual(["Lunch"]);
    expect(find("cafe")).toEqual(["Café menu"]);
    expect(find("CRÈME")).toEqual(["Café menu"]);
    expect(find("invo*")).toEqual(["Invoice 42"]);
    expect(find("tuesday -works")).toEqual(["Lunch"]);
    expect(find("nothingmatchesthis")).toEqual([]);
  });

  it("applies operators", () => {
    expect(find("from:bob")).toEqual(["Re: Lunch"]);
    expect(find("from:acme.test")).toEqual(["Invoice 42"]);
    expect(find("to:alice@example.com")).toEqual(["Re: Lunch"]);
    expect(find("subject:lunch")).toEqual(["Lunch", "Re: Lunch"]);
    expect(find("has:attachment")).toEqual(["Invoice 42"]);
    expect(find("filename:invoice")).toEqual(["Invoice 42"]);
    expect(find("label:inbox")).toEqual(["Café menu", "Invoice 42", "Lunch"]);
    expect(find("label:acme")).toEqual(["Invoice 42"]);
    expect(find("label:Work/Clients/Acme")).toEqual(["Invoice 42"]);
    expect(find("-label:inbox")).toEqual(["Re: Lunch", "You won"]);
    expect(find("is:unread")).toEqual(["Invoice 42"]);
    expect(find("after:2024-01-02 before:2024-01-04")).toEqual(["Invoice 42", "You won"]);
    expect(find("larger:1M")).toEqual([]);
    expect(find("smaller:1M").length).toBe(5);
    expect(find("lunch from:alice")).toEqual(["Lunch"]);
  });

  it("scopes to a folder and highlights", () => {
    const r = store.list(q({ kind: "folder", id: folder(id, "Sent").id }, "tuesday"));
    expect(r.rows.map((m) => m.subject)).toEqual(["Re: Lunch"]);
    expect(r.rows[0].match).toBe("\u0002Tuesday\u0003 works.");
    expect(r.terms).toEqual(["tuesday"]);
  });

  it("survives punctuation and odd input", () => {
    for (const s of ['"', "((", "AND", "a OR", "-", ":", "from:", '"" ""', "*", "NEAR(", "subject:\"", "http://example.com/a?b=c", "re: lunch"]) {
      expect(store.list(q({ kind: "all" }, s)).error).toBeNull();
    }
    expect(find("re: lunch")).toEqual(["Re: Lunch"]);
    expect(parseQuery("   ").empty).toBe(true);
  });

  it("sorts", () => {
    expect(subjects({ kind: "source", id }, "", { sort: "subject", dir: "asc" })).toEqual(["Café menu", "Invoice 42", "Lunch", "Re: Lunch"]);
    expect(subjects({ kind: "source", id }, "", { sort: "date", dir: "asc" })[0]).toBe("Lunch");
    expect(subjects({ kind: "all" }, "lunch OR menu", { sort: "date", dir: "asc" })).toEqual([]);
  });

  it("stars, tags and saved searches", () => {
    const m = store.list(q({ kind: "source", id }, "invoice")).rows[0];
    store.setStarred([m.id], true);
    expect(find("is:starred")).toEqual(["Café menu", "Invoice 42"]);
    const tag = store.createTag("To file");
    store.setTag([m.id], tag, true);
    expect(find('tag:"to file"')).toEqual(["Invoice 42"]);
    expect(store.listTags()).toEqual([{ id: tag, name: "To file", count: 1 }]);
    expect(store.getMessage(m.id).tags).toEqual([tag]);
    store.setTag([m.id], tag, false);
    expect(find('tag:"to file"')).toEqual([]);
    store.saveSearch("Bills", "from:acme.test has:attachment");
    expect(store.listSavedSearches().map((s) => s.name)).toEqual(["Bills"]);
  });
});

describe("resume, duplicates and removal", () => {
  it("stops between batches and resumes without losing or repeating a message", async () => {
    const many = Array.from({ length: 50 }, (_, i) => fake({ subject: `n${i}`, labels: "Inbox", thrid: String(i) })).join("");
    const p = writeTmp(dir, "many.mbox", many);
    store.addSources([p]);
    const id = store.listSources()[0].id;
    let batches = 0;
    const state = await new Indexer(db).run(id, { batchMessages: 7, shouldStop: () => ++batches === 3 });
    expect(state).toBe("paused");
    const mid = store.listSources()[0];
    expect(mid).toMatchObject({ state: "paused", messageCount: 21 });
    expect(mid.resumeOffset).toBeGreaterThan(0);
    // A new Indexer, as after restarting the app.
    expect(await new Indexer(db).run(id, { batchMessages: 7 })).toBe("done");
    expect(store.listSources()[0]).toMatchObject({ state: "done", messageCount: 50 });
    expect(store.list(q({ kind: "source", id })).total).toBe(50);
    expect(new Set(subjects({ kind: "source", id })).size).toBe(50);
    expect(split(many).length).toBe(50);
  });

  it("shows a message held by two exports once, and promotes the copy when the first export is removed", async () => {
    const shared = fake({ subject: "Shared", id: "same@example.com", labels: "Inbox", thrid: "1", body: "in both exports" });
    const a = await add("2023.mbox", shared + fake({ subject: "Only A", labels: "Inbox", thrid: "2" }));
    const b = await add("2024.mbox", shared + fake({ subject: "Only B", labels: "Inbox", thrid: "3" }));
    expect(subjects({ kind: "all" }).sort()).toEqual(["Only A", "Only B", "Shared"]);
    expect(subjects({ kind: "all" }, "exports")).toEqual(["Shared"]);
    expect(subjects({ kind: "source", id: b }).sort()).toEqual(["Only B", "Shared"]);
    const m = store.list(q({ kind: "all" }, "exports")).rows[0];
    expect(store.getMessage(m.id).copies.map((c) => c.sourceName)).toEqual(["2023.mbox", "2024.mbox"]);
    const people = store.listSenders({ mode: "person", search: "", sort: "count", dir: "desc", offset: 0, limit: 10 });
    expect(people.rows).toEqual([expect.objectContaining({ key: "alice@example.com", count: 3 })]);

    store.removeSource(a);
    expect(store.listSources().map((s) => s.id)).toEqual([b]);
    expect(subjects({ kind: "all" }).sort()).toEqual(["Only B", "Shared"]);
    expect(subjects({ kind: "all" }, "exports")).toEqual(["Shared"]);
    expect(store.listSenders({ mode: "domain", search: "", sort: "count", dir: "desc", offset: 0, limit: 10 }).rows[0]).toMatchObject({ key: "example.com", count: 2 });
    expect(store.listFolders().every((f) => f.sourceId === b)).toBe(true);
  });

  it("re-indexes a changed file from scratch", async () => {
    const p = writeTmp(dir, "grow.mbox", fake({ subject: "first" }));
    store.addSources([p]);
    const id = store.listSources()[0].id;
    await new Indexer(db).run(id);
    fs.appendFileSync(p, fake({ subject: "second" }));
    expect(store.listSources()[0].changed).toBe(true);
    store.reindexSource(id);
    await new Indexer(db).run(id);
    expect(store.listSources()[0]).toMatchObject({ changed: false, messageCount: 2 });
    expect(subjects({ kind: "source", id }).sort()).toEqual(["first", "second"]);
  });

  it("reports a source whose file has gone, and follows it when relocated", async () => {
    const id = await add("moved.mbox", fake({ subject: "movable", body: "still readable" }));
    const from = path.join(dir, "moved.mbox");
    const to = path.join(dir, "elsewhere.mbox");
    fs.renameSync(from, to);
    expect(store.listSources()[0].missing).toBe(true);
    const m = store.list(q({ kind: "source", id })).rows[0];
    expect(() => store.getMessage(m.id)).toThrow(/missing/);
    store.relocateSource(id, to);
    expect(store.listSources()[0]).toMatchObject({ missing: false, changed: false });
    expect(store.getMessage(m.id).text.trim()).toBe("still readable");
  });

  it("logs what it could not index and carries on", async () => {
    const id = await add("odd.mbox", fake({ subject: "dated" }) + fake({ subject: "undated", date: "nonsense", sep: "From nobody@xxx 1999" }));
    expect(store.listSources()[0]).toMatchObject({ state: "done", messageCount: 2, errorCount: 1 });
    const errs = store.listErrors(0, 10);
    expect(errs.rows[0]).toMatchObject({ sourceName: "odd.mbox", reason: "No usable date; sorted last" });
    expect(store.rawAt(errs.rows[0].id)).toContain("Subject: undated");
    // Undated mail sorts last, newest first.
    expect(subjects({ kind: "source", id })).toEqual(["dated", "undated"]);
  });
});

describe("other sources", () => {
  it("threads a plain mbox by References, then by subject", async () => {
    const id = await add(
      "plain.mbox",
      fake({ subject: "Plan", id: "a@x", date: "Mon, 1 Jan 2024 10:00:00 +0000" }) +
        fake({ subject: "Re: Plan", id: "b@x", headers: ["In-Reply-To: <a@x>", "References: <a@x>"], date: "Mon, 1 Jan 2024 11:00:00 +0000" }) +
        fake({ subject: "RE: [list] Plan", id: "c@x", date: "Mon, 1 Jan 2024 12:00:00 +0000" }) +
        fake({ subject: "Unrelated", id: "d@x", date: "Mon, 1 Jan 2024 13:00:00 +0000" }),
    );
    const r = store.list(q({ kind: "source", id }, "", { threaded: true }));
    expect(r.rows.map((m) => [m.subject, m.threadCount])).toEqual([["Unrelated", 1], ["RE: [list] Plan", 3]]);
    expect(store.listFolders().map((f) => f.kind)).toEqual(["all"]);
    expect(normaliseSubject("Re: Fwd: [team] RE[2]: Hello ")).toBe("hello");
  });

  it("indexes a Maildir and a folder of .eml files", async () => {
    const eml = (s: string) => fake({ subject: s }).split("\n").slice(1).join("\n");
    writeTmp(dir, "md/cur/1.host!2,S", eml("in inbox"));
    writeTmp(dir, "md/new/2.host", eml("new in inbox"));
    writeTmp(dir, "md/tmp/3.host", eml("never delivered"));
    writeTmp(dir, "md/.Sent/cur/4.host!2,S", eml("in sent"));
    writeTmp(dir, "loose/a.eml", eml("loose a"));
    writeTmp(dir, "loose/2023/b.eml", eml("loose b"));
    writeTmp(dir, "loose/notes.txt", "not mail");
    store.addSources([path.join(dir, "md"), path.join(dir, "loose")]);
    const [md, loose] = store.listSources();
    expect(md.kind).toBe("dir");
    await new Indexer(db).run(md.id);
    await new Indexer(db).run(loose.id);
    expect(subjects({ kind: "source", id: md.id }).sort()).toEqual(["in inbox", "in sent", "new in inbox"]);
    expect(subjects({ kind: "folder", id: folder(md.id, "Sent").id })).toEqual(["in sent"]);
    expect(subjects({ kind: "source", id: loose.id }).sort()).toEqual(["loose a", "loose b"]);
    expect(subjects({ kind: "folder", id: folder(loose.id, "2023").id })).toEqual(["loose b"]);
    const m = store.list(q({ kind: "source", id: loose.id }, "loose")).rows[0];
    expect(store.getMessage(m.id).text).toMatch(/^Body of message/);
  });
});

describe("export", () => {
  it("writes an mbox that splits back into the same messages, and .eml files", async () => {
    const id = await add("src.mbox", fake({ subject: "one", body: "a\n>From the start\nb" }) + fake({ subject: "two/with:bad*chars" }));
    const ids = store.resolveIds({ query: q({ kind: "source", id }) });
    expect(ids.length).toBe(2);
    const out = path.join(dir, "out.mbox");
    expect(store.exportMbox(ids, out)).toEqual({ written: 2, failed: 0 });
    const again = await add("out.mbox", fs.readFileSync(out, "latin1"));
    expect(subjects({ kind: "source", id: again }).sort()).toEqual(["one", "two/with:bad*chars"]);
    const one = store.list(q({ kind: "source", id: again }, "subject:one")).rows[0];
    expect(store.getMessage(one.id).text).toContain("a\nFrom the start\nb");

    const emlDir = path.join(dir, "eml");
    fs.mkdirSync(emlDir);
    expect(store.exportEml(ids, emlDir).written).toBe(2);
    const files = fs.readdirSync(emlDir);
    expect(files.length).toBe(2);
    expect(files.every((f) => /^[^<>:"/\\|?*]+\.eml$/.test(f))).toBe(true);
    expect(fs.readFileSync(path.join(emlDir, files[0]), "utf8")).not.toMatch(/^From /);
  });
});

describe("encryption", () => {
  it("encrypts in place, refuses a wrong passphrase, and decrypts again", async () => {
    await add("gmail.mbox", GMAIL);
    const file = path.join(dir, "index.db");
    rekey(db, "correct horse");
    expect(store.list(q({ kind: "all" }, "tuesday")).total).toBe(2);
    db.close();

    expect(fs.readFileSync(file).subarray(0, 15).toString()).not.toBe("SQLite format 3");
    expect(() => openDb(file)).toThrow(WrongKeyError);
    expect(() => openDb(file, { key: "wrong" })).toThrow(WrongKeyError);

    db = openDb(file, { key: "correct horse" });
    store = new Store(db);
    expect(store.list(q({ kind: "all" }, "tuesday")).total).toBe(2);
    rekey(db, "");
    db.close();
    db = openDb(file);
    store = new Store(db);
    expect(store.list(q({ kind: "all" }, "tuesday")).total).toBe(2);
    expect(fs.readFileSync(file).subarray(0, 15).toString()).toBe("SQLite format 3");
  });
});
