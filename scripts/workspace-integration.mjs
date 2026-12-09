import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
const server = process.env.CANVAS_TEST_SERVER || "http://127.0.0.1:3000";
const database = process.env.CANVAS_TEST_DATABASE || "canvas";
const base = `${server}/v1/database/${database}`;
async function call(u, name, args, success = true) {
  const r = await fetch(`${base}/call/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${u.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  assert.equal(r.ok, success, `${name}: ${r.status} ${await r.text()}`);
}
async function query(u, sql) {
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
const identity = (u) => ["0x" + u.identity];
const [owner, member, other, guest] = await Promise.all(
  ["Team founder", "Named teammate", "Other team", "Guest"].map(user),
);
const workspace = randomUUID(),
  second = randomUUID(),
  board = randomUUID(),
  folder = randomUUID();
await call(owner, "create_workspace", [workspace, "Design team"]);
await call(other, "create_workspace", [second, "Other team"]);
await call(owner, "create_workspace_board", [
  workspace,
  board,
  "Private team board",
]);
const invite = randomUUID(),
  token = randomUUID() + randomUUID();
await call(owner, "create_workspace_invite", [
  workspace,
  invite,
  token,
  "Named teammate",
  [identity(member)],
  "member",
  Date.now() + 3600000,
]);
await call(other, "redeem_workspace_invite", [token], false);
await call(member, "redeem_workspace_invite", [token]);
await call(member, "redeem_workspace_invite", [token]);
assert.equal((await query(member, "SELECT * FROM my_workspaces")).length, 1);
assert.equal(
  (await query(member, "SELECT * FROM workspace_members")).length,
  2,
);
assert.equal(
  (await query(member, "SELECT * FROM workspace_invitations")).length,
  0,
);
assert.equal(
  (
    await query(
      other,
      `SELECT * FROM workspace_members WHERE workspace_id='${workspace}'`,
    )
  ).length,
  0,
);
assert.equal(
  (await query(member, `SELECT * FROM my_boards WHERE id='${board}'`)).length,
  0,
  "membership does not read private boards",
);
await call(
  member,
  "create_workspace_invite",
  [
    workspace,
    randomUUID(),
    randomUUID() + randomUUID(),
    "Escalation",
    [],
    "admin",
    Date.now() + 10000,
  ],
  false,
);
await call(owner, "grant_member", [board, identity(other), "editor"], false);
await call(owner, "grant_member", [board, identity(member), "editor"]);
assert.equal(
  (await query(member, `SELECT * FROM my_boards WHERE id='${board}'`)).length,
  1,
);
await call(owner, "create_folder", [folder, workspace, "Planning"]);
await call(owner, "update_board", [board, "Private team board", "Planning"]);
assert.equal(
  (
    await query(
      member,
      `SELECT * FROM my_folders WHERE workspace_id='${workspace}'`,
    )
  ).length,
  1,
);
await call(member, "update_folder", [folder, "Stolen", false], false);
await call(
  other,
  "create_folder",
  [randomUUID(), workspace, "Intrusion"],
  false,
);
await call(owner, "update_folder", [folder, "Roadmap", false]);
assert.deepEqual(
  await query(member, `SELECT folder FROM my_boards WHERE id='${board}'`),
  [["Roadmap"]],
);
await call(owner, "update_folder", [folder, "", true]);
assert.deepEqual(
  await query(member, `SELECT folder FROM my_boards WHERE id='${board}'`),
  [[""]],
);
const guestToken = randomUUID() + randomUUID();
await call(owner, "create_invite", [
  board,
  randomUUID(),
  guestToken,
  "viewer",
  1,
]);
await call(guest, "redeem_invite", [guestToken]);
assert.equal((await query(guest, "SELECT * FROM my_workspaces")).length, 0);
assert.equal(
  (await query(guest, `SELECT * FROM my_boards WHERE id='${board}'`)).length,
  1,
);
const memberBoard = randomUUID();
await call(member, "create_workspace_board", [
  workspace,
  memberBoard,
  "Departed owner's board",
]);
await call(owner, "recover_workspace_board", [board, identity(member)], false);
await call(owner, "set_workspace_member", [
  workspace,
  identity(member),
  "removed",
]);
assert.equal((await query(member, "SELECT * FROM my_workspaces")).length, 0);
assert.equal(
  (
    await query(
      member,
      `SELECT * FROM my_boards WHERE id='${board}' OR id='${memberBoard}'`,
    )
  ).length,
  0,
);
await call(member, "update_board", [board, "Removed", ""], false);
await call(owner, "recover_workspace_board", [memberBoard, identity(owner)]);
assert.equal(
  (await query(owner, `SELECT * FROM my_boards WHERE id='${memberBoard}'`))
    .length,
  1,
);
await call(owner, "redeem_workspace_invite", [token], false);
const secondToken = randomUUID() + randomUUID();
await call(owner, "create_workspace_invite", [
  workspace,
  randomUUID(),
  secondToken,
  "Welcome back",
  [identity(member)],
  "member",
  Date.now() + 3600000,
]);
await call(member, "redeem_workspace_invite", [secondToken]);
assert.equal(
  (await query(member, `SELECT * FROM my_boards WHERE id='${board}'`)).length,
  0,
  "rejoining does not revive deleted grants",
);
await call(owner, "move_board_workspace", [board, ""]);
assert.equal(
  (await query(guest, `SELECT * FROM my_boards WHERE id='${board}'`)).length,
  0,
  "moving resets guest grants",
);
await call(owner, "archive_board", [board, true]);
await call(owner, "archive_board", [memberBoard, true]);
for (const table of [
  "workspace",
  "workspace_member",
  "workspace_invite",
  "enrollment",
  "board_workspace",
  "folder",
]) {
  const r = await fetch(`${base}/sql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${other.token}` },
    body: `SELECT * FROM ${table}`,
  });
  assert.equal(r.ok, false, `${table} private`);
}
// Operator policy changes are opt-in and loopback-only, and restore the previous mode.
if (process.env.CANVAS_TEST_ADMISSION === "1") {
  assert.ok(
    ["localhost", "127.0.0.1", "[::1]"].includes(new URL(server).hostname),
  );
  const operator = JSON.parse(
    await readFile(new URL("../work/cli/owner.json", import.meta.url), "utf8"),
  );
  const [[prior]] = await query(owner, "SELECT invite_only FROM my_admission");
  try {
    await call(operator, "configure_admission", [true]);
    const newcomer = await user("Not admitted");
    await call(
      newcomer,
      "create_board",
      [randomUUID(), "Blocked by admission"],
      false,
    );
    await call(
      newcomer,
      "create_workspace",
      [randomUUID(), "Blocked workspace"],
      false,
    );
    await call(newcomer, "configure_admission", [false], false);
    await call(
      newcomer,
      "set_instance_account",
      [identity(newcomer), "admin"],
      false,
    );
    const admitToken = randomUUID() + randomUUID();
    await call(owner, "create_workspace_invite", [
      workspace,
      randomUUID(),
      admitToken,
      "New colleague",
      [identity(newcomer)],
      "member",
      Date.now() + 3600000,
    ]);
    await call(newcomer, "redeem_workspace_invite", [admitToken]);
    const newBoard = randomUUID();
    await call(newcomer, "create_workspace_board", [
      workspace,
      newBoard,
      "Admitted",
    ]);
    await call(operator, "set_instance_account", [
      identity(newcomer),
      "blocked",
    ]);
    assert.equal((await query(newcomer, "SELECT * FROM my_boards")).length, 0);
    await call(newcomer, "redeem_workspace_invite", [admitToken], false);
    await call(newcomer, "create_board", [randomUUID(), "Disabled"], false);
    await call(owner, "recover_workspace_board", [newBoard, identity(owner)]);
    await call(owner, "archive_board", [newBoard, true]);
  } finally {
    await call(operator, "configure_admission", [prior]);
  }
}
console.log(
  "PASS: workspace privacy, named single-use identity-bound invitations, member discovery, independent folders, removal/rejoin, owner recovery, guest separation, sharing reset and optional operator admission/disable policy.",
);
