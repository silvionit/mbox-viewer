// Every query runs here, off the main process, so a slow search never freezes the window.
import { parentPort, workerData } from "node:worker_threads";
import { DB, WrongKeyError, openDb, rekey } from "../core/db";
import { Store } from "../core/store";

const { dbPath, key } = workerData as { dbPath: string; key: string };
const port = parentPort!;

/** The only Store methods the renderer may reach. */
const ALLOWED = new Set([
  "listSources", "addSources", "removeSource", "reindexSource", "relocateSource", "setSourceState",
  "listFolders", "list", "getThread", "getMessage", "getRaw", "saveAttachment", "saveAllAttachments",
  "listAttachments", "listSenders", "listErrors", "rawAt",
  "setStarred", "listTags", "createTag", "deleteTag", "setTag",
  "listSavedSearches", "saveSearch", "deleteSavedSearch",
  "resolveIds", "exportFileName", "listContacts", "contactsCsv", "contactsStatus",
]);

let db: DB;
let store: Store;

try {
  db = openDb(dbPath, { key: key || undefined, cacheMb: 128 });
  store = new Store(db);
  port.postMessage({ type: "ready" });
} catch (e) {
  port.postMessage(e instanceof WrongKeyError ? { type: "locked" } : { type: "fatal", error: String((e as Error).message ?? e) });
}

port.on("message", (msg: { id: number; method: string; args: unknown[] }) => {
  const { id, method, args } = msg;
  try {
    let result: unknown;
    if (method === "rekey") {
      rekey(db, String(args[0] ?? ""));
    } else if (method === "exportEml" || method === "exportMbox") {
      const [ids, dest] = args as [number[], string];
      result = store[method](ids, dest, (done) => port.postMessage({ type: "exportProgress", done, total: ids.length }));
    } else if (method === "close") {
      db.close();
    } else if (ALLOWED.has(method)) {
      result = (store as unknown as Record<string, (...a: unknown[]) => unknown>)[method](...args);
    } else {
      throw new Error(`Unknown method: ${method}`);
    }
    port.postMessage({ type: "result", id, ok: true, result });
  } catch (e) {
    port.postMessage({ type: "result", id, ok: false, error: String((e as Error).message ?? e) });
  }
});
