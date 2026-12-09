import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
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
    },
  },
  build: { chunkSizeWarningLimit: 2000 },
});
