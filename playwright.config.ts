import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./scripts",
  testMatch: "browser.spec.ts",
  timeout: 90000,
  expect: { timeout: 15000 },
  workers: 1,
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    ...(process.env.CANVAS_BROWSER_MATRIX === "1"
      ? [{ name: "firefox", use: { browserName: "firefox" as const } }]
      : []),
  ],
  use: { trace: "retain-on-failure" },
  reporter: "list",
});
