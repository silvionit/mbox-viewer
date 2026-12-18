import { BrowserWindow, Menu, app, dialog, ipcMain, nativeTheme, session, shell } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { AppState, ContactQuery, ExportFormat, ExportTarget, MessageDetail, Progress } from "../shared/types";
import * as ai from "./ai";

const isDev = !!process.env.ELECTRON_RENDERER_URL;

// Everything the app writes lives under %LOCALAPPDATA% on Windows and ~/Library/Application Support
// on a Mac: the index runs to gigabytes and must not sit in a roaming profile or a synced folder.
// The portable build keeps its data in a folder beside the exe instead, so it leaves nothing behind.
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
const isMac = process.platform === "darwin";
const osDataDir = process.platform === "win32" ? process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local") : app.getPath("appData");
const baseDir = process.env.MBOXVIEWER_HOME || (portableDir && path.join(portableDir, "MboxViewerData")) || path.join(osDataDir, "MboxViewer");
fs.mkdirSync(baseDir, { recursive: true });
app.setPath("userData", path.join(baseDir, "app"));

interface Config {
  dataDir?: string;
  theme?: "system" | "light" | "dark";
  bounds?: { x?: number; y?: number; width: number; height: number; maximized?: boolean };
  ai?: ai.AiConfig;
}
const configFile = path.join(baseDir, "config.json");
let config: Config = {};
try {
  config = JSON.parse(fs.readFileSync(configFile, "utf8"));
} catch {
  /* first run */
}
const saveConfig = () => fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
const dataDir = () => config.dataDir || baseDir;
const dbPath = () => path.join(dataDir(), "index.db");

let win: BrowserWindow | null = null;
/** Set once startup has opened the index and made the first window. */
let started = false;
let key = "";
let locked = false;
let encrypted = false;

const send = (channel: string, payload?: unknown) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

// ---------------------------------------------------------------- query worker

let dbWorker: Worker | null = null;
let nextCall = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

function startDb(): Promise<"ready" | "locked"> {
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, "dbWorker.js"), { workerData: { dbPath: dbPath(), key } });
    w.on("message", (m: any) => {
      if (m.type === "ready") {
        dbWorker = w;
        resolve("ready");
      } else if (m.type === "locked") {
        void w.terminate();
        resolve("locked");
      } else if (m.type === "fatal") {
        void w.terminate();
        reject(new Error(m.error));
      } else if (m.type === "exportProgress") {
        send("export-progress", { done: m.done, total: m.total });
      } else if (m.type === "result") {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.ok) p.resolve(m.result);
        else p.reject(new Error(m.error));
      }
    });
    w.on("error", (e) => {
      for (const p of pending.values()) p.reject(e);
      pending.clear();
      reject(e);
    });
  });
}

function db<T = any>(method: string, ...args: unknown[]): Promise<T> {
  if (!dbWorker) return Promise.reject(new Error("The index is not open."));
  const id = nextCall++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    dbWorker!.postMessage({ id, method, args });
  });
}

async function stopDb(): Promise<void> {
  await ai.stopAi();
  if (!dbWorker) return;
  try {
    await db("close");
  } catch {
    /* already gone */
  }
  await dbWorker.terminate();
  dbWorker = null;
}

// ---------------------------------------------------------------- index worker

let indexWorker: Worker | null = null;
let indexingId: number | null = null;
const idleWaiters: (() => void)[] = [];
const releaseWaiters = new Map<number, (() => void)[]>();

function startIndexer(): void {
  if (indexWorker) {
    indexWorker.postMessage({ type: "wake" });
    return;
  }
  const w = new Worker(path.join(__dirname, "indexWorker.js"), { workerData: { dbPath: dbPath(), key } });
  indexWorker = w;
  w.on("message", (m: any) => {
    if (m.type === "progress") {
      const p = m.progress as Progress;
      if (p.state === "indexing") indexingId = p.sourceId;
      else {
        if (indexingId === p.sourceId) indexingId = null;
        releaseWaiters.get(p.sourceId)?.forEach((f) => f());
        releaseWaiters.delete(p.sourceId);
        send("sources-changed");
      }
      send("progress", p);
    } else if (m.type === "idle") {
      indexingId = null;
      for (const fns of releaseWaiters.values()) fns.forEach((f) => f());
      releaseWaiters.clear();
      idleWaiters.splice(0).forEach((f) => f());
      send("sources-changed");
    } else if (m.type === "changed") {
      send("sources-changed");
    } else if (m.type === "contacts") {
      send("contacts-progress", { done: m.done, processed: m.processed, total: m.total });
    } else if (m.type === "error") {
      send("app-error", m.error);
    }
  });
  w.on("error", (e) => {
    indexWorker = null;
    indexingId = null;
    idleWaiters.splice(0).forEach((f) => f());
    send("app-error", String(e.message ?? e));
  });
  w.on("exit", () => {
    if (indexWorker === w) indexWorker = null;
  });
}

/** Stops work on one source and resolves once its last batch is committed. */
function releaseSource(id: number): Promise<void> {
  if (!indexWorker) return Promise.resolve();
  if (indexingId !== id) {
    indexWorker.postMessage({ type: "pause", sourceId: id });
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const list = releaseWaiters.get(id) ?? [];
    list.push(resolve);
    releaseWaiters.set(id, list);
    indexWorker!.postMessage({ type: "pause", sourceId: id });
  });
}

/** Stops the indexer entirely. Returns the source it was working on, so it can be resumed. */
async function stopIndexer(): Promise<number | null> {
  if (!indexWorker) return null;
  const was = indexingId;
  const w = indexWorker;
  await new Promise<void>((resolve) => {
    idleWaiters.push(resolve);
    w.postMessage({ type: "stopAll" });
    setTimeout(resolve, 30_000);
  });
  await w.terminate();
  indexWorker = null;
  indexingId = null;
  return was;
}

// ---------------------------------------------------------------- dialogs

// Development only: answers every file dialog with this folder so flows can be tested unattended.
const autoDest = !app.isPackaged ? process.env.MBOXVIEWER_AUTO_DEST : undefined;
const dlg = {
  open: (opts: Electron.OpenDialogOptions) => (autoDest ? Promise.resolve({ canceled: false, filePaths: [autoDest] }) : dialog.showOpenDialog(win!, opts)),
  save: (opts: Electron.SaveDialogOptions) =>
    autoDest ? Promise.resolve({ canceled: false, filePath: path.join(autoDest, path.basename(opts.defaultPath ?? "out")) }) : dialog.showSaveDialog(win!, opts),
  confirm: (opts: Electron.MessageBoxOptions) => (autoDest ? Promise.resolve({ response: 0 }) : dialog.showMessageBox(win!, opts)),
};

// ---------------------------------------------------------------- helpers

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function openExternal(url: string): void {
  if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url);
}

function printHtml(d: MessageDetail): string {
  const row = (k: string, v: string) => (v ? `<tr><th>${k}</th><td>${esc(v)}</td></tr>` : "");
  const when = d.row.date ? new Date(d.row.date).toLocaleString() : d.dateRaw;
  const body = d.html ?? `<pre>${esc(d.text)}</pre>`;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
  .mv-head{font:13px/1.5 "Segoe UI",-apple-system,system-ui,sans-serif;border-bottom:1px solid #999;margin-bottom:16px;padding-bottom:10px;color:#000}
  .mv-head h1{font-size:17px;margin:0 0 8px} .mv-head th{text-align:left;padding-right:12px;color:#555;font-weight:400;vertical-align:top}
  pre{white-space:pre-wrap;word-wrap:break-word;font:13px/1.5 Consolas,Menlo,monospace}
</style></head><body>
<div class="mv-head"><h1>${esc(d.subject || "(no subject)")}</h1><table>
${row("From", d.from)}${row("To", d.to)}${row("Cc", d.cc)}${row("Date", when)}
${row("Attachments", d.attachments.filter((a) => !a.inline).map((a) => a.filename).join(", "))}
</table></div>${body}</body></html>`;
}

async function exportPdf(ids: number[], dir: string): Promise<{ written: number; failed: number }> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mboxviewer-pdf-"));
  const pdfSession = session.fromPartition("pdf-export");
  // Printing must never fetch anything: no tracking pixel fires because a message was exported.
  pdfSession.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !details.url.startsWith("file:") && !details.url.startsWith("data:") }));
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, session: pdfSession } });
  let written = 0;
  let failed = 0;
  try {
    for (const id of ids) {
      try {
        const d = await db<MessageDetail>("getMessage", id);
        const name = await db<string>("exportFileName", id);
        const htmlFile = path.join(tmp, "m.html");
        fs.writeFileSync(htmlFile, printHtml(d));
        await w.loadFile(htmlFile);
        const pdf = await w.webContents.printToPDF({ printBackground: true, pageSize: "A4" });
        let out = path.join(dir, name + ".pdf");
        for (let i = 2; fs.existsSync(out); i++) out = path.join(dir, `${name} (${i}).pdf`);
        fs.writeFileSync(out, pdf);
        written++;
      } catch {
        failed++;
      }
      send("export-progress", { done: written + failed, total: ids.length });
    }
  } finally {
    w.destroy();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { written, failed };
}

function appState(): AppState {
  return { locked, encrypted, dataDir: dataDir(), theme: config.theme ?? "system", version: app.getVersion() };
}

async function openIndex(): Promise<void> {
  const r = await startDb();
  locked = r === "locked";
  if (locked) encrypted = true;
  else {
    encrypted = !!key;
    startIndexer();
    ai.startAi();
    flushOpenFiles();
  }
}

// Files handed to the app by Finder (double-click, Open With, a drop on the Dock icon). They can
// arrive before the index is open, or while it is locked, so they wait here until it is.
const openQueue: string[] = [];
function flushOpenFiles(): void {
  if (!dbWorker || locked || !openQueue.length) return;
  const paths = openQueue.splice(0);
  void Promise.resolve(handlers.addFiles(paths)).catch((e: Error) => send("app-error", String(e.message ?? e)));
}
app.on("open-file", (e, p) => {
  e.preventDefault();
  openQueue.push(p);
  flushOpenFiles();
  if (started && !win) createWindow();
});

ai.initAi({
  config: () => config.ai ?? {},
  save: (c) => {
    config.ai = c;
    saveConfig();
  },
  baseDir,
  dbPath,
  key: () => key,
  encrypted: () => encrypted,
  portable: !!portableDir,
  downloads: app.getPath("downloads"),
  send: (ev) => send("ai-event", ev),
});

// ---------------------------------------------------------------- IPC

/** Store methods the renderer may call directly. */
const PASSTHROUGH = new Set([
  "listSources", "listFolders", "list", "getThread", "getMessage", "getRaw", "listAttachments", "listSenders",
  "listErrors", "rawAt", "setStarred", "listTags", "createTag", "deleteTag", "setTag", "listSavedSearches",
  "saveSearch", "deleteSavedSearch", "listContacts", "contactsStatus",
]);

const handlers: Record<string, (...args: any[]) => Promise<unknown> | unknown> = {
  getState: () => appState(),

  async unlock(pass: string) {
    key = String(pass ?? "");
    await openIndex();
    if (locked) key = "";
    return appState();
  },

  async addFiles(paths?: string[]) {
    let list = paths;
    if (!list) {
      const r = await dlg.open({
        title: "Add mbox files",
        // On a Mac an Apple Mail export is a ".mbox" package, which the dialog treats as a file.
        properties: ["openFile", "multiSelections", ...(isMac ? (["openDirectory"] as const) : [])],
        filters: [
          { name: "Mailbox files", extensions: ["mbox", "mbx", "eml", "*"] },
          { name: "All files", extensions: ["*"] },
        ],
      });
      if (r.canceled) return { added: 0, skipped: [] };
      list = r.filePaths;
    }
    const result = await db("addSources", list);
    startIndexer();
    send("sources-changed");
    return result;
  },

  async addFolder() {
    const r = await dlg.open({ title: "Add a Maildir or a folder of .eml files", properties: ["openDirectory"] });
    if (r.canceled) return { added: 0, skipped: [] };
    const result = await db("addSources", r.filePaths);
    startIndexer();
    send("sources-changed");
    return result;
  },

  async pauseSource(id: number) {
    await releaseSource(id);
    send("sources-changed");
  },

  async resumeSource(id: number) {
    await db("setSourceState", id, "pending");
    startIndexer();
    send("sources-changed");
  },

  async removeSource(id: number, name: string) {
    const r = await dlg.confirm({
      type: "question",
      buttons: ["Remove", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: `Remove ${name} from the index?`,
      detail: "The file itself is not deleted.",
    });
    if (r.response !== 0) return false;
    await releaseSource(id);
    await db("removeSource", id);
    send("sources-changed");
    return true;
  },

  async reindexSource(id: number) {
    await releaseSource(id);
    await db("reindexSource", id);
    startIndexer();
    send("sources-changed");
  },

  async relocateSource(id: number, isDir: boolean) {
    const r = await dlg.open({ title: "Locate the file", properties: [isDir ? "openDirectory" : "openFile"] });
    if (r.canceled) return false;
    await db("relocateSource", id, r.filePaths[0]);
    send("sources-changed");
    return true;
  },

  revealSource(p: string) {
    shell.showItemInFolder(p);
  },

  async saveAttachment(messageId: number, partPath: string, filename: string) {
    const r = await dlg.save({ defaultPath: path.join(app.getPath("downloads"), filename.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")) });
    if (r.canceled || !r.filePath) return null;
    await db("saveAttachment", messageId, partPath, r.filePath);
    return r.filePath;
  },

  async saveAllAttachments(messageId: number) {
    const r = await dlg.open({ title: "Save attachments to", properties: ["openDirectory", "createDirectory"] });
    if (r.canceled) return null;
    return { count: await db<number>("saveAllAttachments", messageId, r.filePaths[0]), dir: r.filePaths[0] };
  },

  async exportMessages(target: ExportTarget, format: ExportFormat) {
    const ids = await db<number[]>("resolveIds", target);
    if (!ids.length) return null;
    if (format === "mbox") {
      const r = await dlg.save({
        defaultPath: path.join(app.getPath("documents"), "export.mbox"),
        filters: [{ name: "Mailbox", extensions: ["mbox"] }],
      });
      if (r.canceled || !r.filePath) return null;
      return { ...(await db<{ written: number; failed: number }>("exportMbox", ids, r.filePath)), dest: r.filePath };
    }
    const r = await dlg.open({ title: `Export ${ids.length} message${ids.length === 1 ? "" : "s"} to`, properties: ["openDirectory", "createDirectory"] });
    if (r.canceled) return null;
    const dir = r.filePaths[0];
    const res = format === "pdf" ? await exportPdf(ids, dir) : await db<{ written: number; failed: number }>("exportEml", ids, dir);
    return { ...res, dest: dir };
  },

  openExternal(url: string) {
    openExternal(String(url));
  },

  /** Asks GitHub for the latest release. Only ever runs when the user presses Check for updates. */
  async checkUpdates() {
    const res = await fetch("https://api.github.com/repos/silvionit/mbox-viewer/releases/latest", {
      headers: { accept: "application/vnd.github+json", "user-agent": "MboxViewer" },
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!res) throw new Error("Could not reach GitHub.");
    if (res.status === 404) throw new Error("No releases have been published yet.");
    if (!res.ok) throw new Error(`GitHub returned ${res.status}.`);
    const r = (await res.json()) as { tag_name: string; html_url: string; published_at: string };
    const latest = String(r.tag_name).replace(/^v/, "");
    const current = app.getVersion();
    const num = (v: string) => v.split(/[.-]/).slice(0, 3).map((x) => Number(x) || 0);
    const [a, b] = [num(latest), num(current)];
    const newer = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    return { current, latest, newer: newer > 0, url: String(r.html_url), publishedAt: r.published_at };
  },

  async exportContacts(q: Partial<ContactQuery>) {
    const r = await dlg.save({ defaultPath: path.join(ai.currentSaveDir(), "contacts.csv"), filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, await db<string>("contactsCsv", q));
    return r.filePath;
  },

  // ---- AI
  aiSettings: () => ai.settings(),
  aiSetSettings: (patch: Parameters<typeof ai.setSettings>[0]) => ai.setSettings(patch ?? {}),
  aiSetKey: (provider: "claude-api" | "gemini", value: string) => {
    if (provider !== "claude-api" && provider !== "gemini") throw new Error("Unknown connection.");
    return ai.setKey(provider, String(value ?? ""));
  },
  aiModels: (provider: "claude-code" | "claude-api" | "gemini") => ai.models(provider),
  aiRecheckClaude: () => ai.recheckClaude(),
  async aiChooseSaveDir() {
    const r = await dlg.open({ title: "Save AI files to", defaultPath: ai.currentSaveDir(), properties: ["openDirectory", "createDirectory"] });
    if (r.canceled) return ai.settings();
    return ai.setSettings({ saveDir: r.filePaths[0] });
  },
  aiConnector: (on: boolean) => (on ? ai.installConnector() : ai.removeConnector()),
  aiChats: (search: string) => ai.call("chats", String(search ?? "")),
  aiChat: (id: number) => ai.call("chat", id),
  aiSend: (chatId: number | null, text: string) => ai.call("send", chatId, String(text ?? "")),
  aiStop: (chatId: number) => ai.call("stop", chatId),
  aiRename: (id: number, title: string) => ai.call("rename", id, String(title ?? "")),
  aiDelete: (id: number) => ai.call("remove", id),
  aiJobs: () => ai.call("jobs"),
  aiJobAction: (id: number, action: string) => {
    if (!["start", "pause", "continue", "stop"].includes(action)) throw new Error("Unknown action.");
    return ai.call("jobAction", id, action);
  },
  aiJobCsv: (id: number) => ai.call<string>("jobCsv", id),
  aiOpenFile(file: string, reveal?: boolean) {
    if (!ai.isOpenable(String(file))) throw new Error("That file is no longer there.");
    if (reveal) shell.showItemInFolder(file);
    else void shell.openPath(file);
  },

  setTheme(theme: "system" | "light" | "dark") {
    config.theme = theme;
    saveConfig();
    nativeTheme.themeSource = theme;
    return appState();
  },

  /** Encrypts the index, changes its passphrase, or (empty string) decrypts it. */
  async setEncryption(pass: string) {
    const newKey = String(pass ?? "");
    const resume = await stopIndexer();
    try {
      await db("rekey", newKey);
      key = newKey;
      encrypted = !!newKey;
    } finally {
      // Reopen so every connection uses the new key.
      await stopDb();
      await openIndex();
      if (resume !== null) await db("setSourceState", resume, "pending").catch(() => {});
      startIndexer();
    }
    return appState();
  },

  async chooseDataDir() {
    const r = await dlg.open({ title: "Keep the index in", properties: ["openDirectory", "createDirectory"] });
    if (r.canceled) return appState();
    const target = r.filePaths[0];
    if (path.resolve(target) === path.resolve(dataDir())) return appState();
    const resume = await stopIndexer();
    await stopDb();
    const from = dbPath();
    const to = path.join(target, "index.db");
    try {
      if (!fs.existsSync(to) && fs.existsSync(from)) {
        await fs.promises.copyFile(from, to);
        for (const ext of ["-wal", "-shm"]) fs.rmSync(from + ext, { force: true });
        fs.rmSync(from, { force: true });
      }
      config.dataDir = path.resolve(target) === path.resolve(baseDir) ? undefined : target;
      saveConfig();
    } finally {
      await openIndex();
      if (!locked && resume !== null) await db("setSourceState", resume, "pending").catch(() => {});
      if (!locked) startIndexer();
    }
    send("sources-changed");
    return appState();
  },
};

ipcMain.handle("call", async (event, name: string, args: unknown[]) => {
  if (!win || event.sender !== win.webContents) throw new Error("Refused.");
  try {
    if (name in handlers) return await handlers[name](...(args ?? []));
    if (PASSTHROUGH.has(name)) return await db(name, ...(args ?? []));
    throw new Error(`Unknown call: ${name}`);
  } catch (e) {
    // Electron prefixes rejected handler errors with noise; pass the message through cleanly.
    return { __error: String((e as Error).message ?? e) };
  }
});

// ---------------------------------------------------------------- window

function createWindow(): void {
  const b = config.bounds;
  win = new BrowserWindow({
    width: b?.width ?? 1400,
    height: b?.height ?? 900,
    x: b?.x,
    y: b?.y,
    minWidth: 900,
    minHeight: 560,
    show: false,
    title: "Mbox Viewer",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0f1626" : "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  if (b?.maximized) win.maximize();
  win.once("ready-to-show", () => win?.show());

  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  const appUrl = process.env.ELECTRON_RENDERER_URL;
  wc.on("will-navigate", (e, url) => {
    if (!(appUrl && url.startsWith(appUrl))) e.preventDefault();
  });
  // Mail is shown in a frame; nothing in a message may take that frame anywhere.
  wc.on("will-frame-navigate", (e) => {
    if (!e.isMainFrame && !e.url.startsWith("about:")) e.preventDefault();
  });

  win.on("close", () => {
    if (!win) return;
    const maximized = win.isMaximized();
    const nb = win.getNormalBounds();
    config.bounds = { x: nb.x, y: nb.y, width: nb.width, height: nb.height, maximized };
    try {
      saveConfig();
    } catch {
      /* not worth blocking exit */
    }
  });
  win.on("closed", () => (win = null));

  if (!app.isPackaged && process.env.MBOXVIEWER_AUTOMATION) wc.once("did-finish-load", () => void automate(process.env.MBOXVIEWER_AUTOMATION!));
  if (appUrl) void win.loadURL(appUrl);
  else void win.loadFile(path.join(__dirname, "../renderer/index.html"));
}

/** Development only: drives the window from a JSON script so the UI can be checked unattended. */
async function automate(file: string): Promise<void> {
  const steps = JSON.parse(fs.readFileSync(file, "utf8")) as { js?: string; wait?: number; shot?: string; quit?: boolean; until?: string; timeout?: number }[];
  const memory = () => Math.round(app.getAppMetrics().reduce((n, m) => n + m.memory.workingSetSize, 0) / 1024);
  for (const step of steps) {
    try {
      if (step.wait) await new Promise((r) => setTimeout(r, step.wait));
      if (step.js) console.log("[auto]", JSON.stringify(await win!.webContents.executeJavaScript(step.js, true)));
      if (step.until) {
        // Poll until the expression is truthy, logging memory across all processes as it goes.
        const end = Date.now() + (step.timeout ?? 600_000);
        let peak = 0;
        while (Date.now() < end) {
          const v = await win!.webContents.executeJavaScript(step.until, true);
          peak = Math.max(peak, memory());
          console.log("[auto] poll", JSON.stringify(v), `mem=${memory()}MB`);
          if (v && (v as { done?: boolean }).done) break;
          await new Promise((r) => setTimeout(r, 3000));
        }
        console.log(`[auto] peak memory ${peak}MB`);
      }
      if (step.shot) fs.writeFileSync(step.shot, (await win!.webContents.capturePage()).toPNG());
    } catch (e) {
      console.log("[auto] error", String((e as Error).message ?? e));
    }
    if (step.quit) app.quit();
  }
}

/** The Mac menu bar. Without an Edit menu, ⌘C, ⌘V and ⌘A do nothing in text boxes. */
function macMenu(): Menu {
  const toWindow = (action: string) => () => {
    if (!win) createWindow();
    send("menu", action);
  };
  return Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Settings…", accelerator: "Cmd+,", click: toWindow("settings") },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        { label: "Add Mailbox…", accelerator: "Cmd+O", click: toWindow("add-files") },
        { label: "Add Folder…", accelerator: "Cmd+Shift+O", click: toWindow("add-folder") },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
        { type: "separator" },
        { label: "Search All Mail", accelerator: "Cmd+F", click: toWindow("search-all") },
        { label: "Find in Email", accelerator: "Cmd+Alt+F", click: toWindow("find-in-message") },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Ask AI", accelerator: "Cmd+Shift+A", click: toWindow("ai") },
        { label: "Light or Dark", accelerator: "Cmd+Shift+L", click: toWindow("theme") },
        { type: "separator" },
        ...(isDev ? ([{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }] as const) : []),
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    { role: "help", submenu: [{ label: "Mbox Viewer Website", click: () => openExternal("https://mbox.atroesx.com/") }] },
  ]);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win && started) createWindow();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    nativeTheme.themeSource = config.theme ?? "system";
    if (isMac) Menu.setApplicationMenu(macMenu());
    else if (!isDev) Menu.setApplicationMenu(null);

    // The app itself is offline. The one thing allowed out is an image a message asks for, and the
    // reading pane's own policy blocks those until "Load images" is pressed.
    session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
      const u = details.url;
      const local = u.startsWith("file:") || u.startsWith("data:") || u.startsWith("blob:") || u.startsWith("devtools:") || u.startsWith("chrome-extension:");
      const dev = isDev && (u.startsWith(process.env.ELECTRON_RENDERER_URL!) || u.startsWith("ws:"));
      const image = /^https?:/i.test(u) && details.resourceType === "image";
      cb({ cancel: !(local || dev || image) });
    });
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

    try {
      await openIndex();
    } catch (e) {
      dialog.showErrorBox("Mbox Viewer could not open its index", `${String((e as Error).message ?? e)}\n\n${dbPath()}`);
      app.quit();
      return;
    }
    createWindow();
    started = true;
  });

  // A Mac app stays open with no window, and the Dock icon brings the window back.
  app.on("window-all-closed", () => {
    if (!isMac) app.quit();
  });
  app.on("activate", () => {
    if (started && !win) createWindow();
  });

  let quitting = false;
  app.on("before-quit", (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    // Let the indexer commit its batch; a source left "indexing" resumes at the next launch.
    const done = () => app.exit(0);
    const timer = setTimeout(done, 4000);
    (async () => {
      if (indexWorker) await indexWorker.terminate();
      await stopDb();
    })()
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        done();
      });
  });
}
