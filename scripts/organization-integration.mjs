import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const origin = process.env.CANVAS_TEST_SERVER || "http://127.0.0.1:3230";
const database = process.env.CANVAS_TEST_DATABASE || "canvas";
const publisher = JSON.parse(
  await readFile(process.env.CANVAS_TEST_OWNER_FILE, "utf8"),
);
const url = `${origin}/v1/database/${database}`;
const identity = ({ identity }) => [`0x${identity}`];
const randomToken = () => randomBytes(32).toString("hex");
async function post(actor, path, body) {
  return fetch(`${url}/${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${actor.token}`,
      "Content-Type": "application/json",
    },
    body,
  });
}
async function call(actor, name, args, ok = true) {
  const response = await post(actor, `call/${name}`, JSON.stringify(args));
  assert.equal(
    response.ok,
    ok,
    `${name} (${response.status}): ${await response.text()}`,
  );
}
async function query(actor, sql) {
  const response = await post(actor, "sql", sql);
  assert.ok(response.ok, await response.clone().text());
  return (await response.json())[0].rows;
}
async function actor(name) {
  const response = await fetch(`${origin}/v1/identity`, { method: "POST" });
  assert.ok(response.ok);
  const user = await response.json();
  await call(user, "set_profile", [name]);
  return user;
}
const [admin, first, second] = await Promise.all(
  ["Organization admin", "First org guest", "Second org guest"].map(actor),
);
await call(publisher, "set_instance_account", [identity(admin), "admin"]);
const [personal, workspace, teamBoard, archived, future] = Array.from(
  { length: 5 },
  randomUUID,
);
await call(admin, "create_board", [personal, "Personal board"]);
await call(admin, "create_workspace", [workspace, "Private team"]);
await call(admin, "create_workspace_board", [
  workspace,
  teamBoard,
  "Team board",
]);
await call(admin, "apply_scene", [
  teamBoard,
  randomUUID(),
  Date.now(),
  [
    {
      id: "existing-note",
      json: JSON.stringify({
        id: "existing-note",
        type: "text",
        text: "Existing",
        x: 10,
        y: 200,
        width: 200,
        height: 60,
      }),
      expected_revision: 0,
      deleted: false,
    },
  ],
]);
await call(admin, "set_private_writing", [teamBoard, true]);
await call(admin, "save_draft", [teamBoard, "Reveal below the existing note"]);
await call(admin, "create_board", [archived, "Archived board"]);
await call(admin, "archive_board", [archived, true]);
for (const guest of [first, second]) {
  assert.deepEqual(await query(guest, "SELECT id FROM my_boards"), []);
}
const invite = randomUUID();
const token = randomToken();
await call(
  first,
  "create_organization_invite",
  [invite, token, "Unprivileged", 1],
  false,
);
await call(admin, "create_organization_invite", [
  invite,
  token,
  "Shared team",
  1,
]);
await call(admin, "create_organization_invite", [
  invite,
  token,
  "Shared team",
  1,
]);
assert.deepEqual(
  await query(first, "SELECT * FROM organization_invitations"),
  [],
);

const claims = await Promise.all(
  [first, second].map(
    async (guest) =>
      (
        await post(
          guest,
          "call/redeem_organization_invite",
          JSON.stringify([token]),
        )
      ).ok,
  ),
);
assert.equal(
  claims.filter(Boolean).length,
  1,
  "Exactly one identity may redeem the link",
);
const winner = claims[0] ? first : second;
const other = claims[0] ? second : first;
await call(winner, "redeem_organization_invite", [token]);
assert.deepEqual(
  new Map(await query(winner, "SELECT id, role FROM my_boards")),
  new Map([
    [personal, "viewer"],
    [teamBoard, "viewer"],
  ]),
);
assert.deepEqual(await query(winner, "SELECT id FROM my_workspaces"), []);
assert.equal(
  (
    await query(
      winner,
      `SELECT json FROM board_elements WHERE board_id = '${teamBoard}'`,
    )
  ).length,
  1,
);
assert.deepEqual(await query(winner, "SELECT * FROM my_drafts"), []);
await call(admin, "reveal_drafts", [teamBoard]);
const scene = (
  await query(
    winner,
    `SELECT json FROM board_elements WHERE board_id = '${teamBoard}'`,
  )
).map(([json]) => JSON.parse(json));
assert.ok(
  scene.find((element) => element.text === "Reveal below the existing note").y >
    260,
);
await call(winner, "update_board", [teamBoard, "Cannot edit", ""], false);
await call(
  winner,
  "create_board",
  [randomUUID(), "Cannot create on invite-only server"],
  false,
);
assert.deepEqual(await query(other, "SELECT id FROM my_boards"), []);

await call(admin, "create_board", [future, "Future board"]);
assert.deepEqual(
  await query(winner, `SELECT role FROM my_boards WHERE id = '${future}'`),
  [["viewer"]],
);

if (process.env.CANVAS_TEST_PORTABLE_IMPORT === "1") {
  const board = randomUUID(),
    generation = randomUUID();
  const hidden = async () => {
    assert.deepEqual(
      await query(winner, `SELECT id FROM my_boards WHERE id = '${board}'`),
      [],
    );
    for (const view of [
      "board_elements",
      "board_comments",
      "board_comment_replies",
      "board_action_items",
      "board_assets",
    ]) {
      assert.deepEqual(
        await query(
          winner,
          `SELECT * FROM ${view} WHERE board_id = '${board}'`,
        ),
        [],
      );
    }
  };
  await call(admin, "begin_portable_import", [
    board,
    workspace,
    "Imported retro",
    1,
    0,
    1,
    1,
    1,
  ]);
  await hidden();
  await call(
    admin,
    "create_invite",
    [board, randomUUID(), randomToken(), "editor", 1],
    false,
  );
  await call(winner, "finalize_portable_import", [board], false);
  const [[revision]] = await query(
    admin,
    `SELECT revision FROM my_boards WHERE id = '${board}'`,
  );
  await call(admin, "begin_scene_generation", [
    board,
    generation,
    revision,
    1,
    "Import test",
  ]);
  await call(admin, "stage_scene_elements", [
    board,
    generation,
    [{ id: "note", json: '{"id":"note","type":"text","text":"Decision"}' }],
  ]);
  await call(admin, "activate_scene_generation", [
    board,
    generation,
    randomUUID(),
    Date.now(),
  ]);
  await call(admin, "finalize_portable_import", [board], false);
  await hidden();
  const commentId = randomUUID();
  const comment = {
    body: "Decision thread",
    x: 1,
    y: 2,
    elementId: "note",
    resolved: true,
    replies: ["Confirmed"],
  };
  const stage = (id, kind, value, ok = true) =>
    call(
      admin,
      "stage_portable_import_record",
      [board, id, kind, JSON.stringify(value)],
      ok,
    );
  await stage(commentId, "comment", comment);
  await stage(commentId, "comment", comment);
  await stage(
    commentId,
    "comment",
    { ...comment, body: "Different retry" },
    false,
  );
  await hidden();
  await call(admin, "finalize_portable_import", [board], false);
  await stage(randomUUID(), "action", {
    body: "Rehearse rollback",
    assignee: "Alex",
    done: true,
  });
  await hidden();
  await call(admin, "finalize_portable_import", [board]);
  await call(admin, "finalize_portable_import", [board]);
  await stage(commentId, "comment", comment);
  await call(admin, "cancel_portable_import", [board], false);
  assert.deepEqual(
    await query(winner, `SELECT role FROM my_boards WHERE id = '${board}'`),
    [["viewer"]],
  );
  assert.deepEqual(
    await query(
      winner,
      `SELECT body FROM board_comments WHERE board_id = '${board}'`,
    ),
    [["Decision thread"]],
  );
  assert.deepEqual(
    await query(
      winner,
      `SELECT body FROM board_comment_replies WHERE board_id = '${board}'`,
    ),
    [["Confirmed"]],
  );
  assert.deepEqual(
    await query(
      winner,
      `SELECT body,done FROM board_action_items WHERE board_id = '${board}'`,
    ),
    [["Rehearse rollback", true]],
  );
  await call(admin, "archive_board", [board, true]);
  const abandoned = randomUUID();
  await call(admin, "begin_portable_import", [
    abandoned,
    workspace,
    "Cancelled retro",
    1,
    0,
    0,
    0,
    0,
  ]);
  await call(admin, "cancel_portable_import", [abandoned]);
  await call(admin, "cancel_portable_import", [abandoned]);
  await call(admin, "finalize_portable_import", [abandoned], false);
  assert.deepEqual(
    await query(winner, `SELECT id FROM my_boards WHERE id = '${abandoned}'`),
    [],
  );
  console.log(
    "PASS: portable imports stay private from organization viewers until complete, and publication retries are safe.",
  );
}
const boardToken = randomToken();
await call(admin, "create_invite", [
  teamBoard,
  randomUUID(),
  boardToken,
  "editor",
  1,
]);
await call(winner, "redeem_invite", [boardToken]);
assert.deepEqual(
  await query(winner, `SELECT role FROM my_boards WHERE id = '${teamBoard}'`),
  [["editor"]],
);
await call(other, "revoke_organization_invite", [invite], false);
await call(admin, "revoke_organization_invite", [invite]);
await call(winner, "redeem_organization_invite", [token], false);
assert.deepEqual(await query(winner, "SELECT id, role FROM my_boards"), [
  [teamBoard, "editor"],
]);

const cancelled = randomUUID();
const cancelledToken = randomToken();
await call(admin, "create_organization_invite", [
  cancelled,
  cancelledToken,
  "Cancel before use",
  1,
]);
await call(admin, "revoke_organization_invite", [cancelled]);
await call(other, "redeem_organization_invite", [cancelledToken], false);
console.log(
  "PASS: admin-only organization invites, single-use race and retry, private and future board reads, read-only access, and revocation with direct grants preserved.",
);
