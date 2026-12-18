import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { generateKeyPairSync } from "node:crypto";
import { join, resolve } from "node:path";
import {
  root,
  work,
  environment,
  standalone,
  exe,
  launch,
  run,
  ready,
} from "./local.mjs";

if (process.argv.includes("--help")) {
  console.log(
    "Usage: npm run dev:stack (after npm run build:all). Starts local database3000, companion3001, UI5173. Ctrl+C stops the stack. Never deletes saved data or keys in work/.",
  );
  process.exit();
}
const env = environment();
// Tests point this at an empty directory so development data is left alone.
const state = resolve(process.env.CANVAS_STATE_DIR || work);
const databaseUrl =
  process.env.CANVAS_LOCAL_DATABASE_URL || "http://127.0.0.1:3000";
const databaseAddress = new URL(databaseUrl);
if (!["127.0.0.1", "localhost"].includes(databaseAddress.hostname))
  throw new Error("Local development accepts only loopback database addresses");
await run(process.execPath, ["scripts/prepare-assets.mjs"]);
try {
  await fetch(`${databaseUrl}/v1/ping`, { signal: AbortSignal.timeout(500) });
  throw new Error(
    `Database endpoint ${databaseUrl} is already in use. Stop the existing stack before starting another.`,
  );
} catch (error) {
  if (error.message.includes("already in use")) throw error;
}
const keys = join(state, "stdb-keys");
await mkdir(keys, { recursive: true });
await mkdir(join(state, "stdb-data"), { recursive: true });
const privateKey = join(keys, "private.pem"),
  publicKey = join(keys, "public.pem");
if (!existsSync(privateKey)) {
  if (existsSync(join(state, "stdb-data", "metadata.toml")))
    throw new Error(
      "Existing database without signing key. Recover keys from backup; refusing to replace identities.",
    );
  const pair = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  await writeFile(privateKey, pair.privateKey, { mode: 0o600, flag: "wx" });
  await writeFile(publicKey, pair.publicKey, { mode: 0o644, flag: "wx" });
}
if (!existsSync(publicKey))
  throw new Error(
    "Public signing key missing; recover matching keypair from backup.",
  );
const children = [];
let shuttingDown = false;
async function stop() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of [...children].reverse()) {
    if (child.exitCode === null) child.kill("SIGTERM");
  }
  await Promise.all(
    children.map((child) =>
      child.exitCode === null
        ? new Promise((resolve) => {
            child.once("exit", resolve);
            setTimeout(resolve, 5000).unref();
          })
        : Promise.resolve(),
    ),
  );
}
process.on("SIGINT", () => {
  stop().then(() => process.exit(0));
});
process.on("SIGTERM", () => {
  stop().then(() => process.exit(0));
});
function service(command, args, extraEnv = {}) {
  const child = launch(command, args, { env: { ...env, ...extraEnv } });
  children.push(child);
  child.on("error", (error) => {
    console.error(error);
    stop().then(() => process.exit(1));
  });
  child.on("exit", (code) => {
    if (!shuttingDown) {
      console.error(`Service exited (${code})`);
      stop().then(() => process.exit(1));
    }
  });
  return child;
}
try {
  const db = service(standalone, [
    "start",
    "--listen-addr",
    `${databaseAddress.hostname}:${databaseAddress.port || "3000"}`,
    "--data-dir",
    join(state, "stdb-data"),
    "--jwt-priv-key-path",
    privateKey,
    "--jwt-pub-key-path",
    publicKey,
    "--non-interactive",
  ]);
  await ready(`${databaseUrl}/v1/ping`, db);
  await run(process.execPath, ["scripts/spacetime.mjs", "publish"]);
  const companion = service(
    join(env.CARGO_TARGET_DIR, "debug", `canvas-companion${exe}`),
    [],
    {
      CANVAS_LISTEN: "127.0.0.1:3001",
      CANVAS_SPACETIME_INTERNAL_URI: databaseUrl,
      CANVAS_SPACETIME_URI: databaseUrl,
      CANVAS_STATIC_DIR: join(root, "dist"),
      CANVAS_ASSET_DIR: join(state, "assets"),
      CANVAS_SECURITY_REPORTS_DIR: join(state, "security-reports"),
      CANVAS_ARCHIVE_DIR: join(state, "archives"),
    },
  );
  await ready("http://127.0.0.1:3001/api/health", companion);
  service(
    join(env.CARGO_TARGET_DIR, "debug", `canvas-companion${exe}`),
    ["--archive-worker"],
    {
      CANVAS_SPACETIME_INTERNAL_URI: databaseUrl,
      CANVAS_ARCHIVE_DIR: join(state, "archives"),
      CANVAS_ARCHIVE_TOKEN_FILE: join(state, "cli", "archive-worker.json"),
      CANVAS_ASSET_DIR: join(state, "assets"),
    },
  );
  const accounts = service(
    process.execPath,
    ["scripts/control-plane.mjs", "serve"],
    {
      CANVAS_CONTROL_DB: join(state, "accounts", "accounts.sqlite"),
      CANVAS_CONTROL_DEMO: "1",
    },
  );
  await ready("http://127.0.0.1:8096/control/v1/info", accounts);
  const vite = service(process.execPath, [
    join(root, "node_modules", "vite", "bin", "vite.js"),
    "--host",
    "127.0.0.1",
    "--strictPort",
  ]);
  await ready("http://127.0.0.1:5173", vite);
  console.log(
    "Canvas: http://127.0.0.1:5173 — private local data and keys remain in work/.",
  );
} catch (error) {
  console.error(error);
  await stop();
  process.exitCode = 1;
}
