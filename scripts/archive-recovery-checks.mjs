import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { access, mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exerciseResourcePolicy } from "./resource-checks.mjs";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const op = () => [randomUUID(), Date.now()];
async function until(check, message) {
  const limit = Date.now() + 25000;
  do {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  } while (Date.now() < limit);
  throw new Error(message);
}
export async function prepareArchiveRecovery({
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
  registeredAssetPath,
}) {
  const base = `${endpoint}/v1/database/canvas-recovery`;
  const denied = async (actor, reducer, args) => {
    const r = await fetch(`${base}/call/${reducer}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${actor.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    });
    assert.ok(!r.ok, `${reducer} denied`);
  };
  const board = randomUUID(),
    snapshot = randomUUID();
  await call(publisher, "configure_retention", [1, 2, 500]);
  await call(owner, "create_board", [board, "Cold archive recovery"]);
  await call(owner, "grant_member", [
    board,
    ["0x" + editor.identity],
    "editor",
  ]);
  const patch = (revision, text) => ({
    id: "cold-note",
    json: JSON.stringify({ id: "cold-note", type: "text", text }),
    expected_revision: revision,
    deleted: false,
  });
  await call(owner, "apply_scene", [
    board,
    ...op(),
    [patch(0, "Archived original")],
  ]);
  await call(owner, "save_snapshot", [board, snapshot, "Oldest checkpoint"]);
  await call(owner, "apply_scene", [
    board,
    ...op(),
    [patch(1, "Keep the current scene")],
  ]);
  await call(owner, "save_snapshot", [
    board,
    randomUUID(),
    "Second checkpoint",
  ]);
  await call(owner, "save_snapshot", [board, randomUUID(), "Third checkpoint"]);
  const [[archiveId, digest, size]] = await query(
    publisher,
    `SELECT id,sha256,size FROM archive_record WHERE source_id='${snapshot}'`,
  );
  assert.ok(
    (
      await query(
        publisher,
        `SELECT elements_json FROM snapshot WHERE id='${snapshot}'`,
      )
    )[0][0].length,
  );
  assert.equal(
    (await query(publisher, `SELECT * FROM history WHERE board_id='${board}'`))
      .length,
    2,
    "unarchived history is not deleted",
  );
  assert.equal(
    (await query(owner, `SELECT * FROM my_history WHERE board_id='${board}'`))
      .length,
    1,
    "frozen history is excluded from undo",
  );
  await denied(owner, "acknowledge_archive", [archiveId, digest, size]);
  await exerciseResourcePolicy({
    publisher,
    owner,
    editor,
    outsider,
    call,
    query,
    endpoint,
    board,
  });
  const workerResponse = await fetch(`${endpoint}/v1/identity`, {
    method: "POST",
  });
  assert.ok(workerResponse.ok);
  const worker = await workerResponse.json();
  await call(publisher, "configure_archive_worker", [["0x" + worker.identity]]);
  await denied(worker, "acknowledge_archive", [
    archiveId,
    "0".repeat(64),
    size,
  ]);
  const pin = randomUUID();
  await call(owner, "begin_snapshot_generation", [snapshot, pin]);
  const assetDirectory = join(source, "assets", board);
  await mkdir(assetDirectory, { recursive: true });
  const abandoned = randomUUID(),
    partial = randomUUID(),
    fresh = randomUUID(),
    pending = randomUUID();
  const old = new Date(Date.now() - 2 * 86400000);
  await utimes(registeredAssetPath, old, old);
  for (const filename of [
    abandoned,
    `${partial}.part`,
    fresh,
    `${pending}.part`,
  ])
    await writeFile(join(assetDirectory, filename), "test staged bytes");
  for (const filename of [abandoned, `${partial}.part`, `${pending}.part`])
    await utimes(join(assetDirectory, filename), old, old);
  await call(owner, "begin_asset_upload", [
    board,
    pending,
    "image/png",
    17,
    "a".repeat(64),
  ]);
  await writeFile(
    join(source, "cli", "archive-worker.json"),
    JSON.stringify(worker),
    { mode: 0o600, flag: "wx" },
  );
  launchWorker(source, "original-archive-worker");
  await until(async () => {
    try {
      await access(join(assetDirectory, abandoned));
      return false;
    } catch {
      return true;
    }
  }, "Abandoned final upload was not collected");
  await assert.rejects(access(join(assetDirectory, `${partial}.part`)));
  await access(join(assetDirectory, fresh));
  await access(join(assetDirectory, `${pending}.part`));
  await access(registeredAssetPath);
  await denied(owner, "begin_asset_upload", [
    board,
    abandoned,
    "image/png",
    17,
    "a".repeat(64),
  ]);
  await denied(owner, "register_asset", [
    board,
    abandoned,
    "image/png",
    17,
    "a".repeat(64),
  ]);
  await denied(owner, "claim_upload_cleanup", [board, fresh]);
  await until(
    async () =>
      (
        await query(
          publisher,
          `SELECT state FROM archive_record WHERE id='${archiveId}'`,
        )
      )[0]?.[0] === "durable",
    "Archive worker did not sync and acknowledge checkpoint",
  );
  const [[tick]] = await query(owner, "SELECT now FROM server_clock");
  await until(
    async () =>
      (await query(owner, "SELECT now FROM server_clock"))[0][0] >= tick + 2000,
    "Scheduler did not advance during the reader pin test",
  );
  assert.ok(
    (
      await query(
        publisher,
        `SELECT elements_json FROM snapshot WHERE id='${snapshot}'`,
      )
    )[0][0].length,
    "in-flight snapshot reader pins source data through multiple collection ticks after durable acknowledgement",
  );
  await call(owner, "cancel_scene_generation", [board, pin]);
  await until(
    async () =>
      (
        await query(
          publisher,
          `SELECT elements_json FROM snapshot WHERE id='${snapshot}'`,
        )
      )[0]?.[0] === "",
    "Checkpoint was not pruned after releasing its reader watermark",
  );
  await until(
    async () =>
      (
        await query(
          publisher,
          `SELECT * FROM history WHERE board_id='${board}'`,
        )
      ).length === 1,
    "Durable immutable history was not pruned",
  );
  const url = `${assetsEndpoint}/api/archives/${board}/${archiveId}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${editor.token}` },
  });
  assert.ok(response.ok, `Archive download ${response.status}`);
  const payload = Buffer.from(await response.arrayBuffer());
  assert.equal(hash(payload), digest);
  assert.equal(
    (
      await fetch(url, {
        headers: { Authorization: `Bearer ${outsider.token}` },
      })
    ).status,
    403,
  );
  const path = join(source, "archives", `${archiveId}.json`);
  await writeFile(path, Buffer.alloc(payload.length, 120));
  assert.equal(
    (await fetch(url, { headers: { Authorization: `Bearer ${owner.token}` } }))
      .status,
    503,
    "corrupt archives fail closed",
  );
  await writeFile(path, payload);
  const workspace = randomUUID(),
    token = randomUUID() + randomUUID();
  await call(owner, "create_workspace", [workspace, "Recovered workspace"]);
  await call(owner, "create_workspace_invite", [
    workspace,
    randomUUID(),
    token,
    "Recovery editor",
    [["0x" + editor.identity]],
    "member",
    Date.now() + 3600000,
  ]);
  await call(editor, "redeem_workspace_invite", [token]);
  await call(publisher, "set_instance_account", [
    ["0x" + owner.identity],
    "admin",
  ]);
  await call(publisher, "configure_admission", [true]);
  await denied(outsider, "create_board", [randomUUID(), "Unadmitted"]);
  await call(publisher, "configure_retention", [100, 20, 500]);
  return {
    board,
    snapshot,
    archiveId,
    digest,
    workspace,
    payloadHash: hash(payload),
  };
}
export async function verifyArchiveRecovery({
  record,
  owner,
  editor,
  outsider,
  call,
  query,
  assetsEndpoint,
}) {
  assert.equal(
    (
      await query(
        editor,
        `SELECT * FROM my_workspaces WHERE id='${record.workspace}'`,
      )
    ).length,
    1,
  );
  assert.equal(
    (
      await query(
        editor,
        `SELECT * FROM workspace_members WHERE workspace_id='${record.workspace}'`,
      )
    ).length,
    2,
  );
  assert.deepEqual(
    await query(owner, "SELECT admin,invite_only FROM my_admission"),
    [[true, true]],
  );
  assert.deepEqual(await query(outsider, "SELECT admitted FROM my_admission"), [
    [false],
  ]);
  assert.equal(
    (
      await query(
        owner,
        `SELECT archive_id FROM board_snapshots WHERE id='${record.snapshot}'`,
      )
    )[0][0],
    record.archiveId,
  );
  const response = await fetch(
    `${assetsEndpoint}/api/archives/${record.board}/${record.archiveId}`,
    { headers: { Authorization: `Bearer ${editor.token}` } },
  );
  assert.ok(response.ok);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(hash(bytes), record.payloadHash);
  const archive = JSON.parse(bytes),
    elements = (archive.elements || JSON.parse(archive.elementsJson))
      .filter((e) => !e.deleted)
      .map((e) => ({ id: e.element_id, json: e.json }));
  const [[revision]] = await query(
      owner,
      `SELECT revision FROM my_boards WHERE id='${record.board}'`,
    ),
    generation = randomUUID();
  await call(owner, "begin_scene_generation", [
    record.board,
    generation,
    revision,
    elements.length,
    "Restore cold checkpoint after recovery",
  ]);
  await call(owner, "stage_scene_elements", [
    record.board,
    generation,
    elements,
  ]);
  await call(owner, "activate_scene_generation", [
    record.board,
    generation,
    ...op(),
  ]);
  assert.ok(
    (
      await query(
        editor,
        `SELECT json FROM board_elements WHERE board_id='${record.board}'`,
      )
    )[0][0].includes("Archived original"),
  );
  await call(owner, "revoke_member", [record.board, ["0x" + editor.identity]]);
  assert.equal(
    (
      await fetch(
        `${assetsEndpoint}/api/archives/${record.board}/${record.archiveId}`,
        { headers: { Authorization: `Bearer ${editor.token}` } },
      )
    ).status,
    403,
  );
}
