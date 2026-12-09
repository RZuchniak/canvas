import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  cloudflare,
  issueCode,
  provisioningServer,
} from "./remote-sharing-service.mjs";

test("provision, retry, bind to one instance, and revoke a pilot enrollment", async () => {
  const directory = await mkdtemp(
    new URL("../work/remote-sharing-test-", import.meta.url),
  );
  const tunnel = "12345678-1234-1234-1234-123456789abc";
  const token = "test_token_used_only_in_this_fixture";
  const instanceId = "c".repeat(64);
  const dnsId = "d".repeat(32);
  let record;
  let created = false;
  let failFirstCreate = true;
  let failFirstDelete = true;
  let ingress;
  let creations = 0;
  const provider = cloudflare({
    accountId: "a".repeat(32),
    zoneId: "b".repeat(32),
    apiToken: "test_provider_token",
    async request(href, { method, headers, body }) {
      assert.equal(headers.Authorization, "Bearer test_provider_token");
      const { pathname, searchParams } = new URL(href);
      const result = (data) => Response.json({ success: true, result: data });
      const failed = () => Response.json({ success: false }, { status: 503 });
      if (pathname.endsWith("/cfd_tunnel")) {
        if (method === "GET")
          return result(
            created ? [{ id: tunnel, name: searchParams.get("name") }] : [],
          );
        creations++;
        created = true;
        if (failFirstCreate) {
          failFirstCreate = false;
          return failed();
        }
        return result({ id: tunnel });
      }
      if (method === "PUT" && pathname.endsWith(`/${tunnel}/configurations`)) {
        ingress = JSON.parse(body).config.ingress;
        return result({});
      }
      if (pathname.endsWith("/dns_records")) {
        if (method === "GET") {
          assert.match(
            searchParams.get("name.exact"),
            /^canvas-[0-9a-f]+\.example\.test$/,
          );
          return result(record ? [record] : []);
        }
        record = { ...JSON.parse(body), id: dnsId };
        return result(record);
      }
      if (method === "GET" && pathname.endsWith(`/${tunnel}/token`))
        return result(token);
      if (method === "DELETE" && pathname.endsWith(`/${dnsId}`)) {
        record = undefined;
        return result({});
      }
      if (method === "DELETE" && pathname.endsWith(`/${tunnel}/connections`))
        return result({});
      if (method === "DELETE" && pathname.endsWith(`/${tunnel}`)) {
        if (failFirstDelete) {
          failFirstDelete = false;
          return failed();
        }
        created = false;
        return result({});
      }
      assert.fail(`Unexpected provider request ${method} ${pathname}`);
    },
  });
  const frontend = "https://app.example.test";
  const server = provisioningServer({
    directory,
    domain: "example.test",
    frontend,
    provider,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const code = await issueCode(directory);
    const request = (method, auth = code, instance = instanceId) =>
      fetch(`http://127.0.0.1:${server.address().port}/v1/remote-sharing`, {
        method,
        headers: {
          Authorization: `Bearer ${auth}`,
          "X-Canvas-Instance": instance,
        },
      });
    assert.equal((await request("PUT", "d".repeat(64))).status, 401);
    assert.equal((await request("PUT", code, "")).status, 400);
    assert.equal((await request("PUT")).status, 502);
    assert.equal((await request("PUT", code, "e".repeat(64))).status, 409);
    const ready = await request("PUT");
    assert.equal(ready.status, 200);
    assert.equal(ready.headers.get("cache-control"), "no-store");
    const installation = await ready.json();
    assert.match(
      installation.origin,
      /^https:\/\/canvas-[a-f0-9]+\.example\.test$/,
    );
    assert.equal(installation.token, token);
    assert.equal(installation.frontend, frontend);
    assert.equal(record.proxied, true);
    assert.deepEqual(ingress, [
      {
        hostname: new URL(installation.origin).hostname,
        service: "http://remote-gateway:8090",
      },
      { service: "http_status:404" },
    ]);
    assert.deepEqual(await (await request("PUT")).json(), installation);
    assert.equal(creations, 1);
    assert.equal((await request("DELETE")).status, 502);
    assert.equal((await request("PUT")).status, 410);
    assert.deepEqual(await (await request("DELETE")).json(), { revoked: true });
    assert.deepEqual(await (await request("DELETE")).json(), { revoked: true });
    assert.equal(created, false);
    assert.equal(record, undefined);
    assert.equal((await request("PUT")).status, 410);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
