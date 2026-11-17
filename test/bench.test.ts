// Not a test of correctness: times indexing and searching a real file.
//   MBOX_BENCH=D:\path\to\file.mbox npx vitest run test/bench.test.ts
// Skipped unless MBOX_BENCH is set. The index is written beside the system temp folder and removed.
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { openDb } from "../src/core/db";
import { Indexer } from "../src/core/indexer";
import { Store } from "../src/core/store";
import type { ListQuery } from "../src/shared/types";
import { tmpDir } from "./helpers";

const file = process.env.MBOX_BENCH;

it.skipIf(!file)(
  "indexes and searches a large mailbox",
  async () => {
    const dir = process.env.MBOX_BENCH_DIR || tmpDir();
    fs.mkdirSync(dir, { recursive: true });
    const dbFile = path.join(dir, "bench.db");
    for (const ext of ["", "-wal", "-shm"]) fs.rmSync(dbFile + ext, { force: true });
    const db = openDb(dbFile, { cacheMb: 256 });
    const store = new Store(db);
    store.addSources([file!]);
    const id = store.listSources()[0].id;
    const size = fs.statSync(file!).size;

    let peak = 0;
    const t0 = performance.now();
    await new Indexer(db).run(id, { onProgress: () => (peak = Math.max(peak, process.memoryUsage().rss)) });
    const secs = (performance.now() - t0) / 1000;
    const src = store.listSources()[0];
    console.log(
      `indexed ${(size / 1073741824).toFixed(2)} GB, ${src.messageCount} messages, ${src.errorCount} errors in ${secs.toFixed(1)}s ` +
        `(${(size / 1048576 / secs).toFixed(0)} MB/s, ${(src.messageCount / secs).toFixed(0)} msg/s), peak RSS ${(peak / 1048576).toFixed(0)} MB, ` +
        `index ${(fs.statSync(dbFile).size / 1048576).toFixed(0)} MB`,
    );
    expect(src.state).toBe("done");

    const time = (label: string, fn: () => unknown) => {
      const t = performance.now();
      const r = fn();
      console.log(`${label}: ${(performance.now() - t).toFixed(1)} ms`, typeof r === "number" ? `(${r})` : "");
    };
    const q = (search: string, extra: Partial<ListQuery> = {}): ListQuery => ({
      scope: { kind: "source", id }, search, sort: "date", dir: "desc", threaded: false, offset: 0, limit: 100, ...extra,
    });
    time("open folder, first page", () => store.list(q("")).total);
    time("open folder, threaded", () => store.list(q("", { threaded: true })).total);
    time("deep page (offset 80%)", () => store.list(q("", { offset: Math.floor(src.messageCount * 0.8) })).rows.length);
    time("sort by sender", () => store.list(q("", { sort: "from", dir: "asc" })).rows.length);
    time("search common word", () => store.list(q("invoice")).total);
    time("search two words", () => store.list(q("kitchen cabinets")).total);
    time("search phrase", () => store.list(q('"website launch"')).total);
    time("search rare + operator", () => store.list(q("from:zoe has:attachment résumé")).total);
    time("search everywhere", () => store.list(q("budget", { scope: { kind: "all" } })).total);
    const last = store.list(q("", { sort: "date", dir: "asc" })).rows[0];
    const newest = store.list(q("")).rows[0];
    time("open newest message (end of file)", () => store.getMessage(newest.id).text.length);
    time("open oldest message", () => store.getMessage(last.id).text.length);
    const big = store.list(q("has:attachment")).rows[0];
    time("open message with attachment", () => store.getMessage(big.id).attachments.length);
    const off = db.prepare("SELECT MAX(offset) FROM message").pluck().get() as number;
    console.log(`highest offset ${off} (${off > 2 ** 32 ? "past" : "below"} 4 GB)`);

    db.close();
    for (const ext of ["", "-wal", "-shm"]) fs.rmSync(dbFile + ext, { force: true });
  },
  3_600_000,
);
