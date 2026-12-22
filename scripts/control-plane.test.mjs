import assert from "node:assert/strict";
import { randomUUID, scryptSync } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { controlPlane } from "./control-plane.mjs";

// work/ is ignored by Git, so a fresh checkout does not have it.
await mkdir(new URL("../work/", import.meta.url), { recursive: true });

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
    authKey: "A".repeat(43),
    protectedKey: `v1.${"a".repeat(16)}.${"b".repeat(64)}`,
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

test("Canvas accounts keep an opaque key vault and upgrade password accounts once", async () => {
  const directory = await mkdtemp(
    new URL("../work/vault-test-", import.meta.url),
  );
  const path = join(directory, "accounts.sqlite");
  const server = controlPlane({ path, demo: true });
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
  const protectedKey = `v1.${"a".repeat(16)}.${"b".repeat(64)}`;
  const sealedData = (fill) => `v1.${"c".repeat(16)}.${fill.repeat(64)}`;
  const email = "legacy@example.invalid";
  const authKey = "B".repeat(43);
  const password = "sample-legacy-password";
  const db = new DatabaseSync(path);
  try {
    // An account as the service wrote it before the vault existed.
    db.prepare("INSERT INTO account VALUES (?, ?, ?, ?, 3)").run(
      "legacy",
      email,
      "salt",
      scryptSync(password, "salt", 64).toString("hex"),
    );
    const first = await request("POST", "sign-in", { email, authKey });
    assert.equal(first.status, 409);
    assert.equal(first.body.upgrade, true);
    const wrong = await request("POST", "sign-in", {
      email,
      authKey,
      protectedKey,
      password: "not-the-password",
    });
    assert.equal(wrong.status, 401);
    assert.equal(db.prepare("SELECT count(*) AS n FROM vault").get().n, 0);
    const upgraded = await request("POST", "sign-in", {
      email,
      authKey,
      protectedKey,
      password,
    });
    assert.equal(upgraded.status, 200);
    assert.equal(upgraded.body.credits, 3);
    const returning = await request("POST", "sign-in", { email, authKey });
    assert.equal(returning.body.protectedKey, protectedKey);
    // The old password alone no longer signs in.
    assert.equal(
      (await request("POST", "sign-in", { email, password })).status,
      400,
    );
    assert.equal(
      (
        await request("POST", "sign-in", {
          email,
          authKey: "C".repeat(43),
          protectedKey,
          password,
        })
      ).status,
      401,
    );

    const token = returning.body.token;
    assert.equal((await request("GET", "vault")).status, 401);
    assert.deepEqual((await request("GET", "vault", undefined, token)).body, {
      data: null,
      revision: 0,
    });
    const put = (data, revision) =>
      request("PUT", "vault", { data, revision }, token);
    assert.equal((await put(sealedData("d"), 0)).body.revision, 1);
    const stale = await put(sealedData("e"), 0);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.stale, true);
    assert.equal((await put("plain text", 1)).status, 400);
    assert.equal(
      (await request("GET", "vault", undefined, token)).body.data,
      sealedData("d"),
    );

    const other = await request("POST", "sign-up", {
      email: "new@example.invalid",
      authKey,
      protectedKey,
    });
    assert.equal(
      (await request("GET", "vault", undefined, other.body.token)).body.data,
      null,
    );
  } finally {
    db.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test("Canvas accounts change and recover passwords without reading the vault", async () => {
  const server = controlPlane({ path: ":memory:", demo: true });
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
  const wrapped = (fill) => `v1.${"a".repeat(16)}.${fill.repeat(64)}`;
  const email = "recover@example.invalid";
  const key = (fill) => fill.repeat(43);
  const signIn = (authKey) => request("POST", "sign-in", { email, authKey });
  try {
    const first = (
      await request("POST", "sign-up", {
        email,
        authKey: key("A"),
        protectedKey: wrapped("a"),
      })
    ).body;
    assert.equal(first.recovery, false);
    const second = (await signIn(key("A"))).body;

    const change = {
      authKey: key("Z"),
      newAuthKey: key("B"),
      protectedKey: wrapped("b"),
    };
    assert.equal(
      (await request("PUT", "password", change, first.token)).status,
      403,
    );
    const changed = await request(
      "PUT",
      "password",
      { ...change, authKey: key("A") },
      first.token,
    );
    assert.equal(changed.status, 200);
    assert.equal(changed.body.protectedKey, wrapped("b"));
    for (const old of [first.token, second.token])
      assert.equal(
        (await request("GET", "account", undefined, old)).status,
        401,
      );
    assert.equal((await signIn(key("A"))).status, 401);

    const proof = { email, recoveryAuthKey: key("R") };
    assert.equal((await request("POST", "recovery-key", proof)).status, 401);
    const enrolled = await request(
      "PUT",
      "recovery",
      {
        authKey: key("B"),
        recoveryAuthKey: key("R"),
        protectedKey: wrapped("r"),
      },
      changed.body.token,
    );
    assert.equal(enrolled.body.recovery, true);
    assert.equal(
      (await request("POST", "recovery-key", proof)).body.protectedKey,
      wrapped("r"),
    );
    const reset = { authKey: key("C"), protectedKey: wrapped("c") };
    assert.equal(
      (
        await request("POST", "recover", {
          ...proof,
          ...reset,
          recoveryAuthKey: key("S"),
        })
      ).status,
      401,
    );
    const recovered = await request("POST", "recover", { ...proof, ...reset });
    assert.equal(recovered.status, 200);
    assert.equal(
      (await request("GET", "account", undefined, changed.body.token)).status,
      401,
    );
    assert.equal((await signIn(key("C"))).body.protectedKey, wrapped("c"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
