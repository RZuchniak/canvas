import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { cli, run, wasm, work } from "./local.mjs";

const command = process.argv[2];
const endpoint =
  process.env.CANVAS_LOCAL_DATABASE_URL || "http://127.0.0.1:3000";
const database = process.env.CANVAS_DATABASE || "canvas";
const configDir = join(resolve(process.env.CANVAS_STATE_DIR || work), "cli");
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(database))
  throw new Error("Invalid database name");

if (command === "generate") {
  await mkdir(configDir, { recursive: true });
  await run(cli, [
    "--root-dir",
    configDir,
    "generate",
    "--bin-path",
    wasm,
    "--lang",
    "typescript",
    "--out-dir",
    "src/module_bindings",
    "--yes",
    "--no-config",
  ]);
} else if (command === "publish") {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoint).hostname))
    throw new Error("Local publish helper only accepts loopback endpoints");
  await mkdir(configDir, { recursive: true });
  const ownerPath = join(configDir, "owner.json");
  let owner;
  try {
    owner = JSON.parse(await readFile(ownerPath, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    const response = await fetch(`${endpoint}/v1/identity`, { method: "POST" });
    if (!response.ok)
      throw new Error(`Create publisher identity: ${response.status}`);
    owner = await response.json();
    await writeFile(ownerPath, JSON.stringify(owner), {
      mode: 0o600,
      flag: "wx",
    });
  }
  if (typeof owner.token !== "string" || !owner.token)
    throw new Error("Invalid saved publisher credential");
  await run(cli, ["--root-dir", configDir, "login", "--token", owner.token]);
  await run(cli, [
    "--root-dir",
    configDir,
    "publish",
    "--server",
    endpoint,
    "--bin-path",
    wasm,
    "--delete-data=never",
    "--yes=remote,migrate,break-clients,skip-login",
    "--no-config",
    database,
  ]);
  const configured = await fetch(
    `${endpoint}/v1/database/${database}/call/configure_auth`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        process.env.CANVAS_AUTH_ISSUER || "localhost",
        process.env.CANVAS_AUTH_AUDIENCE || "spacetimedb",
      ]),
    },
  );
  if (!configured.ok)
    throw new Error(
      `Configure enrollment: ${configured.status} ${await configured.text()}`,
    );
  const workerPath = join(configDir, "archive-worker.json");
  let worker;
  try {
    worker = JSON.parse(await readFile(workerPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const response = await fetch(`${endpoint}/v1/identity`, { method: "POST" });
    if (!response.ok) throw new Error("Create archive worker identity failed");
    worker = await response.json();
    await writeFile(workerPath, JSON.stringify(worker), {
      mode: 0o600,
      flag: "wx",
    });
  }
  if (typeof worker.identity !== "string" || typeof worker.token !== "string")
    throw new Error("Invalid archive worker credential");
  const assigned = await fetch(
    `${endpoint}/v1/database/${database}/call/configure_archive_worker`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([["0x" + worker.identity.replace(/^0x/, "")]]),
    },
  );
  if (!assigned.ok)
    throw new Error(`Configure archive worker: ${assigned.status}`);
  console.log(`Published ${database} with data preservation enabled.`);
} else {
  console.log("Usage: node scripts/spacetime.mjs generate|publish");
  if (command && command !== "--help") process.exitCode = 1;
}
