// The main process's side of the AI panel: settings, keys, the AI worker and the desktop connector.
import { safeStorage } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { EngineConfig } from "../core/ai/engine";
import { defaultModel, findClaude } from "../core/ai/providers";
import type { AiEvent, AiProvider, AiSettings } from "../shared/types";

export interface AiConfig {
  provider?: AiProvider;
  chatModel?: Record<string, string>;
  scanModel?: Record<string, string>;
  cap?: number;
  saveDir?: string;
  enrich?: boolean;
  /** API keys, encrypted through safeStorage (Windows DPAPI, or the Mac Keychain), base64. */
  keys?: { "claude-api"?: string; gemini?: string };
}

export interface AiHost {
  config(): AiConfig;
  save(c: AiConfig): void;
  baseDir: string;
  dbPath(): string;
  key(): string;
  encrypted(): boolean;
  portable: boolean;
  downloads: string;
  send(ev: AiEvent): void;
}

let host: AiHost;
let worker: Worker | null = null;
let nextCall = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
let claude: { path: string; version: string } | null | undefined;

export function initAi(h: AiHost): void {
  host = h;
}

function claudeCode() {
  if (claude === undefined) claude = findClaude();
  return claude;
}

function decrypt(b64?: string): string {
  if (!b64) return "";
  try {
    return safeStorage.decryptString(Buffer.from(b64, "base64"));
  } catch {
    return "";
  }
}

function keys(): EngineConfig["keys"] {
  const k = host.config().keys ?? {};
  return { "claude-api": decrypt(k["claude-api"]) || undefined, gemini: decrypt(k.gemini) || undefined };
}

const saveDir = () => host.config().saveDir || host.downloads;
const mcpScript = () => path.join(__dirname, "mcp.js");

function engineConfig(): EngineConfig {
  const c = host.config();
  return {
    provider: c.provider ?? "off",
    chatModel: { "claude-code": "opus", ...c.chatModel },
    scanModel: { "claude-code": "haiku", ...c.scanModel },
    cap: c.cap ?? 20,
    saveDir: saveDir(),
    enrich: !!c.enrich,
    keys: keys(),
    claudePath: claudeCode()?.path ?? null,
    workDir: path.join(host.baseDir, "ai"),
    mcp: { execPath: process.execPath, script: mcpScript(), dbPath: host.dbPath(), key: host.key() },
  };
}

// ---------------------------------------------------------------- worker

export function startAi(): void {
  if (worker) return;
  const w = new Worker(path.join(__dirname, "aiWorker.js"), { workerData: { dbPath: host.dbPath(), key: host.key() } });
  worker = w;
  w.on("message", (m: any) => {
    if (m.type === "ready") void call("configure", engineConfig()).catch(() => {});
    else if (m.type === "event") host.send(m.ev);
    else if (m.type === "result") {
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
    if (worker === w) worker = null;
  });
  w.on("exit", () => {
    if (worker === w) worker = null;
  });
}

export async function stopAi(): Promise<void> {
  const w = worker;
  if (!w) return;
  worker = null;
  try {
    await Promise.race([callOn(w, "shutdown"), new Promise((r) => setTimeout(r, 2000))]);
  } catch {
    /* gone */
  }
  await w.terminate();
}

function callOn<T>(w: Worker, method: string, ...args: unknown[]): Promise<T> {
  const id = nextCall++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, method, args });
  });
}

export function call<T = any>(method: string, ...args: unknown[]): Promise<T> {
  if (!worker) return Promise.reject(new Error("The index is not open."));
  return callOn<T>(worker, method, ...args);
}

const reconfigure = () => (worker ? call("configure", engineConfig()) : Promise.resolve());

// ---------------------------------------------------------------- settings

export function settings(): AiSettings {
  const c = host.config();
  const k = c.keys ?? {};
  return {
    provider: c.provider ?? "off",
    chatModel: { "claude-code": "opus", ...c.chatModel },
    scanModel: { "claude-code": "haiku", ...c.scanModel },
    cap: c.cap ?? 20,
    saveDir: saveDir(),
    enrich: !!c.enrich,
    hasKey: { "claude-api": !!k["claude-api"], gemini: !!k.gemini },
    claudeCode: claudeCode() ?? null,
    connector: connectorState(),
  };
}

export async function setSettings(patch: Partial<Pick<AiSettings, "provider" | "chatModel" | "scanModel" | "cap" | "saveDir" | "enrich">>): Promise<AiSettings> {
  const c = { ...host.config() };
  if (patch.provider) c.provider = patch.provider;
  if (patch.chatModel) c.chatModel = { ...c.chatModel, ...patch.chatModel };
  if (patch.scanModel) c.scanModel = { ...c.scanModel, ...patch.scanModel };
  if (patch.cap !== undefined) c.cap = Math.max(0, Math.min(10_000, Number(patch.cap) || 0));
  if (patch.saveDir !== undefined) c.saveDir = patch.saveDir || undefined;
  if (patch.enrich !== undefined) c.enrich = !!patch.enrich;
  host.save(c);
  await reconfigure();
  if (patch.saveDir !== undefined && connectorState().installed) installConnector();
  return settings();
}

/** Checks a key by listing models with it, then stores it encrypted. An empty key removes it. */
export async function setKey(provider: "claude-api" | "gemini", key: string): Promise<{ settings: AiSettings; models: string[] }> {
  const c = { ...host.config(), keys: { ...host.config().keys } };
  const k = key.trim();
  let models: string[] = [];
  if (!k) delete c.keys[provider];
  else {
    if (!safeStorage.isEncryptionAvailable()) throw new Error(process.platform === "darwin" ? "The Keychain could not protect the key, so it was not saved." : "Windows cannot protect the key on this PC, so it was not saved.");
    models = await modelsFor(provider, { [provider]: k });
    c.keys[provider] = safeStorage.encryptString(k).toString("base64");
    // First key for a provider: pick its default models.
    c.chatModel = { ...c.chatModel, [provider]: c.chatModel?.[provider] && models.includes(c.chatModel[provider]) ? c.chatModel[provider] : defaultModel(provider, models, "chat") };
    c.scanModel = { ...c.scanModel, [provider]: c.scanModel?.[provider] && models.includes(c.scanModel[provider]) ? c.scanModel[provider] : defaultModel(provider, models, "scan") };
    if (!c.provider || c.provider === "off") c.provider = provider;
  }
  host.save(c);
  await reconfigure();
  return { settings: settings(), models };
}

async function modelsFor(provider: AiProvider, k: EngineConfig["keys"]): Promise<string[]> {
  if (worker) return call<string[]>("models", provider, k);
  const { listModels } = await import("../core/ai/providers");
  return listModels(provider, k);
}

export function models(provider: AiProvider): Promise<string[]> {
  return modelsFor(provider, keys());
}

export function recheckClaude(): AiSettings {
  claude = findClaude();
  void reconfigure();
  return settings();
}

/** Files the panel may open: only what sits in the save folder. */
export function isOpenable(file: string): boolean {
  const dir = path.resolve(saveDir()) + path.sep;
  return path.resolve(file).startsWith(dir) && fs.existsSync(file);
}

export function currentSaveDir(): string {
  return saveDir();
}

// ---------------------------------------------------------------- Claude desktop connector

const ENTRY = "mbox-viewer";

function desktopConfigPath(): string | null {
  if (process.platform === "darwin") {
    // Documented location for the Claude desktop app on a Mac.
    const dir = path.join(os.homedir(), "Library", "Application Support", "Claude");
    return fs.existsSync(dir) ? path.join(dir, "claude_desktop_config.json") : null;
  }
  const roaming = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const candidates: string[] = [];
  // The Store (MSIX) version keeps its files in a virtualised folder of its own.
  try {
    for (const d of fs.readdirSync(path.join(local, "Packages"))) {
      if (/^(Anthropic\.)?Claude_/i.test(d)) candidates.push(path.join(local, "Packages", d, "LocalCache", "Roaming", "Claude", "claude_desktop_config.json"));
    }
  } catch {
    /* no packages folder */
  }
  const classic = path.join(roaming, "Claude", "claude_desktop_config.json");
  candidates.push(classic);
  const existing = candidates.find((c) => fs.existsSync(c));
  if (existing) return existing;
  if (candidates.length > 1) return candidates[0];
  return fs.existsSync(path.dirname(classic)) ? classic : null;
}

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function connectorState(): AiSettings["connector"] {
  const file = desktopConfigPath();
  let reason = "";
  if (host.portable) reason = "Not available in the portable version.";
  else if (host.encrypted()) reason = "Not available while the index is encrypted.";
  else if (!file) reason = "The Claude desktop app was not found.";
  const installed = !!file && !!readJson(file)?.mcpServers?.[ENTRY];
  return { installed, available: !reason, reason, configPath: file ?? "" };
}

export function connectorEntry(): Record<string, unknown> {
  return {
    command: process.execPath,
    args: [mcpScript()],
    env: { ELECTRON_RUN_AS_NODE: "1", MBOX_DB: host.dbPath(), MBOX_PROFILE: "desktop", MBOX_SAVE_DIR: saveDir() },
  };
}

export function installConnector(): AiSettings {
  const st = connectorState();
  if (!st.available) throw new Error(st.reason);
  const file = st.configPath;
  let json: any = {};
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, "utf8");
    json = readJson(file);
    if (!json || typeof json !== "object") throw new Error("The Claude desktop app's settings file could not be read, so it was left alone.");
    fs.writeFileSync(file + ".bak", text);
  } else fs.mkdirSync(path.dirname(file), { recursive: true });
  json.mcpServers = { ...(json.mcpServers ?? {}), [ENTRY]: connectorEntry() };
  fs.writeFileSync(file, JSON.stringify(json, null, 2));
  return settings();
}

export function removeConnector(): AiSettings {
  const file = desktopConfigPath();
  const json = file ? readJson(file) : null;
  if (file && json?.mcpServers?.[ENTRY]) {
    fs.writeFileSync(file + ".bak", fs.readFileSync(file, "utf8"));
    delete json.mcpServers[ENTRY];
    fs.writeFileSync(file, JSON.stringify(json, null, 2));
  }
  return settings();
}
