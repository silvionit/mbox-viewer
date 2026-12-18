// Conversations and scans run here, so neither the window nor the query worker waits on them.
import { parentPort, workerData } from "node:worker_threads";
import { scanCsv, writeSafe } from "../core/aitools";
import { Engine, EngineConfig } from "../core/ai/engine";
import { listModels } from "../core/ai/providers";
import { openDb } from "../core/db";

const { dbPath, key } = workerData as { dbPath: string; key: string };
const port = parentPort!;
const db = openDb(dbPath, { key: key || undefined, cacheMb: 64 });
const engine = new Engine(db, (ev) => port.postMessage({ type: "event", ev }));
let cfg: EngineConfig | null = null;

const methods: Record<string, (...a: any[]) => unknown> = {
  configure: (c: EngineConfig) => {
    cfg = c;
    engine.configure(c);
  },
  chats: (search: string) => engine.chats(String(search ?? "")),
  chat: (id: number) => engine.chat(id),
  send: (chatId: number | null, text: string) => engine.send(chatId, String(text ?? "")),
  stop: (chatId: number) => engine.stop(chatId),
  rename: (id: number, title: string) => engine.rename(id, String(title ?? "")),
  remove: (id: number) => engine.remove(id),
  jobs: () => engine.jobs(),
  jobAction: (id: number, action: "start" | "pause" | "continue" | "stop") => engine.jobAction(id, action),
  jobCsv: (id: number) => {
    if (!cfg) throw new Error("The AI is still starting.");
    const title = (db.prepare("SELECT title FROM ai_job WHERE id = ?").pluck().get(id) as string | undefined) ?? `scan-${id}`;
    return writeSafe(cfg.saveDir, `${title}.csv`, scanCsv(db, id), ".csv");
  },
  models: (provider: EngineConfig["provider"], keys: EngineConfig["keys"]) => listModels(provider, keys),
  shutdown: () => {
    engine.shutdown();
    db.close();
  },
};

port.on("message", async (msg: { id: number; method: string; args: unknown[] }) => {
  try {
    const fn = methods[msg.method];
    if (!fn) throw new Error(`Unknown method: ${msg.method}`);
    const result = await fn(...(msg.args ?? []));
    port.postMessage({ type: "result", id: msg.id, ok: true, result });
  } catch (e) {
    port.postMessage({ type: "result", id: msg.id, ok: false, error: String((e as Error).message ?? e) });
  }
});
port.postMessage({ type: "ready" });
