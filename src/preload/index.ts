import { contextBridge, ipcRenderer, webUtils } from "electron";

const EVENTS = new Set(["progress", "sources-changed", "export-progress", "app-error", "contacts-progress", "ai-event", "menu"]);

contextBridge.exposeInMainWorld("bridge", {
  async call(name: string, ...args: unknown[]): Promise<unknown> {
    const r = await ipcRenderer.invoke("call", name, args);
    if (r && typeof r === "object" && "__error" in r) throw new Error(String((r as { __error: string }).__error));
    return r;
  },
  on(event: string, cb: (payload: unknown) => void): () => void {
    if (!EVENTS.has(event)) throw new Error("Unknown event");
    const fn = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on(event, fn);
    return () => ipcRenderer.removeListener(event, fn);
  },
  pathForFile(file: File): string {
    return webUtils.getPathForFile(file);
  },
});
