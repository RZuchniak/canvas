import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const server = process.env.CANVAS_TEST_SERVER || "http://127.0.0.1:3000",
  database = process.env.CANVAS_TEST_DATABASE || "canvas",
  base = `${server}/v1/database/${database}`;
async function call(u, name, args, ok = true) {
  const r = await fetch(`${base}/call/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${u.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  assert.equal(r.ok, ok, `${name}: ${r.status} ${await r.text()}`);
}
async function rows(u, sql) {
  const r = await fetch(`${base}/sql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${u.token}` },
    body: sql,
  });
  assert.ok(r.ok, await r.clone().text());
  return (await r.json())[0].rows;
}
async function user(name) {
  const r = await fetch(`${server}/v1/identity`, { method: "POST" });
  assert.ok(r.ok);
  const u = await r.json();
  await call(u, "set_profile", [name]);
  return u;
}
const [owner, editor, outsider] = await Promise.all(
    ["Staging owner", "Staging editor", "Staging outsider"].map(user),
  ),
  board = randomUUID();
const op = () => [randomUUID(), Date.now()];
const current = async () =>
  (
    await rows(
      owner,
      `SELECT revision,generation_id FROM my_boards WHERE id='${board}'`,
    )
  )[0];
const elements = async (u) =>
  rows(
    u,
    `SELECT element_id,json,revision FROM board_elements WHERE board_id='${board}'`,
  );
const scene = Array.from({ length: 750 }, (_, i) => ({
  id: `new-${i}`,
  type: "rectangle",
  x: i,
  width: 10,
  height: 10,
}));
scene[0].boundElements = [{ id: "new-749", type: "arrow" }];
scene[749].type = "arrow";
scene[749].startBinding = { elementId: "new-0" };
const batch = (values) =>
  values.map((e) => ({ id: e.id, json: JSON.stringify(e) }));
await call(owner, "create_board", [board, "Generation regression"]);
await call(owner, "grant_member", [board, ["0x" + editor.identity], "editor"]);
await call(owner, "apply_scene", [
  board,
  ...op(),
  [
    {
      id: "original",
      json: '{"id":"original","type":"text","text":"Keep until activation"}',
      expected_revision: 0,
      deleted: false,
    },
  ],
]);
const checkpoint = randomUUID();
await call(owner, "save_snapshot", [board, checkpoint, "Original generation"]);
const generation = randomUUID(),
  [revision] = await current();
await call(owner, "begin_scene_generation", [
  board,
  generation,
  revision,
  scene.length,
  "750-object replacement",
]);
await call(owner, "begin_scene_generation", [
  board,
  generation,
  revision,
  scene.length,
  "750-object replacement",
]);
await call(owner, "stage_scene_elements", [
  board,
  generation,
  batch(scene.slice(0, 250)),
]);
await call(owner, "stage_scene_elements", [
  board,
  generation,
  batch(scene.slice(0, 250)),
]);
assert.equal((await elements(editor)).length, 1, "partial batches are hidden");
await call(
  owner,
  "activate_scene_generation",
  [board, generation, ...op()],
  false,
);
await call(
  editor,
  "stage_scene_elements",
  [board, generation, batch(scene.slice(250, 251))],
  false,
);
await call(
  outsider,
  "stage_scene_elements",
  [board, generation, batch(scene.slice(250, 251))],
  false,
);
await call(
  owner,
  "stage_scene_elements",
  [board, generation, batch([{ ...scene[0], x: 999 }])],
  false,
);
await call(
  owner,
  "stage_scene_elements",
  [board, generation, batch(scene.slice(250, 501))],
  false,
);
await call(owner, "stage_scene_elements", [
  board,
  generation,
  batch(scene.slice(250, 500)),
]);
await call(owner, "stage_scene_elements", [
  board,
  generation,
  batch(scene.slice(500)),
]);
const session = randomUUID();
await call(editor, "acquire_field_leases", [
  board,
  session,
  [{ element_id: "original", groups: 4 }],
]);
await call(
  owner,
  "activate_scene_generation",
  [board, generation, ...op()],
  false,
);
assert.equal((await elements(editor)).length, 1);
await call(editor, "release_field_leases", [
  board,
  session,
  [{ element_id: "original", groups: 4 }],
]);
const activation = op();
await call(owner, "activate_scene_generation", [
  board,
  generation,
  ...activation,
]);
await call(owner, "activate_scene_generation", [
  board,
  generation,
  ...activation,
]);
assert.equal((await current())[1], generation);
assert.equal((await elements(editor)).length, 750);
assert.equal(
  (await rows(owner, `SELECT * FROM board_snapshots WHERE board_id='${board}'`))
    .length,
  2,
  "pre-activation checkpoint retained exactly once",
);
assert.equal(
  (await rows(owner, `SELECT * FROM my_history WHERE board_id='${board}'`))
    .length,
  0,
);
await call(
  owner,
  "apply_scene",
  [
    board,
    ...op(),
    [
      {
        id: "stale-new",
        json: '{"id":"stale-new","type":"rectangle"}',
        expected_revision: 0,
        deleted: false,
      },
    ],
  ],
  false,
);
const newPatch = {
  id: "fresh",
  json: '{"id":"fresh","type":"rectangle"}',
  expected_revision: 0,
  geometry: 0,
  style: 0,
  text: 0,
  structure: 0,
  groups: 15,
  deleted: false,
};
await call(
  owner,
  "apply_scene_generation",
  [board, "older-generation", session, ...op(), [newPatch]],
  false,
);
await call(owner, "apply_scene_generation", [
  board,
  generation,
  session,
  ...op(),
  [newPatch],
]);
assert.equal((await elements(editor)).length, 751);
await call(owner, "undo", [board, ...op()]);
assert.equal(
  (await elements(editor)).filter((e) => !JSON.parse(e[1]).isDeleted).length,
  750,
);
await call(owner, "redo", [board, ...op()]);
// Concurrent scene/metadata writes invalidate a prepared replacement atomically.
const stale = randomUUID(),
  [staleBase] = await current();
await call(owner, "begin_scene_generation", [
  board,
  stale,
  staleBase,
  0,
  "Stale activation",
]);
await call(editor, "add_comment", [
  board,
  randomUUID(),
  "Change while staging",
  0,
  0,
  "",
]);
await call(owner, "activate_scene_generation", [board, stale, ...op()], false);
await call(owner, "cancel_scene_generation", [board, stale]);
// Cross-batch dangling references fail at activation without exposing anything.
const invalid = randomUUID(),
  [invalidBase] = await current();
await call(owner, "begin_scene_generation", [
  board,
  invalid,
  invalidBase,
  1,
  "Invalid graph",
]);
await call(owner, "stage_scene_elements", [
  board,
  invalid,
  batch([
    {
      id: "dangling",
      type: "arrow",
      startBinding: { elementId: "not-present" },
    },
  ]),
]);
await call(
  owner,
  "activate_scene_generation",
  [board, invalid, ...op()],
  false,
);
await call(owner, "cancel_scene_generation", [board, invalid]);
const restored = randomUUID();
await call(owner, "begin_snapshot_generation", [checkpoint, restored]);
await call(owner, "stage_snapshot_batch", [checkpoint, restored, 0, 250]);
assert.equal((await elements(editor)).length, 751);
await call(owner, "activate_scene_generation", [board, restored, ...op()]);
assert.equal((await elements(editor)).length, 1);
assert.equal(
  JSON.parse((await elements(editor))[0][1]).text,
  "Keep until activation",
);
const previousRevision = (await elements(editor))[0][2],
  empty = randomUUID();
await call(owner, "begin_scene_generation", [
  board,
  empty,
  (await current())[0],
  0,
  "Empty generation boundary",
]);
await call(owner, "activate_scene_generation", [board, empty, ...op()]);
const afterEmpty = randomUUID();
await call(owner, "begin_snapshot_generation", [checkpoint, afterEmpty]);
await call(owner, "stage_snapshot_batch", [checkpoint, afterEmpty, 0, 250]);
await call(owner, "activate_scene_generation", [board, afterEmpty, ...op()]);
assert.ok(
  (await elements(editor))[0][2] > previousRevision,
  "group revision floors stay monotonic through an empty generation",
);
await call(
  owner,
  "apply_scene_generation",
  [board, generation, session, ...op(), [newPatch]],
  false,
);
assert.deepEqual(
  await rows(
    outsider,
    `SELECT * FROM my_scene_generations WHERE board_id='${board}'`,
  ),
  [],
);
for (const table of ["active_generation", "scene_generation", "element"]) {
  const r = await fetch(`${base}/sql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${outsider.token}` },
    body: `SELECT * FROM ${table}`,
  });
  assert.ok(!r.ok);
}
await call(owner, "archive_board", [board, true]);
console.log(
  "PASS: bounded/retry-safe hidden staging, atomic complete activation, cross-batch graph validation, lease and stale-board barriers, generation-bound edits/undo, pre-restore checkpoints, checkpoint staging and private retired content.",
);
