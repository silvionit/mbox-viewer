import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// The production page may load only its own files. Mail is shown in a frame that inherits this
// policy and then narrows it further; images are the one remote thing a message can ever ask for.
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: http:; " +
  "font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";

const csp = {
  name: "mboxviewer-csp",
  transformIndexHtml(html: string, ctx: { server?: unknown }) {
    return html.replace("<!--CSP-->", ctx.server ? "" : `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
  },
};

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/main/index.ts"),
          dbWorker: resolve(__dirname, "src/main/dbWorker.ts"),
          indexWorker: resolve(__dirname, "src/main/indexWorker.ts"),
          aiWorker: resolve(__dirname, "src/main/aiWorker.ts"),
          mcp: resolve(__dirname, "src/main/mcp.ts"),
        },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, "src/preload/index.ts") },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, "src/renderer/index.html") },
      },
    },
    plugins: [react(), csp],
  },
});
