// Indexes queued sources one at a time on its own connection. WAL lets the query worker keep
// reading while this one writes.
import { parentPort, workerData } from "node:worker_threads";
import { backfillContacts } from "../core/contacts";
import { openDb } from "../core/db";
import { Indexer } from "../core/indexer";
import type { Progress } from "../shared/types";

const { dbPath, key } = workerData as { dbPath: string; key: string };
const port = parentPort!;
const db = openDb(dbPath, { key: key || undefined, cacheMb: 256 });

let running = false;
let current: number | null = null;
let stopCurrent = false;
let stopAll = false;

async function loop(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (!stopAll) {
      const next = db
        .prepare("SELECT id FROM source WHERE state IN ('indexing', 'pending') ORDER BY (state = 'indexing') DESC, id LIMIT 1")
        .pluck()
        .get() as number | undefined;
      if (next === undefined) {
        // Nothing to index: fill in contacts for mail indexed before contacts existed.
        const r = backfillContacts(db);
        if (r.total) port.postMessage({ type: "contacts", done: r.done, processed: r.processed, total: r.total });
        if (r.done) break;
        await new Promise((res) => setImmediate(res));
        continue;
      }
      current = next;
      stopCurrent = false;
      let last = 0;
      await new Indexer(db).run(next, {
        shouldStop: () => stopCurrent || stopAll,
        yield: () => new Promise((r) => setImmediate(r)),
        onProgress: (p: Progress) => {
          const now = Date.now();
          if (p.state !== "indexing" || now - last > 200) {
            last = now;
            port.postMessage({ type: "progress", progress: p });
          }
        },
      });
      current = null;
    }
  } catch (e) {
    port.postMessage({ type: "error", error: String((e as Error).message ?? e) });
  } finally {
    running = false;
    current = null;
    port.postMessage({ type: "idle" });
  }
}

port.on("message", (msg: { type: string; sourceId?: number }) => {
  if (msg.type === "wake") void loop();
  else if (msg.type === "pause") {
    if (msg.sourceId === current) stopCurrent = true;
    else {
      db.prepare("UPDATE source SET state = 'paused' WHERE id = ? AND state IN ('pending', 'indexing')").run(msg.sourceId);
      port.postMessage({ type: "changed" });
    }
  } else if (msg.type === "stopAll") {
    stopAll = true;
    if (!running) {
      db.close();
      port.postMessage({ type: "idle" });
    }
  }
});

void loop();
