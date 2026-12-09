import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { controlPlane } from "./control-plane.mjs";

test("Canvas accounts scope saved backends and debit only successful AI previews", async () => {
  const directory = await mkdtemp(
    new URL("../work/control-test-", import.meta.url),
  );
  const path = join(directory, "accounts.sqlite");
  let calls = 0;
  const server = controlPlane({
    path,
    signupCode: "a".repeat(32),
    async infer(prompt) {
      calls++;
      if (prompt === "Failure") throw new Error("Simulated provider failure");
      assert.equal(prompt, "A sprint retro");
      return {
        draft: {
          title: "Retro",
          sections: [{ title: "Actions", notes: ["Next steps"] }],
        },
        inputTokens: 70,
        outputTokens: 40,
      };
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const request = async (method, endpoint, input, token) => {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/control/v1/${endpoint}`,
      {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(input ? { "Content-Type": "application/json" } : {}),
        },
        body: input && JSON.stringify(input),
      },
    );
    return { status: response.status, body: await response.json() };
  };
  const credentials = {
    email: "pilot@example.invalid",
    password: "sample-pilot-password",
  };
  const boardDraft = { requestId: randomUUID(), prompt: "A sprint retro" };
  const db = new DatabaseSync(path);
  try {
    assert.equal((await request("GET", "info")).body.signupCodeRequired, true);
    assert.equal((await request("POST", "sign-up", credentials)).status, 403);
    assert.equal(
      (
        await request("POST", "sign-up", {
          ...credentials,
          signupCode: "wrong",
        })
      ).status,
      403,
    );
    assert.equal(
      (await request("POST", "board-draft", boardDraft)).status,
      401,
    );
    const a = (
      await request("POST", "sign-up", {
        ...credentials,
        signupCode: "a".repeat(32),
      })
    ).body;
    const b = (
      await request("POST", "sign-up", {
        ...credentials,
        signupCode: "a".repeat(32),
        email: "other@example.invalid",
      })
    ).body;
    assert.equal(a.credits, 0);
    assert.equal(
      (await request("POST", "board-draft", boardDraft, a.token)).status,
      402,
    );
    assert.equal(calls, 0);
    const backend = {
      origin: "https://test.example.invalid",
      instanceId: "a".repeat(64),
    };
    assert.deepEqual(
      (await request("PUT", "backends", backend, a.token)).body.backends,
      [backend],
    );
    assert.deepEqual(
      (await request("GET", "account", undefined, b.token)).body.backends,
      [],
    );
    assert.equal(
      (
        await request(
          "PUT",
          "backends",
          { ...backend, instanceId: "b".repeat(64) },
          a.token,
        )
      ).status,
      409,
    );
    db.prepare("UPDATE account SET credits = 2 WHERE email = ?").run(
      credentials.email,
    );
    assert.equal(
      (
        await request(
          "POST",
          "board-draft",
          { requestId: randomUUID(), prompt: "Failure" },
          a.token,
        )
      ).status,
      502,
    );
    assert.equal(
      (await request("GET", "account", undefined, a.token)).body.credits,
      2,
    );
    assert.equal(
      (await request("POST", "board-draft", boardDraft, a.token)).body.credits,
      1,
    );
    assert.equal(
      (await request("POST", "board-draft", boardDraft, a.token)).body.credits,
      1,
    );
    assert.equal(calls, 2);
    const metered = db
      .prepare(
        "SELECT input_tokens,output_tokens FROM generation WHERE state = 'complete'",
      )
      .get();
    assert.equal(metered.input_tokens, 70);
    assert.equal(metered.output_tokens, 40);
    assert.equal(
      (await request("DELETE", "session", undefined, a.token)).status,
      200,
    );
    assert.equal(
      (await request("GET", "account", undefined, a.token)).status,
      401,
    );
    const returning = (await request("POST", "sign-in", credentials)).body;
    assert.deepEqual(returning.backends, [backend]);
    assert.equal(returning.credits, 1);
  } finally {
    db.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
