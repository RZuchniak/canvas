import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { work, cli, standalone, wasm, run, launch, ready } from "./local.mjs";

const folder = await mkdtemp(join(work, "canvas-load-"));
const config = join(folder, "cli");
await mkdir(config);
const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const priv = join(folder, "private.pem"),
  pub = join(folder, "public.pem");
await writeFile(
  priv,
  keys.privateKey.export({ type: "pkcs8", format: "pem" }),
  { mode: 0o600 },
);
await writeFile(pub, keys.publicKey.export({ type: "spki", format: "pem" }));

async function available(port) {
  const probe = createServer();
  await new Promise((resolve, reject) =>
    probe.once("error", reject).listen(port, "127.0.0.1", resolve),
  );
  const selected = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return selected;
}

const address = "127.0.0.1:" + (await available(0));
const url = "http://" + address,
  db = "canvas-load-check";
const server = launch(
  standalone,
  [
    "start",
    "--listen-addr",
    address,
    "--data-dir",
    join(folder, "data"),
    "--jwt-priv-key-path",
    priv,
    "--jwt-pub-key-path",
    pub,
    "--non-interactive",
  ],
  { stdio: "ignore" },
);

try {
  await ready(url + "/v1/ping", server);
  const response = await fetch(url + "/v1/identity", { method: "POST" });
  if (!response.ok) throw Error("Failed to create local publisher");
  const { token } = await response.json();
  await run(cli, ["--root-dir", config, "login", "--token", token], {
    stdio: "ignore",
  });
  await run(cli, [
    "--root-dir",
    config,
    "publish",
    "--server",
    url,
    "--bin-path",
    process.env.CANVAS_LOAD_WASM ? resolve(process.env.CANVAS_LOAD_WASM) : wasm,
    "--delete-data=never",
    "--yes=remote,migrate,skip-login",
    "--no-config",
    db,
  ]);
  for (const [name, args] of [
    ["configure_auth", ["localhost", "spacetimedb"]],
    ["configure_admission", [false]],
  ]) {
    const result = await fetch(url + "/v1/database/" + db + "/call/" + name, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    });
    if (!result.ok) throw Error(await result.text());
  }
  await probe(url, db, token, folder);
} finally {
  server.kill();
}
async function probe(url, db, operator, folder) {
  const output = join(folder, "bindings.mjs");
  await build({
    entryPoints: ["src/module_bindings/index.ts"],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
  });
  const { DbConnection } = await import(pathToFileURL(output));
  const boardViews = process.argv.includes("--board-views")
    ? [
        "board_elements",
        "board_element_fields",
        "board_comments",
        "board_comment_replies",
        "board_activity",
        "board_grants",
        "board_invitations",
        "board_presence",
        "board_workshops",
        "board_action_items",
        "board_snapshots",
        "my_drafts",
        "board_assets",
        "board_leases",
        "board_edit_leases",
        "board_field_leases",
        "my_scene_generations",
        "board_votes",
        "board_vote_results",
      ]
    : ["board_elements"];
  console.log(`Subscribing to ${boardViews.length} board views per client.`);
  const board = randomUUID(),
    clients = [],
    tokens = [],
    callbacks = new Map();
  const call = async (token, name, args) => {
    const r = await fetch(url + "/v1/database/" + db + "/call/" + name, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    });
    if (!r.ok) throw Error(await r.text());
  };
  await call(operator, "set_profile", ["Owner"]);
  await call(operator, "create_board", [board, "Probe"]);
  await call(operator, "import_scene", [
    board,
    randomUUID(),
    Date.now(),
    JSON.stringify(
      Array.from({ length: 10 }, (_, i) => ({
        id: "note" + i,
        type: "text",
        text: "Seed",
      })),
    ),
  ]);
  for (let i = 0; i < 25; i++) {
    const user = await (
      await fetch(url + "/v1/identity", { method: "POST" })
    ).json();
    tokens.push(user.token);
    await call(operator, "grant_member", [
      board,
      ["0x" + user.identity],
      "editor",
    ]);
  }
  async function connect(i) {
    await new Promise((resolve, reject) =>
      DbConnection.builder()
        .withUri(url)
        .withDatabaseName(db)
        .withConfirmedReads(true)
        .withToken(tokens[i])
        .onConnectError((_, e) => reject(e))
        .onConnect((c) => {
          clients.push(c);
          c.db.boardElements.onUpdate((_, old, row) =>
            callbacks.get(JSON.parse(row.json).text)?.(i),
          );
          c.db.boardElements.onInsert((_, row) =>
            callbacks.get(JSON.parse(row.json).text)?.(i),
          );
          c.subscriptionBuilder()
            .onApplied(resolve)
            .onError(() => reject(Error("subscription")))
            .subscribe(
              boardViews.map(
                (view) => `SELECT * FROM ${view} WHERE board_id = '${board}'`,
              ),
            );
        })
        .build(),
    );
  }
  async function sample(label, writers) {
    const durations = [];
    for (let round = 0; round < (writers === 1 ? 20 : 6); round++) {
      await Promise.all(
        clients.slice(0, writers).map(async (c, i) => {
          const id = randomUUID(),
            element = "note" + i,
            rev = [...c.db.boardElements.iter()].find(
              (r) => r.elementId === element,
            ).revision,
            received = new Set(),
            start = performance.now();
          const delivered = new Promise((resolve, reject) => {
            const timer = setTimeout(
              () => reject(Error("Timed out waiting for subscriber")),
              10000,
            );
            callbacks.set(id, (peer) => {
              received.add(peer);
              if (received.size === clients.length) {
                clearTimeout(timer);
                resolve(performance.now() - start);
              }
            });
          });
          const command = c.reducers.applySceneFields({
            boardId: board,
            sessionId: "session-" + i,
            opId: id,
            issuedAt: BigInt(Date.now()),
            patches: [
              {
                id: element,
                json: JSON.stringify({ id: element, type: "text", text: id }),
                deleted: false,
                expectedRevision: rev,
                geometry: 0n,
                style: 0n,
                text: rev,
                structure: 0n,
                groups: 4,
              },
            ],
          });
          const [, ms] = await Promise.all([command, delivered]);
          callbacks.delete(id);
          durations.push(ms);
        }),
      );
    }
    durations.sort((a, b) => a - b);
    console.log(
      label,
      "count",
      durations.length,
      "median",
      durations[Math.ceil(durations.length * 0.5) - 1].toFixed(1),
      "p95",
      durations[Math.ceil(durations.length * 0.95) - 1].toFixed(1),
    );
  }
  try {
    await connect(0);
    await sample("1 connected, 1 writer", 1);
    for (let i = 1; i < 25; i++) await connect(i);
    await sample("25 connected, 1 writer", 1);
    await sample("25 connected, 10 writers", 10);
    for (let k = 0; k < 6; k++) {
      const id = randomUUID();
      await call(operator, "create_board", [id, "Private background"]);
      await call(operator, "import_scene", [
        id,
        randomUUID(),
        Date.now(),
        JSON.stringify(
          Array.from({ length: 500 }, (_, i) => ({
            id: "n" + i,
            type: "text",
            text: "x".repeat(900),
          })),
        ),
      ]);
    }
    await sample("25 connected, 10 writers, 3000 unrelated", 10);
    await call(operator, "configure_resources", [
      JSON.stringify({ database_content_bytes: 0 }),
    ]);
    await sample("same, global quota disabled", 10);
    await call(operator, "configure_resources", ["{}"]);
    await sample("same, global quota restored", 10);
  } finally {
    for (const c of clients) c.disconnect();
  }
}
