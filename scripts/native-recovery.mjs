import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, writeFile, readFile, cp } from "node:fs/promises";
import { createHash, randomUUID, generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { createServer } from "node:net";
import {
  prepareArchiveRecovery,
  verifyArchiveRecovery,
} from "./archive-recovery-checks.mjs";
import {
  prepareSecurityReports,
  verifySecurityReports,
} from "./security-report-checks.mjs";
import {
  root,
  work,
  environment,
  standalone,
  cli,
  wasm,
  exe,
  ready,
} from "./local.mjs";

// Isolated rehearsal only: never opens or copies the development installation's data.
if (process.argv.includes("--help")) {
  console.log(
    "Usage: npm run test:recovery. Uses new ignored work/native-recovery-* directories and loopback ports 3100/3101 (CANVAS_RECOVERY_DB_PORT / CANVAS_RECOVERY_ASSET_PORT). Requires cached native tools/WASM/companion; retains all artifacts. Does not test Docker backup.py/restore.py.",
  );
  process.exit(0);
}
const env = environment();
const companion = join(env.CARGO_TARGET_DIR, "debug", `canvas-companion${exe}`);
for (const path of [standalone, cli, wasm, companion])
  if (!existsSync(path)) {
    console.log(
      `SKIP: native recovery executable/artifact unavailable: ${path}`,
    );
    process.exit(0);
  }
const port = (value, fallback) => {
  const result = Number(value || fallback);
  assert.ok(
    Number.isInteger(result) && result >= 1024 && result <= 65535,
    "Invalid recovery port",
  );
  assert.ok(
    ![3000, 3001, 5173, 8080].includes(result),
    "Recovery must not use development ports",
  );
  return result;
};
const dbPort = port(process.env.CANVAS_RECOVERY_DB_PORT, 3100);
const assetPort = port(process.env.CANVAS_RECOVERY_ASSET_PORT, 3101);
assert.notEqual(dbPort, assetPort);
for (const p of [dbPort, assetPort])
  await new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(p, "127.0.0.1", () => s.close(resolve));
  });
const database = "canvas-recovery";
const endpoint = `http://127.0.0.1:${dbPort}`;
const assetsEndpoint = `http://127.0.0.1:${assetPort}`;
const base = `${endpoint}/v1/database/${database}`;
const directory = join(
  work,
  `native-recovery-${Date.now()}-${randomUUID().slice(0, 8)}`,
);
await mkdir(directory, { recursive: false });
const source = join(directory, "original"),
  backup = join(directory, "backup"),
  restored = join(directory, "restored");
await mkdir(source);
const children = [];
const boundedFetch = (url, options = {}) =>
  fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
function launch(command, args, folder, extra = {}) {
  const output = createWriteStream(
    join(directory, `${folder}-${children.length}.log`),
    { flags: "wx" },
  );
  const child = spawn(command, args, {
    cwd: root,
    env: { ...env, ...extra },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout.pipe(output);
  child.stderr.pipe(output, { end: false });
  child.on("error", (error) => {
    child.launchError = error;
  });
  child.once("close", () => output.end());
  children.push(child);
  return child;
}
async function command(binary, args, label) {
  const child = launch(binary, args, label);
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  assert.equal(code, 0, `${label} failed; inspect logs in ${directory}`);
}
async function stop() {
  for (const child of [...children].reverse()) {
    if (
      child.exitCode !== null ||
      child.signalCode !== null ||
      child.launchError
    )
      continue;
    const exited = new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () =>
          reject(
            new Error(
              `Owned child ${child.pid} did not stop; no backup copied`,
            ),
          ),
        10000,
      );
      child.once("exit", () => {
        clearTimeout(timeout);
        resolve();
      });
    });
    child.kill("SIGTERM");
    await exited;
  }
}
process.on("SIGINT", () => {
  stop().then(() => process.exit(130));
});
process.on("SIGTERM", () => {
  stop().then(() => process.exit(143));
});
async function start(folder, label) {
  const db = launch(
    standalone,
    [
      "start",
      "--listen-addr",
      `127.0.0.1:${dbPort}`,
      "--data-dir",
      join(folder, "data"),
      "--jwt-priv-key-path",
      join(folder, "keys", "private.pem"),
      "--jwt-pub-key-path",
      join(folder, "keys", "public.pem"),
      "--non-interactive",
    ],
    `${label}-db`,
  );
  await ready(`${endpoint}/v1/ping`, db);
  const asset = launch(companion, [], `${label}-companion`, {
    CANVAS_LISTEN: `127.0.0.1:${assetPort}`,
    CANVAS_DATABASE: database,
    CANVAS_SPACETIME_INTERNAL_URI: endpoint,
    CANVAS_SPACETIME_URI: endpoint,
    CANVAS_STATIC_DIR: join(root, "dist"),
    CANVAS_ASSET_DIR: join(folder, "assets"),
    CANVAS_SECURITY_REPORTS_DIR: join(folder, "security-reports"),
    CANVAS_ARCHIVE_DIR: join(folder, "archives"),
  });
  if (existsSync(join(folder, "cli", "archive-worker.json")))
    launchWorker(folder, `${label}-archive-worker`);
  // Health requires a published database; caller waits after publication on first start.
  return asset;
}
function launchWorker(folder, label) {
  return launch(companion, ["--archive-worker"], label, {
    CANVAS_DATABASE: database,
    CANVAS_SPACETIME_INTERNAL_URI: endpoint,
    CANVAS_ARCHIVE_DIR: join(folder, "archives"),
    CANVAS_ARCHIVE_TOKEN_FILE: join(folder, "cli", "archive-worker.json"),
    CANVAS_ASSET_DIR: join(folder, "assets"),
  });
}
async function request(url, user, body) {
  const response = await boundedFetch(url, {
    method: "POST",
    headers: {
      ...(user ? { Authorization: `Bearer ${user.token}` } : {}),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  assert.ok(
    response.ok,
    `${url}: ${response.status} ${response.ok ? "" : await response.text()}`,
  );
  return response;
}
async function call(user, name, args) {
  return request(`${base}/call/${name}`, user, args);
}
async function query(user, sql) {
  const r = await boundedFetch(`${base}/sql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${user.token}` },
    body: sql,
  });
  assert.ok(r.ok, `Query failed: ${r.status}`);
  return (await r.json())[0].rows;
}
async function user(name) {
  const r = await boundedFetch(`${endpoint}/v1/identity`, { method: "POST" });
  assert.ok(r.ok);
  const u = await r.json();
  await call(u, "set_profile", [name]);
  return u;
}
const op = () => [randomUUID(), Date.now()];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
try {
  await mkdir(join(source, "keys"));
  await mkdir(join(source, "data"));
  await mkdir(join(source, "assets"));
  await mkdir(join(source, "cli"));
  const pair = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  await writeFile(join(source, "keys", "private.pem"), pair.privateKey, {
    mode: 0o600,
    flag: "wx",
  });
  await writeFile(join(source, "keys", "public.pem"), pair.publicKey, {
    flag: "wx",
  });
  const asset = await start(source, "original");
  const r = await boundedFetch(`${endpoint}/v1/identity`, { method: "POST" });
  assert.ok(r.ok);
  const publisher = await r.json();
  await writeFile(
    join(source, "cli", "owner.json"),
    JSON.stringify(publisher),
    { mode: 0o600, flag: "wx" },
  );
  await command(
    cli,
    ["--root-dir", join(source, "cli"), "login", "--token", publisher.token],
    "login",
  );
  await command(
    cli,
    [
      "--root-dir",
      join(source, "cli"),
      "publish",
      "--server",
      endpoint,
      "--bin-path",
      wasm,
      "--delete-data=never",
      "--yes=remote,migrate,break-clients,skip-login",
      "--no-config",
      database,
    ],
    "publish",
  );
  await call(publisher, "configure_auth", ["localhost", "spacetimedb"]);
  await ready(`${assetsEndpoint}/api/health`, asset);
  const owner = await user("Recovery owner"),
    editor = await user("Recovery editor"),
    outsider = await user("Recovery outsider");
  const board = randomUUID(),
    checkpoint = randomUUID();
  await call(owner, "create_board", [board, "Recovery rehearsal"]);
  await call(owner, "grant_member", [
    board,
    [`0x${editor.identity}`],
    "editor",
  ]);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  const upload = await boundedFetch(`${assetsEndpoint}/api/assets/${board}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${owner.token}`,
      "Content-Type": "image/png",
    },
    body: png,
  });
  assert.ok(
    upload.ok,
    `Upload failed: ${upload.status} ${await upload.clone().text()}`,
  );
  const image = await upload.json();
  await call(owner, "apply_scene", [
    board,
    ...op(),
    [
      {
        id: "image",
        json: JSON.stringify({ id: "image", type: "image", fileId: image.id }),
        expected_revision: 0,
        deleted: false,
      },
      {
        id: "note",
        json: JSON.stringify({
          id: "note",
          type: "text",
          text: "Before backup",
        }),
        expected_revision: 0,
        deleted: false,
      },
    ],
  ]);
  const thread = randomUUID(),
    reply = randomUUID();
  await call(editor, "add_comment", [
    board,
    thread,
    "Retain this comment",
    1,
    2,
    "note",
  ]);
  await call(owner, "reply_to_comment", [thread, reply, "Retain this reply"]);
  await call(editor, "resolve_comment", [thread, true]);
  const expectedReplies = await query(
    owner,
    `SELECT * FROM board_comment_replies WHERE board_id='${board}'`,
  );
  await call(owner, "save_snapshot", [
    board,
    checkpoint,
    "Recovery checkpoint",
  ]);
  const expected = await query(
    owner,
    `SELECT json,revision FROM board_elements WHERE board_id='${board}'`,
  );
  const profiles = await query(owner, "SELECT * FROM my_profile");
  const boardIdentityResponse = await boundedFetch(
    `${endpoint}/v1/database/${database}/identity`,
  );
  assert.ok(boardIdentityResponse.ok);
  const databaseIdentity = await boardIdentityResponse.text();
  const archiveRecord = await prepareArchiveRecovery({
    publisher,
    owner,
    editor,
    outsider,
    call,
    query,
    launchWorker,
    endpoint,
    assetsEndpoint,
    source,
    registeredAssetPath: join(source, "assets", board, image.id),
  });
  const securityRecord = await prepareSecurityReports({
    assetsEndpoint,
    owner,
    outsider,
  });
  // All writes have completed. Windows SIGTERM terminates native children; replay is verified below.
  await stop();
  await cp(source, backup, {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
  await cp(backup, restored, {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
  assert.equal(
    hash(await readFile(join(restored, "keys", "private.pem"))),
    hash(await readFile(join(source, "keys", "private.pem"))),
  );
  assert.equal(
    await readFile(join(restored, "cli", "owner.json"), "utf8"),
    await readFile(join(source, "cli", "owner.json"), "utf8"),
  );
  const recoveredAsset = await start(restored, "restored");
  await ready(`${assetsEndpoint}/api/health`, recoveredAsset);
  await verifyArchiveRecovery({
    record: archiveRecord,
    owner,
    editor,
    outsider,
    call,
    query,
    assetsEndpoint,
  });
  await verifySecurityReports({
    record: securityRecord,
    assetsEndpoint,
    owner,
    outsider,
    publisher,
    call,
  });
  assert.deepEqual(
    await query(
      editor,
      `SELECT * FROM board_comment_replies WHERE board_id='${board}'`,
    ),
    expectedReplies,
  );
  assert.deepEqual(
    await query(
      owner,
      `SELECT resolved FROM board_comments WHERE id='${thread}'`,
    ),
    [[true]],
  );
  assert.equal(
    await (
      await boundedFetch(`${endpoint}/v1/database/${database}/identity`)
    ).text(),
    databaseIdentity,
  );
  assert.deepEqual(await query(owner, "SELECT * FROM my_profile"), profiles);
  assert.deepEqual(
    await query(
      owner,
      `SELECT json,revision FROM board_elements WHERE board_id='${board}'`,
    ),
    expected,
  );
  assert.equal(
    (await query(editor, `SELECT * FROM my_boards WHERE id='${board}'`)).length,
    1,
  );
  assert.equal(
    (await query(outsider, `SELECT * FROM my_boards WHERE id='${board}'`))
      .length,
    0,
  );
  assert.equal(
    (
      await query(
        editor,
        `SELECT * FROM board_comments WHERE board_id='${board}'`,
      )
    ).length,
    1,
  );
  assert.equal(
    (
      await query(
        owner,
        `SELECT * FROM board_snapshots WHERE id='${checkpoint}'`,
      )
    ).length,
    1,
  );
  const downloaded = await boundedFetch(`${assetsEndpoint}${image.url}`, {
    headers: { Authorization: `Bearer ${editor.token}` },
  });
  assert.ok(downloaded.ok);
  assert.equal(hash(Buffer.from(await downloaded.arrayBuffer())), hash(png));
  const denied = await boundedFetch(`${assetsEndpoint}${image.url}`, {
    headers: { Authorization: `Bearer ${outsider.token}` },
  });
  assert.equal(denied.status, 403);
  await call(editor, "apply_scene", [
    board,
    ...op(),
    [
      {
        id: "note",
        json: JSON.stringify({
          id: "note",
          type: "text",
          text: "Edited after recovery",
        }),
        expected_revision: 1,
        deleted: false,
      },
    ],
  ]);
  await call(owner, "restore_snapshot", [checkpoint, ...op()]);
  assert.ok(
    (
      await query(
        owner,
        `SELECT json FROM board_elements WHERE board_id='${board}' AND element_id='note'`,
      )
    )[0][0].includes("Before backup"),
  );
  await call(owner, "revoke_member", [board, [`0x${editor.identity}`]]);
  assert.equal(
    (await query(editor, `SELECT * FROM my_boards WHERE id='${board}'`)).length,
    0,
  );
  assert.equal(
    (
      await boundedFetch(`${assetsEndpoint}${image.url}`, {
        headers: { Authorization: `Bearer ${editor.token}` },
      })
    ).status,
    403,
  );
  await stop();
  const record = {
    recordedAt: new Date().toISOString(),
    result: "PASS",
    scope:
      "Isolated stopped native copy and replay; Windows child termination, no in-flight writes. Not Docker volume recovery.",
    wasmSha256: hash(await readFile(wasm)),
    companionSha256: hash(await readFile(companion)),
    standaloneSha256: hash(await readFile(standalone)),
    ports: [dbPort, assetPort],
    checks: [
      "same database identity and guest bearer identities",
      "publisher credentials and signing key copied",
      "elements and revision rows",
      "comments, threaded replies, resolution and checkpoint",
      "image SHA-256",
      "editor permission and outsider denial",
      "post-recovery edit and checkpoint restore",
      "revocation blocks board and image reads",
      "durable archive acknowledgement before pruning and snapshot-reader watermark",
      "archive corruption fails closed; cold checkpoint and private archives survive backup/restore",
      "workspace membership, first administrator and invite-only admission survive recovery",
      "abandoned upload collection preserves fresh, active and registered files; cleanup tombstones reject late commits",
      "resource-policy privacy, budget rollback and concurrent upload/member admission limits",
      "private security-report receipt/retry, administrator authorization/revocation and report/status recovery",
    ],
    artifacts: directory,
  };
  await writeFile(
    join(directory, "result.json"),
    JSON.stringify(record, null, 2),
    { flag: "wx" },
  );
  console.log(
    `PASS: native stopped-copy recovery; retained artifacts ${directory}`,
  );
} catch (error) {
  await writeFile(
    join(directory, "failure.txt"),
    `${new Date().toISOString()}\n${error.stack}\n`,
  );
  throw error;
} finally {
  await stop();
}
