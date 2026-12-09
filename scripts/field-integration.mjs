import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const server = process.env.CANVAS_TEST_SERVER || "http://127.0.0.1:3000";
const database = process.env.CANVAS_TEST_DATABASE || "canvas";
const base = `${server}/v1/database/${database}`;
const ALL = 15,
  GEOMETRY = 1,
  STYLE = 2,
  TEXT = 4;
const op = () => [randomUUID(), Date.now()];
async function call(user, name, args, success = true) {
  const response = await fetch(`${base}/call/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${user.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  const message = await response.text();
  assert.equal(response.ok, success, `${name}: ${response.status} ${message}`);
}
async function rows(user, sql) {
  const response = await fetch(`${base}/sql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${user.token}` },
    body: sql,
  });
  assert.ok(response.ok, await response.clone().text());
  return (await response.json())[0].rows;
}
async function user(name) {
  const response = await fetch(`${server}/v1/identity`, { method: "POST" });
  assert.ok(response.ok);
  const actor = await response.json();
  await call(actor, "set_profile", [name]);
  return { ...actor, session: randomUUID() };
}
const [owner, editor, outsider] = await Promise.all([
  user("Field owner"),
  user("Field editor"),
  user("Field outsider"),
]);
const boards = [];
async function board(title) {
  const id = randomUUID();
  boards.push(id);
  await call(owner, "create_board", [id, title]);
  await call(owner, "grant_member", [id, ["0x" + editor.identity], "editor"]);
  return id;
}
async function element(boardId, id = "note") {
  const [record] = await rows(
    owner,
    `SELECT json,revision,deleted FROM board_elements WHERE board_id='${boardId}' AND element_id='${id}'`,
  );
  if (!record) return null;
  const [fields] = await rows(
    owner,
    `SELECT geometry,style,text,structure FROM board_element_fields WHERE board_id='${boardId}' AND element_id='${id}'`,
  );
  return {
    json: JSON.parse(record[0]),
    revision: record[1],
    deleted: record[2],
    fields,
  };
}
function patch(id, baseline, value, groups, deleted = false) {
  const [geometry, style, text, structure] = baseline?.fields || [0, 0, 0, 0];
  return {
    id,
    json: JSON.stringify({ ...(baseline?.json || {}), ...value, id }),
    expected_revision: baseline?.revision || 0,
    geometry,
    style,
    text,
    structure,
    groups,
    deleted,
  };
}
async function edit(actor, boardId, patches, success = true) {
  await call(
    actor,
    "apply_scene_fields",
    [boardId, actor.session, ...op(), patches],
    success,
  );
}
try {
  const id = await board("Independent field edits");
  await edit(owner, id, [
    patch(
      "note",
      null,
      {
        type: "text",
        text: "Before",
        originalText: "Before",
        x: 0,
        y: 0,
        width: 50,
        height: 20,
        strokeColor: "black",
      },
      ALL,
    ),
  ]);
  const original = await element(id);
  await edit(editor, id, [
    patch("note", original, { strokeColor: "blue" }, STYLE),
  ]);
  await edit(owner, id, [patch("note", original, { x: 100 }, GEOMETRY)]);
  await edit(editor, id, [
    patch(
      "note",
      original,
      { text: "Hello", originalText: "Hello", width: 80 },
      TEXT,
    ),
  ]);
  let current = await element(id);
  assert.equal(current.json.x, 100);
  assert.equal(current.json.strokeColor, "blue");
  assert.equal(current.json.text, "Hello");
  assert.equal(current.json.width, 80);
  assert.deepEqual(current.fields, [3, 2, 4, 1]);
  await call(owner, "undo", [id, ...op()]);
  current = await element(id);
  assert.equal(current.json.x, 0);
  assert.equal(current.json.text, "Hello");
  assert.equal(current.json.strokeColor, "blue");
  await edit(editor, id, [
    patch(
      "note",
      current,
      { text: "Even newer", originalText: "Even newer" },
      TEXT,
    ),
  ]);
  await call(owner, "redo", [id, ...op()]);
  current = await element(id);
  assert.equal(current.json.x, 100);
  assert.equal(current.json.text, "Even newer");
  await edit(
    owner,
    id,
    [
      patch("new", null, { type: "rectangle" }, ALL),
      patch("note", original, { text: "Stale" }, TEXT),
    ],
    false,
  );
  assert.equal(await element(id, "new"), null);
  const spoof = patch(
    "note",
    current,
    { x: 150, strokeColor: "red", text: "Must be ignored" },
    GEOMETRY,
  );
  await edit(owner, id, [spoof]);
  current = await element(id);
  assert.equal(current.json.x, 150);
  assert.equal(current.json.text, "Even newer");
  assert.equal(current.json.strokeColor, "blue");
  await edit(owner, id, [patch("note", current, {}, TEXT, true)], false);
  await edit(owner, id, [patch("bad", null, { type: "text" }, TEXT)], false);
  await edit(
    owner,
    id,
    [{ ...patch("note", current, {}, ALL), groups: 16 }],
    false,
  );
  await edit(
    outsider,
    id,
    [patch("note", current, { x: 999 }, GEOMETRY)],
    false,
  );
  assert.deepEqual(
    await rows(
      outsider,
      `SELECT * FROM board_element_fields WHERE board_id='${id}'`,
    ),
    [],
  );
  await edit(owner, id, [patch("note", current, {}, ALL, true)]);
  await edit(
    editor,
    id,
    [patch("note", current, { strokeColor: "resurrection" }, STYLE)],
    false,
  );
  assert.equal((await element(id)).deleted, true);
  await call(owner, "undo", [id, ...op()]);
  assert.equal((await element(id)).json.text, "Even newer");
  assert.equal((await element(id)).deleted, false);

  const history = await board("Field-history rebasing");
  const scoped = await board("Independent field leases");
  await edit(owner, scoped, [
    patch(
      "note",
      null,
      { type: "text", text: "First", x: 0, strokeColor: "black" },
      ALL,
    ),
  ]);
  const scopeBase = await element(scoped);
  const claim = (actor, groups, success = true, session = actor.session) =>
    call(
      actor,
      "acquire_field_leases",
      [scoped, session, [{ element_id: "note", groups }]],
      success,
    );
  const release = (actor, groups, session = actor.session) =>
    call(actor, "release_field_leases", [
      scoped,
      session,
      [{ element_id: "note", groups }],
    ]);
  await claim(owner, GEOMETRY);
  await claim(editor, TEXT);
  await claim(editor, GEOMETRY, false);
  await claim(owner, TEXT, false);
  await claim(editor, 8, false);
  await claim(outsider, STYLE, false);
  await release(editor, GEOMETRY);
  await release(owner, GEOMETRY, randomUUID());
  await claim(editor, GEOMETRY, false);
  await call(
    editor,
    "acquire_edit_leases",
    [scoped, editor.session, ["note"]],
    false,
  );
  await call(
    editor,
    "apply_scene",
    [
      scoped,
      ...op(),
      [
        {
          id: "note",
          json: JSON.stringify(scopeBase.json),
          expected_revision: scopeBase.revision,
          deleted: false,
        },
      ],
    ],
    false,
  );
  await edit(editor, scoped, [
    patch("note", scopeBase, { strokeColor: "blue" }, STYLE),
  ]);
  await call(editor, "undo", [scoped, ...op()]);
  await call(editor, "redo", [scoped, ...op()]);
  await Promise.all([
    edit(owner, scoped, [patch("note", scopeBase, { x: 55 }, GEOMETRY)]),
    edit(editor, scoped, [
      patch("note", scopeBase, { text: "Together" }, TEXT),
    ]),
  ]);
  assert.equal((await element(scoped)).json.text, "Together");
  assert.equal((await element(scoped)).json.x, 55);
  assert.equal((await element(scoped)).json.strokeColor, "blue");
  assert.deepEqual(
    await rows(
      outsider,
      `SELECT * FROM board_field_leases WHERE board_id='${scoped}'`,
    ),
    [],
  );
  assert.equal(
    (
      await rows(
        owner,
        `SELECT * FROM board_field_leases WHERE board_id='${scoped}'`,
      )
    ).length,
    2,
  );
  await release(owner, GEOMETRY);
  await release(editor, TEXT);
  await claim(editor, 8);
  await claim(owner, STYLE, false);
  await edit(
    owner,
    scoped,
    [patch("note", await element(scoped), { strokeColor: "red" }, STYLE)],
    false,
  );
  await release(editor, 8);
  await call(owner, "acquire_edit_leases", [scoped, owner.session, ["note"]]);
  await claim(editor, TEXT, false);
  await call(owner, "release_edit_leases", [scoped, owner.session, ["note"]]);
  // Deleting a target also edits attached objects; their geometry lease must hold.
  await edit(owner, scoped, [
    patch("shape", null, { type: "rectangle" }, ALL),
    patch(
      "arrow",
      null,
      { type: "arrow", startBinding: { elementId: "shape" } },
      ALL,
    ),
  ]);
  await call(editor, "acquire_field_leases", [
    scoped,
    editor.session,
    [{ element_id: "arrow", groups: GEOMETRY }],
  ]);
  await edit(
    owner,
    scoped,
    [patch("shape", await element(scoped, "shape"), {}, ALL, true)],
    false,
  );
  assert.equal((await element(scoped, "shape")).deleted, false);
  await call(editor, "release_field_leases", [
    scoped,
    editor.session,
    [{ element_id: "arrow", groups: GEOMETRY }],
  ]);
  await edit(owner, scoped, [
    patch("shape", await element(scoped, "shape"), {}, ALL, true),
  ]);
  assert.equal((await element(scoped, "arrow")).json.startBinding, null);
  const parallel = await board("Concurrent field commands");
  await edit(owner, parallel, [
    patch("note", null, { type: "rectangle", x: 0, strokeColor: "black" }, ALL),
  ]);
  const parallelBase = await element(parallel);
  await Promise.all([
    edit(owner, parallel, [patch("note", parallelBase, { x: 70 }, GEOMETRY)]),
    edit(editor, parallel, [
      patch("note", parallelBase, { strokeColor: "green" }, STYLE),
    ]),
  ]);
  assert.equal((await element(parallel)).json.x, 70);
  assert.equal((await element(parallel)).json.strokeColor, "green");
  const collisionBase = await element(parallel);
  const collisions = await Promise.all(
    [owner, editor].map((actor, index) =>
      fetch(`${base}/call/apply_scene_fields`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${actor.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([
          parallel,
          actor.session,
          ...op(),
          [patch("note", collisionBase, { x: 80 + index }, GEOMETRY)],
        ]),
      }),
    ),
  );
  assert.equal(
    collisions.filter((response) => response.ok).length,
    1,
    "exactly one same-field concurrent writer wins",
  );
  await edit(owner, history, [
    patch("note", null, { type: "rectangle", x: 0, strokeColor: "black" }, ALL),
  ]);
  const first = await element(history);
  await edit(owner, history, [
    patch("note", first, { strokeColor: "blue" }, STYLE),
  ]);
  await edit(editor, history, [patch("note", first, { x: 20 }, GEOMETRY)]);
  await edit(owner, history, [
    patch("note", await element(history), { strokeColor: "purple" }, STYLE),
  ]);
  await call(owner, "undo", [history, ...op()]);
  assert.equal((await element(history)).json.strokeColor, "blue");
  await call(owner, "undo", [history, ...op()]);
  assert.equal((await element(history)).json.strokeColor, "black");
  assert.equal((await element(history)).json.x, 20);
  await call(owner, "undo", [history, ...op()], false);
  await call(owner, "redo", [history, ...op()]);
  await call(owner, "redo", [history, ...op()]);
  assert.equal((await element(history)).json.strokeColor, "purple");
  assert.equal((await element(history)).json.x, 20);

  const beforeLegacy = await element(history);
  await call(editor, "apply_scene", [
    history,
    ...op(),
    [
      {
        id: "note",
        json: JSON.stringify({ ...beforeLegacy.json, strokeColor: "orange" }),
        expected_revision: beforeLegacy.revision,
        deleted: false,
      },
    ],
  ]);
  await edit(owner, history, [
    patch("note", beforeLegacy, { x: 30 }, GEOMETRY),
  ]);
  assert.equal((await element(history)).json.strokeColor, "orange");
  await call(
    editor,
    "apply_scene",
    [
      history,
      ...op(),
      [
        {
          id: "note",
          json: JSON.stringify(beforeLegacy.json),
          expected_revision: beforeLegacy.revision,
          deleted: false,
        },
      ],
    ],
    false,
  );
  const checkpoint = randomUUID();
  await call(owner, "save_snapshot", [
    history,
    checkpoint,
    "Group revision boundary",
  ]);
  const beforeRestore = await element(history);
  await edit(owner, history, [
    patch("note", beforeRestore, { x: 60 }, GEOMETRY),
  ]);
  await call(owner, "restore_snapshot", [checkpoint, ...op()]);
  await edit(
    editor,
    history,
    [patch("note", beforeRestore, { strokeColor: "old generation" }, STYLE)],
    false,
  );
  assert.equal((await element(history)).json.strokeColor, "orange");
  for (const table of ["element_fields", "field_history"]) {
    const response = await fetch(`${base}/sql`, {
      method: "POST",
      headers: { Authorization: `Bearer ${outsider.token}` },
      body: `SELECT * FROM ${table}`,
    });
    assert.ok(!response.ok, `${table} is private`);
  }
  console.log(
    "PASS: disjoint geometry/style/text merges, same-field conflict and batch rollback, partial undo/redo with own-history rebasing, ignored-field isolation, tombstone safety, legacy compatibility, restore boundaries and private field metadata.",
  );
} finally {
  for (const id of boards) await call(owner, "archive_board", [id, true]);
}
