import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const realStore = fileURLToPath(new URL("./src/store.ts", import.meta.url));
const mockStore = fileURLToPath(
  new URL("./src/mock/store.ts", import.meta.url),
);

// `vite build --mode mock` swaps the SpacetimeDB/companion client for an
// in-browser mock so the UI can be served as static files with no backend.
function mockBackend(): Plugin {
  return {
    name: "canvas-mock-backend",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !/(^|\/)store$/.test(source)) return null;
      const resolved = await this.resolve(source, importer, {
        ...options,
        skipSelf: true,
      });
      return resolved?.id === realStore ? mockStore : null;
    },
    transformIndexHtml(html) {
      return html.replace(
        "</title>",
        '</title><meta name="claude:search" content="Canvas, a collaborative whiteboard built on Excalidraw, running with an in-browser mock backend. Create boards from templates, draw, add sticky notes, comment, vote and save checkpoints. Data stays in this browser.">',
      );
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: mode === "mock" ? [react(), mockBackend()] : [react()],
  ...(mode === "mock" ? { base: "./" } : {}),
  test: { include: ["src/**/*.test.ts"] },
  server: {
    port: 5173,
    watch: {
      ignored: [
        "**/work/**",
        "**/spacetimedb/target/**",
        "**/companion/target/**",
        "**/licenses/**",
      ],
    },
    proxy: {
      "/api": { target: "http://127.0.0.1:3001", changeOrigin: true },
      "/security": { target: "http://127.0.0.1:3001", changeOrigin: false },
      // Like the production gateway: database traffic shares the app origin.
      "/v1": { target: "http://127.0.0.1:3000", ws: true, changeOrigin: true },
      "/control/v1": { target: "http://127.0.0.1:8096", changeOrigin: false },
    },
  },
  build:
    mode === "mock"
      ? { outDir: "work/dist-mock", chunkSizeWarningLimit: 2000 }
      : { chunkSizeWarningLimit: 2000 },
}));
