import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { root, work, win, ready } from "./local.mjs";

// Runs the Playwright suite against a new, empty local stack so the
// development database in work/ is never touched. Needs `npm run build:all`.
const state = join(work, "e2e-state");
rmSync(state, { recursive: true, force: true });
const env = {
  ...process.env,
  CANVAS_STATE_DIR: state,
  PLAYWRIGHT_BROWSERS_PATH:
    process.env.PLAYWRIGHT_BROWSERS_PATH || join(work, "browsers"),
};
const stack = spawn(process.execPath, ["scripts/dev.mjs"], {
  cwd: root,
  env,
  stdio: "inherit",
});
const stop = () => {
  if (stack.exitCode !== null) return;
  if (win) spawnSync("taskkill", ["/PID", String(stack.pid), "/T", "/F"]);
  else stack.kill("SIGTERM");
};
process.on("SIGINT", () => {
  stop();
  process.exit(130);
});
let code = 1;
try {
  await ready("http://127.0.0.1:5173", stack);
  await ready("http://127.0.0.1:8096/control/v1/info", stack);
  code =
    spawnSync(
      process.execPath,
      [
        "node_modules/@playwright/test/cli.js",
        "test",
        ...process.argv.slice(2),
      ],
      { cwd: root, env, stdio: "inherit" },
    ).status ?? 1;
} finally {
  stop();
}
process.exit(code);
