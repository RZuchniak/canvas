import assert from "node:assert/strict";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { request } from "node:https";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import {
  cli,
  environment,
  exe,
  launch,
  ready,
  root,
  standalone,
  wasm,
  work,
} from "./local.mjs";

// Synthetic credentials and databases only. Run after the native build and
// point CANVAS_LAB_CADDY at Caddy if it is not in work/tools/caddy or PATH.
const env = environment();
const companion = join(env.CARGO_TARGET_DIR, "debug", `canvas-companion${exe}`);
const cachedCaddy = join(work, "tools", "caddy", `caddy${exe}`);
const caddy =
  process.env.CANVAS_LAB_CADDY ||
  (existsSync(cachedCaddy) ? cachedCaddy : `caddy${exe}`);
const remoteSharing = process.argv.includes("--remote-sharing");
const aiBoards = process.argv.includes("--ai-boards");
const explore = process.argv.includes("--explore");
const ownBackend = process.argv.includes("--explore-backend");
const localPreview = explore || ownBackend;
const controlPort = 3150;
const frontend = `${remoteSharing ? "https" : "http"}://127.0.0.1:3140`;
const database = "canvas-lab";
const directory = join(
  work,
  `instance-lab-${Date.now()}-${randomUUID().slice(0, 8)}`,
);
await mkdir(directory);
const ports = ownBackend
  ? [3144, 3145, 3146, 3148]
  : explore
    ? [3140, 3141, 3142, 3143, 3147, controlPort]
    : Array.from({ length: remoteSharing ? 10 : 9 }, (_, i) => 3140 + i).concat(
        aiBoards ? [controlPort] : [],
      );
for (const port of ports) {
  await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => server.close(resolve));
  });
}
const gateway = await readFile(join(root, "deploy", "Caddyfile"), "utf8");
const children = [];
function service(bin, args, label, options = {}) {
  const log = createWriteStream(join(directory, `${label}.log`), {
    flags: "wx",
  });
  const child = launch(bin, args, {
    env: { ...env, ...options },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const completed = new Promise((resolve) => {
    child.once("error", (error) => {
      log.end(String(error));
      resolve(-1);
    });
    child.once("close", (code) => {
      log.end();
      resolve(code);
    });
  });
  return { child, completed };
}
async function stop() {
  for (const child of children.reverse()) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null)
      continue;
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Test process ${child.pid} did not stop`)),
        8000,
      );
      child.once("close", () => {
        clearTimeout(timeout);
        resolve();
      });
      child.kill("SIGTERM");
    });
  }
}
process.once("SIGINT", () => {
  void stop().then(() => process.exit(130));
});
const fetchLocal = (url, options) =>
  fetch(url, { ...options, signal: AbortSignal.timeout(10_000) });
const slash = (path) => path.replaceAll("\\", "/");

async function backend(
  label,
  dbPort,
  apiPort,
  tlsPort,
  healthPort,
  inviteOnly,
) {
  const folder = join(directory, label),
    config = join(folder, "cli");
  await mkdir(config, { recursive: true });
  const keys = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const privateKey = join(folder, "private.pem"),
    publicKey = join(folder, "public.pem");
  await writeFile(privateKey, keys.privateKey, { mode: 0o600 });
  await writeFile(publicKey, keys.publicKey);
  const db = `http://127.0.0.1:${dbPort}`,
    api = `http://127.0.0.1:${apiPort}`,
    origin = `${localPreview ? "http" : "https"}://127.0.0.1:${tlsPort}`;
  const base = `${db}/v1/database/${database}`;
  const server = service(
    standalone,
    [
      "start",
      "--listen-addr",
      `127.0.0.1:${dbPort}`,
      "--data-dir",
      join(folder, "data"),
      "--jwt-priv-key-path",
      privateKey,
      "--jwt-pub-key-path",
      publicKey,
      "--non-interactive",
    ],
    `${label}-database`,
  );
  await ready(`${db}/v1/ping`, server.child);
  const issuer = await fetchLocal(`${db}/v1/identity`, { method: "POST" });
  assert.ok(issuer.ok);
  const publisher = await issuer.json();
  assert.equal(
    await service(
      cli,
      ["--root-dir", config, "login", "--token", publisher.token],
      `${label}-login`,
    ).completed,
    0,
  );
  assert.equal(
    await service(
      cli,
      [
        "--root-dir",
        config,
        "publish",
        "--server",
        db,
        "--bin-path",
        wasm,
        "--delete-data=never",
        "--yes=remote,migrate,skip-login",
        "--no-config",
        database,
      ],
      `${label}-publish`,
    ).completed,
    0,
  );
  async function call(name, args) {
    const response = await fetchLocal(`${base}/call/${name}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${publisher.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    });
    assert.ok(
      response.ok,
      `${label} ${name}: ${response.status} ${await response.text()}`,
    );
  }
  await call("configure_auth", ["localhost", "spacetimedb"]);
  await call("configure_admission", [inviteOnly]);
  const web = service(companion, [], `${label}-web`, {
    CANVAS_LISTEN: `127.0.0.1:${apiPort}`,
    CANVAS_DATABASE: database,
    CANVAS_SPACETIME_URI: origin,
    CANVAS_SPACETIME_INTERNAL_URI: db,
    CANVAS_STATIC_DIR: join(root, "dist"),
    CANVAS_ASSET_DIR: join(folder, "assets"),
    CANVAS_ARCHIVE_DIR: join(folder, "archives"),
    CANVAS_SECURITY_REPORTS_DIR: join(folder, "reports"),
    CANVAS_FRONTEND_ORIGIN: frontend,
  });
  await ready(`${api}/api/health`, web.child);
  const descriptor = await fetchLocal(`${api}/api/instance`).then(async (r) => {
    assert.ok(r.ok, `Instance discovery: ${r.status}`);
    return r.json();
  });
  const storage = join(folder, "caddy"),
    caddyfile = join(folder, "Caddyfile");
  const accountRoute =
    aiBoards || explore
      ? ` reverse_proxy /control/v1/* 127.0.0.1:${controlPort}\n`
      : "";
  const staticFrontend =
    label === "a"
      ? `\n${frontend} {\n${remoteSharing ? " tls internal\n" : ""}${accountRoute} root * "${slash(join(root, "dist"))}"\n file_server\n}\n`
      : "";
  const throughTunnel = remoteSharing && label === "a";
  const privateGateway = "127.0.0.1:3149";
  const ingress = throughTunnel
    ? (
        await readFile(join(root, "deploy", "remote-sharing.Caddyfile"), "utf8")
      ).split(":8090 {")[1]
    : "";
  const configText =
    `{\n admin off\n skip_install_trust\n auto_https disable_redirects\n storage file_system "${slash(storage)}"\n}\n` +
    gateway
      .replace(
        "{$CANVAS_SITE::80} {",
        `{$CANVAS_SITE::80} {${throughTunnel || localPreview ? "" : "\n tls internal"}`,
      )
      .replace(":8088 {", `http://127.0.0.1:${healthPort} {`) +
    staticFrontend +
    (throughTunnel
      ? `\n${origin} {\n tls internal${ingress.replace("127.0.0.1:80", privateGateway)}`
      : "");
  await writeFile(caddyfile, configText);
  const proxy = service(
    caddy,
    ["run", "--config", caddyfile, "--adapter", "caddyfile"],
    `${label}-gateway`,
    {
      CANVAS_SITE: throughTunnel ? `http://${privateGateway}` : origin,
      CANVAS_PUBLIC_URL: origin,
      CANVAS_FRONTEND_ORIGIN: frontend,
      CANVAS_REMOTE_INSTANCE_ID: descriptor.id,
      CANVAS_DB_UPSTREAM: `127.0.0.1:${dbPort}`,
      CANVAS_WEB_UPSTREAM: `127.0.0.1:${apiPort}`,
    },
  );
  await ready(`http://127.0.0.1:${healthPort}/healthz`, proxy.child);
  if (localPreview) return { ...descriptor, origin, db, call };
  const caPath = join(storage, "pki", "authorities", "local", "root.crt");
  const ca = await readFile(caPath);
  function probe(path, method, headers) {
    return new Promise((resolve, reject) => {
      const req = request(
        `${origin}${path}`,
        { ca, method, headers, timeout: 5000 },
        (response) => {
          response.resume();
          resolve(response);
        },
      );
      req.once("timeout", () =>
        req.destroy(new Error("Gateway probe timed out")),
      );
      req.once("error", reject);
      req.end();
    });
  }
  return { ...descriptor, origin, db, call, probe, caPath };
}

async function connect(page, server, name, usePrefilledAddress = false) {
  if (!usePrefilledAddress) {
    await page
      .getByRole("button", { name: "Connect to an instance", exact: true })
      .click();
    const tutorial = page.getByRole("dialog", {
      name: "Connect to an instance",
    });
    await expect(
      tutorial.getByText("Get the server address", { exact: true }),
    ).toBeVisible();
    await tutorial.getByText("Set up my own server", { exact: true }).click();
    await expect(
      tutorial.getByText("sh scripts/install.sh canvas.example.org", {
        exact: true,
      }),
    ).toBeVisible();
    await tutorial
      .getByRole("button", { name: "I have a server address" })
      .click();
  }
  const guide = page.getByRole("dialog", { name: "Connect to an instance" });
  const address = guide.getByLabel("Canvas instance URL", { exact: true });
  if (usePrefilledAddress) await expect(address).toHaveValue(server.origin);
  else await address.fill(server.origin);
  await guide.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(guide).toHaveCount(0, { timeout: 25_000 });
  const profile = page.getByRole("heading", {
    name: "Set up your profile",
    exact: true,
  });
  if (await profile.isVisible()) {
    await page.getByLabel("Your name", { exact: true }).fill(name);
    await page.getByRole("button", { name: "Continue to boards" }).click();
    await expect(profile).toHaveCount(0);
  }
}
async function createBoard(page, title) {
  await page
    .getByRole("button", { name: "Create board", exact: true })
    .last()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Board name", { exact: true }).fill(title);
  await dialog
    .getByRole("button", { name: "Create board", exact: true })
    .click();
  await expect(page.getByLabel("Board title", { exact: true })).toHaveValue(
    title,
  );
}
const tokenFor = (page, server) =>
  page.evaluate(
    ({ origin, id }) => localStorage.getItem(`canvas.token:${origin}:${id}`),
    { origin: server.origin, id: server.id },
  );

async function checkAiBoard(owner, server) {
  const token = await tokenFor(owner, server);
  const issuedAt = Date.now();
  const sql = async (query) => {
    const result = await fetchLocal(
      `${server.db}/v1/database/${database}/sql`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: query,
      },
    );
    assert.ok(result.ok);
    return (await result.json())[0].rows;
  };
  const create = (id, op, patches) =>
    fetchLocal(
      `${server.db}/v1/database/${database}/call/create_board_with_scene`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(["", id, "Atomic check", op, issuedAt, patches]),
      },
    );
  const note = (text) => ({
    id: "note",
    json: JSON.stringify({ id: "note", type: "text", text }),
    expected_revision: 0,
    deleted: false,
  });
  assert.equal(
    (
      await create("failed-starter", "invalid-starter", [
        note("one"),
        note("duplicate"),
      ])
    ).status,
    530,
  );
  assert.deepEqual(
    await sql("SELECT id FROM my_boards WHERE id = 'failed-starter'"),
    [],
  );
  assert.ok(
    (await create("atomic-starter", "starter-op", [note("Original")])).ok,
  );
  assert.ok(
    (await create("atomic-starter", "starter-op", [note("Original")])).ok,
  );
  assert.equal(
    (await create("atomic-starter", "other-starter-op", [note("Different")]))
      .status,
    530,
  );
  const [[stored]] = await sql(
    "SELECT json FROM board_elements WHERE board_id = 'atomic-starter'",
  );
  assert.equal(JSON.parse(stored).text, "Original");
  await owner
    .getByRole("button", { name: "Canvas account", exact: true })
    .click();
  const account = owner.getByRole("dialog", { name: "Canvas account" });
  await account
    .getByRole("button", { name: "Create an account", exact: true })
    .click();
  await account.getByLabel("Email").fill("pilot@example.invalid");
  await account.getByLabel("Password").fill("synthetic-pilot-password");
  await account
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await expect(account.getByText("10 AI credits")).toBeVisible();
  await account.getByRole("button", { name: "Save current instance" }).click();
  await expect(
    account.getByRole("listitem").filter({ hasText: server.origin }),
  ).toBeVisible();
  await account.getByRole("button", { name: "Sign out", exact: true }).click();
  await account
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  await owner
    .getByRole("button", { name: "Create board", exact: true })
    .last()
    .click();
  await owner
    .getByRole("dialog")
    .getByLabel("Board name")
    .fill("Return to this draft");
  await owner
    .getByRole("button", { name: "Create with AI", exact: true })
    .click();
  await account.getByLabel("Email").fill("pilot@example.invalid");
  await account.getByLabel("Password").fill("synthetic-pilot-password");
  await account.getByRole("button", { name: "Continue", exact: true }).click();
  const returnedDraft = owner.getByRole("dialog", { name: "Create with AI" });
  await expect(returnedDraft.getByLabel("Describe your board")).toBeVisible();
  await returnedDraft.getByRole("button", { name: "Board templates" }).click();
  await expect(owner.getByRole("dialog").getByLabel("Board name")).toHaveValue(
    "Return to this draft",
  );
  await owner
    .getByRole("dialog")
    .getByRole("button", { name: "Close dialog" })
    .click();
  const generate = async () => {
    await owner
      .getByRole("button", { name: "Create board", exact: true })
      .last()
      .click();
    const dialog = owner.getByRole("dialog");
    await dialog.getByRole("button", { name: "Create with AI" }).click();
    await dialog
      .getByLabel("Describe your board")
      .fill("A sprint retro for six people");
    await dialog.getByRole("button", { name: "Generate preview" }).click();
    await expect(
      dialog.getByRole("region", { name: "Board preview" }),
    ).toContainText("Choose a next step and an owner");
    return dialog;
  };
  let dialog = await generate();
  await dialog.getByRole("button", { name: "Regenerate", exact: true }).click();
  await expect(
    dialog.getByRole("region", { name: "Board preview" }),
  ).toContainText("Choose a next step and an owner");
  assert.deepEqual(
    await sql("SELECT id FROM my_boards WHERE title = 'Sprint retrospective'"),
    [],
  );
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.deepEqual(
    await sql("SELECT id FROM my_boards WHERE title = 'Sprint retrospective'"),
    [],
  );
  dialog = await generate();
  await dialog.getByLabel("Board name").fill("Team sprint retro");
  await dialog
    .getByRole("button", { name: "Create board", exact: true })
    .click();
  await expect(owner.getByLabel("Board title", { exact: true })).toHaveValue(
    "Team sprint retro",
  );
  const id = new URLSearchParams(new URL(owner.url()).hash.slice(1)).get(
    "board",
  );
  assert.match(id, /^[a-f0-9-]{36}$/);
  const sceneRows = () =>
    sql(
      `SELECT json FROM board_elements WHERE board_id = '${id}' AND deleted = false`,
    );
  const elements = (await sceneRows()).map(([json]) => JSON.parse(json));
  assert.equal(elements.filter(({ type }) => type === "rectangle").length, 6);
  for (const text of [
    "Team sprint retro",
    "Went well",
    "Actions",
    "Share one win from the sprint",
    "Choose a next step and an owner",
  ])
    assert.ok(
      elements.some(
        (element) => element.type === "text" && element.originalText === text,
      ),
    );
  await owner.getByRole("button", { name: "Add sticky note" }).click();
  await expect
    .poll(async () => (await sceneRows()).length)
    .toBe(elements.length + 2);
  await owner.reload();
  await expect(owner.getByLabel("Board title", { exact: true })).toHaveValue(
    "Team sprint retro",
  );
  assert.equal((await sceneRows()).length, elements.length + 2);
  await owner
    .getByRole("button", { name: "Back to boards", exact: true })
    .click();
  await owner
    .getByRole("button", { name: "Canvas account", exact: true })
    .click();
  await expect(account.getByText("7 AI credits")).toBeVisible();
  await account
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  console.log(
    "PASS: AI preview and cancellation are read-only, and acceptance persists editable starter elements. Invalid creation rolls back and retries do not overwrite a board.",
  );
}

let browser;
try {
  if (aiBoards || explore) {
    const control = service(
      process.execPath,
      ["scripts/control-plane.mjs", "serve"],
      "control",
      {
        CANVAS_CONTROL_DB: join(directory, "accounts.sqlite"),
        CANVAS_CONTROL_DEMO: "1",
        CANVAS_CONTROL_PORT: String(controlPort),
        CANVAS_CONTROL_FRONTEND_ORIGIN: frontend,
      },
    );
    await ready(
      `http://127.0.0.1:${controlPort}/control/v1/info`,
      control.child,
    );
  }
  if (ownBackend) {
    const own = await backend("b", 3144, 3145, 3146, 3148, false);
    console.log(
      `Your test backend is running at ${own.origin}. Connect from ${frontend}. Data is in ${directory}.`,
    );
    await new Promise(() => {});
  }
  const a = await backend("a", 3141, 3142, 3143, 3147, !explore);
  if (explore) {
    const link = new URL(frontend);
    link.hash = new URLSearchParams({ connect: a.origin, id: a.id }).toString();
    console.log(
      `Canvas pilot frontend: ${frontend}\nExample backend: ${a.origin}\nConnect: ${link}\nDemo data: ${directory}`,
    );
    await new Promise(() => {});
  }
  const b = await backend("b", 3144, 3145, 3146, 3148, false);
  assert.notEqual(a.id, b.id);
  const options = await a.probe("/v1/identity/websocket-token", "OPTIONS", {
    Origin: frontend,
    "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "authorization",
  });
  assert.equal(options.statusCode, 204);
  assert.equal(options.headers["access-control-allow-origin"], frontend);
  if (remoteSharing) {
    for (const path of [
      "/",
      "/api/config",
      "/auth/admin/",
      "/healthz",
      `/v1/database/${b.id}/subscribe`,
    ])
      assert.equal((await a.probe(path, "GET", {})).statusCode, 404);
    assert.equal(
      (await a.probe("/api/instance", "GET", {})).headers["cache-control"],
      "private, no-store",
    );
    const check = service(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "import { verifyPublic } from './scripts/remote-sharing.mjs'; await verifyPublic(JSON.parse(process.argv[1]));",
        JSON.stringify({ origin: a.origin, frontend, instanceId: a.id }),
      ],
      "wizard-readiness",
      { NODE_EXTRA_CA_CERTS: a.caPath },
    );
    assert.equal(await check.completed, 0);
    console.log(
      "PASS: wizard readiness probe and public gateway route limits.",
    );
  }
  const denied = await a.probe(`/v1/database/${a.id}/subscribe`, "GET", {
    Origin: "https://untrusted.example",
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(
    (
      await a.probe(`/v1/database/${a.id}/schema`, "DELETE", {
        Origin: frontend,
      })
    ).statusCode,
    404,
  );
  console.log(
    "PASS: TLS, approved preflight, foreign socket denial and private control routes.",
  );

  browser = await chromium.launch();
  // The disposable gateways use an isolated Caddy CA. The HTTP probes above
  // verify TLS against that CA without modifying the host trust store.
  const owner = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 1000 },
  });
  const guest = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 1000 },
  });
  const setupLink = new URL(frontend);
  setupLink.hash = new URLSearchParams({
    connect: a.origin,
    id: a.id,
  }).toString();
  const sharedHome = new URL(frontend);
  sharedHome.searchParams.set("mode", "shared");
  await owner.goto(remoteSharing ? setupLink.toString() : sharedHome.href);
  await connect(owner, a, "Owner A", remoteSharing);
  await owner
    .getByRole("button", { name: "Connection settings", exact: true })
    .click();
  await owner
    .getByText("Advanced connection settings", { exact: true })
    .click();
  const ownerIdentity = await owner
    .getByLabel("Your identity", { exact: true })
    .inputValue();
  await a.call("set_instance_account", [[`0x${ownerIdentity}`], "admin"]);
  await owner
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  if (aiBoards) await checkAiBoard(owner, a);
  await createBoard(owner, "Backend A board");
  const board = new URLSearchParams(new URL(owner.url()).hash.slice(1)).get(
    "board",
  );
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  const file = owner.waitForEvent("filechooser");
  await owner
    .getByRole("button", { name: "Upload image", exact: true })
    .click();
  const uploaded = owner.waitForResponse(
    (response) =>
      response.url() === `${a.origin}/api/assets/${board}` &&
      response.request().method() === "POST",
  );
  await (
    await file
  ).setFiles({ name: "sample.png", mimeType: "image/png", buffer: png });
  const upload = await uploaded;
  assert.ok(upload.ok(), `Image upload: ${upload.status()}`);
  const asset = await upload.json();
  await expect(owner.locator(".save-state.is-saved")).toBeVisible();
  await owner.getByRole("button", { name: "Share", exact: true }).click();
  await owner.getByLabel("Invitation role").selectOption("editor");
  await owner.getByRole("button", { name: "Create link", exact: true }).click();
  const linkField = owner.getByLabel("Invitation URL", { exact: true });
  await expect(linkField).toBeVisible();
  const link = new URL(await linkField.inputValue());
  assert.equal(link.origin, frontend);
  assert.equal(link.search, "");
  const invite = new URLSearchParams(link.hash.slice(1));
  assert.equal(invite.get("instance"), a.origin);
  assert.equal(invite.get("id"), a.id);

  const newGuest = await browser.newPage({ ignoreHTTPSErrors: true });
  try {
    await newGuest.goto(link.href);
    const welcomeInvite = newGuest.getByRole("dialog", {
      name: "Canvas invitation",
    });
    await welcomeInvite.getByLabel("Your name").fill("First-time guest");
    await welcomeInvite
      .getByRole("button", { name: "Join board", exact: true })
      .click();
    await expect(
      newGuest.getByLabel("Board title", { exact: true }),
    ).toHaveValue("Backend A board");
    assert.equal(new URL(newGuest.url()).hash, `#board=${board}`);
    await newGuest.reload();
    await expect(newGuest.getByLabel("Board title", { exact: true })).toHaveValue(
      "Backend A board",
    );
    await expect(newGuest.getByRole("dialog")).toHaveCount(0);
  } finally {
    await newGuest.close();
  }

  await guest.goto(sharedHome.href);
  await connect(guest, b, "Guest B");
  await createBoard(guest, "Backend B private board");
  const bToken = await tokenFor(guest, b);
  assert.ok(bToken);
  const sent = [];
  guest.on("request", (r) => {
    if (r.url().startsWith(a.origin)) sent.push(r);
  });
  await guest.goto(link.href);
  await expect(
    guest.getByRole("dialog", { name: "Canvas invitation" }),
  ).toBeVisible();
  assert.equal(sent.length, 0, "Invitation discovery waits for user approval");
  const downloaded = guest.waitForResponse(
    (r) =>
      r.url() === `${a.origin}${asset.url}` && r.request().method() === "GET",
  );
  await guest.getByRole("button", { name: "Join board", exact: true }).click();
  await expect(guest.getByLabel("Board title", { exact: true })).toHaveValue(
    "Backend A board",
  );
  const download = await downloaded;
  assert.ok(download.ok(), `Image download: ${download.status()}`);
  const aToken = await tokenFor(guest, a);
  assert.ok(aToken && aToken !== bToken);
  const imageBytes = await guest.evaluate(
    async ({ url, token }) => {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return {
        status: response.status,
        bytes: Array.from(new Uint8Array(await response.arrayBuffer())),
      };
    },
    { url: `${a.origin}${asset.url}`, token: aToken },
  );
  assert.equal(imageBytes.status, 200);
  assert.deepEqual(Buffer.from(imageBytes.bytes), png);
  for (const sentRequest of sent)
    assert.ok(
      (await sentRequest.allHeaders()).authorization !== `Bearer ${bToken}`,
      "Other instance credential crossed the boundary",
    );

  const reconnect = guest.waitForResponse(
    (r) =>
      r.url() === `${a.origin}/v1/identity/websocket-token` &&
      r.request().method() === "POST",
  );
  await guest.reload();
  assert.ok((await reconnect).ok());
  await expect(guest.getByLabel("Board title", { exact: true })).toHaveValue(
    "Backend A board",
  );
  await guest
    .getByRole("button", { name: "Add sticky note", exact: true })
    .click();
  await expect
    .poll(async () => {
      const response = await fetchLocal(`${a.db}/v1/database/${database}/sql`, {
        method: "POST",
        headers: { Authorization: `Bearer ${await tokenFor(owner, a)}` },
        body: `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
      });
      assert.ok(response.ok);
      return (await response.json())[0].rows.length;
    })
    .toBeGreaterThan(1);
  await owner.getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(guest.getByLabel("Board title", { exact: true })).toHaveCount(0);
  const forbiddenImage = await guest.evaluate(
    async ({ url, token }) =>
      (await fetch(url, { headers: { Authorization: `Bearer ${token}` } }))
        .status,
    { url: `${a.origin}${asset.url}`, token: aToken },
  );
  assert.equal(forbiddenImage, 403);

  await owner
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  await owner
    .getByRole("button", { name: "Back to boards", exact: true })
    .click();
  await owner
    .getByRole("button", { name: "Manage workspaces and members" })
    .click();
  const ownerWorkspace = owner.getByRole("dialog", {
    name: "Workspaces and members",
  });
  await ownerWorkspace
    .getByLabel("New workspace name", { exact: true })
    .fill("Backend A team");
  await ownerWorkspace
    .getByRole("button", { name: "Create workspace", exact: true })
    .click();
  await expect(
    ownerWorkspace.getByRole("heading", { name: "Members of Backend A team" }),
  ).toBeVisible();
  await ownerWorkspace
    .getByLabel("Invitee name", { exact: true })
    .fill("Lab teammate");
  await ownerWorkspace
    .getByRole("button", { name: "Create workspace invitation", exact: true })
    .click();
  const workspaceLink = ownerWorkspace.getByLabel("Workspace invitation link", {
    exact: true,
  });
  await expect(workspaceLink).toBeVisible();
  await guest
    .getByRole("button", { name: "Manage workspaces and members" })
    .click();
  const guestWorkspace = guest.getByRole("dialog", {
    name: "Workspaces and members",
  });
  await guestWorkspace
    .getByLabel("Workspace invitation", { exact: true })
    .fill(await workspaceLink.inputValue());
  await guestWorkspace
    .getByRole("button", { name: "Join workspace", exact: true })
    .click();
  const confirmation = guest.getByRole("dialog", { name: "Canvas invitation" });
  await expect(confirmation).toContainText(a.origin);
  await confirmation
    .getByRole("button", { name: "Join workspace", exact: true })
    .click();
  await expect(confirmation).toHaveCount(0);
  await guest
    .getByRole("button", { name: "Manage workspaces and members" })
    .click();
  await guestWorkspace
    .getByLabel("Workspace", { exact: true })
    .selectOption({ label: "Backend A team" });
  await expect(
    guestWorkspace.getByRole("heading", { name: "Members of Backend A team" }),
  ).toBeVisible();
  await guestWorkspace
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  assert.equal(
    await guest
      .getByRole("button", { name: "Open Backend A board", exact: true })
      .count(),
    0,
  );

  const replacement = new URL(link);
  invite.set("id", b.id);
  replacement.hash = invite.toString();
  sent.length = 0;
  await guest.goto(replacement.href);
  await guest.getByRole("button", { name: "Join board", exact: true }).click();
  await expect(
    guest.getByRole("dialog", { name: "Canvas invitation" }).getByRole("alert"),
  ).toContainText("different Canvas instance");
  assert.ok(
    sent.length > 0 &&
      sent.every((r) => new URL(r.url()).pathname === "/api/instance"),
  );
  await guest.getByRole("button", { name: "Cancel", exact: true }).click();
  await guest
    .getByRole("button", { name: "Connection settings", exact: true })
    .click();
  await connect(guest, b, "Guest B");
  await expect(
    guest.getByRole("button", {
      name: "Open Backend B private board",
      exact: true,
    }),
  ).toBeVisible();
  assert.ok(
    (await tokenFor(guest, b)) === bToken,
    "Switching back should retain the original backend B identity",
  );
  console.log(
    "PASS: shared board and workspace invites, private image, live edit, saved identity reconnect, revocation, instance identity mismatch and switching back to a saved identity.",
  );
  await writeFile(
    join(directory, "result.json"),
    JSON.stringify(
      {
        result: "PASS",
        frontend,
        backends: [a.origin, b.origin],
        remoteSharingGateway: remoteSharing,
        aiBoardDrafts: aiBoards,
        checked: new Date().toISOString(),
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`Instance lab evidence: ${directory}`);
} finally {
  await browser?.close();
  await stop();
}
