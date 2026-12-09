import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
export async function exerciseResourcePolicy({
  publisher,
  owner,
  editor,
  outsider,
  call,
  query,
  endpoint,
  board,
}) {
  const base = `${endpoint}/v1/database/canvas-recovery`;
  const request = async (actor, name, args) =>
    fetch(`${base}/call/${name}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${actor.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    });
  const denied = async (actor, name, args) => {
    const r = await request(actor, name, args);
    assert.ok(!r.ok, `${name} should reject`);
  };
  const policy = async (limits) =>
    call(publisher, "configure_resources", [JSON.stringify(limits)]);
  const diagnostic = async () =>
    JSON.parse(
      (await query(publisher, "SELECT json FROM operator_diagnostics"))[0][0],
    );
  const revision = async () =>
    (
      await query(owner, `SELECT revision FROM my_boards WHERE id='${board}'`)
    )[0][0];
  try {
    await policy({});
    assert.ok((await diagnostic()).usage.databaseContentBytes > 0);
    assert.deepEqual(
      await query(outsider, "SELECT * FROM operator_diagnostics"),
      [],
    );
    await denied(outsider, "refresh_diagnostics", []);
    await denied(outsider, "configure_resources", ["{}"]);
    const boards = (await diagnostic()).usage.boards;
    await policy({ boards });
    await Promise.all(
      [owner, editor].map((actor) =>
        denied(actor, "create_board", [
          randomUUID(),
          "Over installation quota",
        ]),
      ),
    );
    await policy({ boards_per_identity: 2 });
    await denied(owner, "create_board", [randomUUID(), "Over account quota"]);
    await policy({ accounts: 3 });
    const newcomer = await (
      await fetch(`${endpoint}/v1/identity`, { method: "POST" })
    ).json();
    await denied(newcomer, "set_profile", ["New account beyond quota"]);
    await call(owner, "set_profile", ["Recovery owner"]); // Existing identities can still update names.
    await policy({ comments_per_board: 1, comment_bytes_per_board: 5 });
    const comment = randomUUID();
    await call(owner, "add_comment", [board, comment, "12345", 0, 0, ""]);
    await denied(editor, "reply_to_comment", [comment, randomUUID(), "x"]);
    await policy({ comments_per_board: 2, comment_bytes_per_board: 6 });
    await denied(editor, "add_comment", [board, randomUUID(), "xx", 0, 0, ""]);
    assert.equal(
      (
        await query(
          owner,
          `SELECT * FROM board_comments WHERE board_id='${board}'`,
        )
      ).length,
      1,
    );
    await policy({ live_elements: 1 });
    const before = await revision();
    await denied(owner, "apply_scene", [
      board,
      randomUUID(),
      Date.now(),
      [
        {
          id: "quota-rollback",
          json: '{"id":"quota-rollback","type":"rectangle"}',
          expected_revision: 0,
          deleted: false,
        },
      ],
    ]);
    assert.equal(await revision(), before);
    assert.deepEqual(
      await query(
        owner,
        `SELECT * FROM board_elements WHERE board_id='${board}' AND element_id='quota-rollback'`,
      ),
      [],
    );
    await denied(owner, "begin_scene_generation", [
      board,
      randomUUID(),
      before,
      2,
      "Above scene count quota",
    ]);
    await denied(publisher, "configure_resources", ['{"live_elements":0}']);
    await denied(publisher, "configure_resources", ['{"unknown_limit":5}']);
    assert.equal((await diagnostic()).limits.live_elements, 1);
    const stagedBudget = randomUUID();
    await call(owner, "begin_scene_generation", [
      board,
      stagedBudget,
      before,
      1,
      "Policy changes while staging",
    ]);
    await call(owner, "stage_scene_elements", [
      board,
      stagedBudget,
      [{ id: "quota-scene", json: '{"id":"quota-scene","type":"rectangle"}' }],
    ]);
    await policy({ scene_bytes: 10 });
    await denied(owner, "activate_scene_generation", [
      board,
      stagedBudget,
      randomUUID(),
      Date.now(),
    ]);
    await call(owner, "cancel_scene_generation", [board, stagedBudget]);
    await denied(owner, "apply_scene", [
      board,
      randomUUID(),
      Date.now(),
      [
        {
          id: "quota-byte-rollback",
          json: '{"id":"quota-byte-rollback","type":"rectangle"}',
          expected_revision: 0,
          deleted: false,
        },
      ],
    ]);
    await policy({ database_content_bytes: 1 });
    const payloadBefore = await revision();
    await denied(owner, "set_private_writing", [board, true]);
    assert.equal(
      await revision(),
      payloadBefore,
      "payload-budget failure rolls back workshop state and activity/revision",
    );
    assert.deepEqual(
      await query(
        owner,
        `SELECT private_writing FROM board_workshops WHERE board_id='${board}'`,
      ),
      [[false]],
    );
    await policy({ asset_bytes_per_board: 1 });
    const first = randomUUID();
    await call(owner, "begin_asset_upload", [
      board,
      first,
      "image/png",
      1,
      "a".repeat(64),
    ]);
    await denied(owner, "begin_asset_upload", [
      board,
      randomUUID(),
      "image/png",
      1,
      "a".repeat(64),
    ]);
    await call(owner, "begin_asset_upload", [
      board,
      first,
      "image/png",
      1,
      "a".repeat(64),
    ]); // Retry consumes no second reservation.
    await policy({ asset_bytes_per_identity: 1 });
    await denied(owner, "begin_asset_upload", [
      board,
      randomUUID(),
      "image/png",
      1,
      "a".repeat(64),
    ]);
    await call(editor, "begin_asset_upload", [
      board,
      randomUUID(),
      "image/png",
      1,
      "a".repeat(64),
    ]);
    await policy({});
    const sample = await diagnostic();
    await policy({
      asset_bytes:
        sample.usage.assetBytes + sample.usage.pendingUploadBytes + 1,
    });
    const racers = await Promise.all(
      [owner, editor].map((actor) =>
        request(actor, "begin_asset_upload", [
          board,
          randomUUID(),
          "image/png",
          1,
          "a".repeat(64),
        ]),
      ),
    );
    assert.equal(
      racers.filter((r) => r.ok).length,
      1,
      "only one concurrent reservation consumes the final installation byte",
    );
    await policy({ workspaces: 1, members_per_workspace: 1 });
    const workspace = randomUUID();
    await call(owner, "create_workspace", [workspace, "Quota workspace"]);
    await denied(owner, "create_workspace", [
      randomUUID(),
      "Too many workspaces",
    ]);
    const invitation = randomUUID() + randomUUID();
    await call(owner, "create_workspace_invite", [
      workspace,
      randomUUID(),
      invitation,
      "Teammate",
      [["0x" + editor.identity]],
      "member",
      Date.now() + 60000,
    ]);
    await denied(editor, "redeem_workspace_invite", [invitation]);
    assert.equal(
      (
        await query(
          owner,
          `SELECT * FROM workspace_members WHERE workspace_id='${workspace}'`,
        )
      ).length,
      1,
    );
    await policy({ members_per_workspace: 2 });
    const otherInvitation = randomUUID() + randomUUID();
    await call(owner, "create_workspace_invite", [
      workspace,
      randomUUID(),
      otherInvitation,
      "Other teammate",
      [["0x" + newcomer.identity]],
      "member",
      Date.now() + 60000,
    ]);
    const joiners = await Promise.all(
      [
        [editor, invitation],
        [newcomer, otherInvitation],
      ].map(([actor, token]) =>
        request(actor, "redeem_workspace_invite", [token]),
      ),
    );
    assert.equal(
      joiners.filter((r) => r.ok).length,
      1,
      "workspace admission and its quota commit atomically",
    );
    assert.equal(
      (
        await query(
          owner,
          `SELECT * FROM workspace_members WHERE workspace_id='${workspace}'`,
        )
      ).length,
      2,
    );
  } finally {
    await policy({});
  }
  console.log(
    "PASS: administrator-only diagnostics/policy, installation/account/board/discussion/asset/content budgets, quota rollback, exact reservation retry and concurrent upload/member quota enforcement.",
  );
}
