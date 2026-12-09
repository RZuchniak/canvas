import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  connectorTokenPattern,
  enrollmentPattern,
  httpsOrigin,
  readJson,
  setupPath,
  writePrivate,
} from "./remote-sharing-common.mjs";

const digest = (code) => createHash("sha256").update(code).digest("hex");
const enrollmentFile = (dir, key) => join(dir, `${key}.json`);
const originService = "http://remote-gateway:8090";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const identifier = /^[a-f0-9]{32}$/;

export async function issueCode(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const code = randomBytes(32).toString("hex");
  await writeFile(enrollmentFile(dir, digest(code)), "{}\n", {
    flag: "wx",
    mode: 0o600,
  });
  return code;
}

export function cloudflare({ accountId, zoneId, apiToken, request = fetch }) {
  if (!identifier.test(accountId) || !identifier.test(zoneId) || !apiToken)
    throw new Error(
      "Set the Cloudflare account ID, zone ID, and API token on the provisioning service.",
    );
  const tunnels = `/accounts/${accountId}/cfd_tunnel`;
  const records = `/zones/${zoneId}/dns_records`;

  async function api(method, path, body, missingOk = false) {
    const response = await request(
      `https://api.cloudflare.com/client/v4${path}`,
      {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );
    if (missingOk && response.status === 404) return null;
    const data = await response.json();
    if (!response.ok || data.success !== true)
      throw new Error(
        `Cloudflare rejected ${method} ${path.split("?")[0]} (HTTP ${response.status}).`,
      );
    return data.result;
  }

  async function findTunnel(name) {
    const result = await api(
      "GET",
      `${tunnels}?${new URLSearchParams({ name, is_deleted: "false" })}`,
    );
    const matches = result.filter(
      (item) => item.name === name && !item.deleted_at,
    );
    if (matches.length > 1)
      throw new Error("Multiple Cloudflare tunnels match this installation.");
    if (matches.length && !uuid.test(matches[0].id))
      throw new Error("Cloudflare returned an invalid tunnel ID.");
    return matches[0]?.id;
  }

  async function findDns(hostname) {
    const result = await api(
      "GET",
      `${records}?${new URLSearchParams({ "name.exact": hostname })}`,
    );
    return result.filter((item) => item.name === hostname);
  }

  function ownedRecord(record, tunnelId) {
    return (
      identifier.test(record.id) &&
      record.type === "CNAME" &&
      record.content === `${tunnelId}.cfargotunnel.com`
    );
  }

  return {
    async ensureTunnel(name) {
      const found = await findTunnel(name);
      if (found) return found;
      const result = await api("POST", tunnels, {
        name,
        config_src: "cloudflare",
      });
      if (!uuid.test(result.id))
        throw new Error("Cloudflare returned an invalid tunnel ID.");
      return result.id;
    },
    async configure(tunnelId, hostname) {
      await api("PUT", `${tunnels}/${tunnelId}/configurations`, {
        config: {
          ingress: [
            { hostname, service: originService },
            { service: "http_status:404" },
          ],
        },
      });
      const existing = await findDns(hostname);
      if (!existing.length) {
        await api("POST", records, {
          type: "CNAME",
          name: hostname,
          content: `${tunnelId}.cfargotunnel.com`,
          proxied: true,
        });
      } else if (
        existing.length !== 1 ||
        !ownedRecord(existing[0], tunnelId) ||
        !existing[0].proxied
      ) {
        throw new Error(
          "The installation hostname is already in use or DNS proxying is disabled.",
        );
      }
      const token = await api("GET", `${tunnels}/${tunnelId}/token`);
      if (typeof token !== "string" || !connectorTokenPattern.test(token))
        throw new Error("Cloudflare returned an invalid connector token.");
      return token;
    },
    async revoke(name, hostname, tunnelId) {
      tunnelId ??= await findTunnel(name);
      if (!tunnelId) return;
      const existing = await findDns(hostname);
      for (const record of existing.filter((item) =>
        ownedRecord(item, tunnelId),
      ))
        await api("DELETE", `${records}/${record.id}`, undefined, true);
      await api(
        "DELETE",
        `${tunnels}/${tunnelId}/connections`,
        undefined,
        true,
      );
      await api("DELETE", `${tunnels}/${tunnelId}`, undefined, true);
    },
  };
}

export function provisioningServer({ directory, domain, frontend, provider }) {
  frontend = httpsOrigin(frontend);
  if (
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain) ||
    domain.length > 220
  )
    throw new Error(
      "Set a valid CANVAS_REMOTE_DOMAIN for the installation hostnames.",
    );
  const active = new Set();
  return createServer({ requestTimeout: 15000 }, async (request, response) => {
    const reply = (status, body) => {
      response.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(body));
    };
    if (request.url !== setupPath) return reply(404, { error: "Not found." });
    if (!["PUT", "DELETE"].includes(request.method))
      return reply(405, { error: "Method not allowed." });
    if (
      request.headers["transfer-encoding"] ||
      Number(request.headers["content-length"] ?? 0) !== 0
    )
      return reply(400, { error: "This request takes no body." });
    const authorization = request.headers.authorization ?? "";
    const code = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
    if (!enrollmentPattern.test(code))
      return reply(401, { error: "Invalid enrollment code." });
    const key = digest(code);
    if (active.has(key))
      return reply(409, { error: "Setup is already running. Retry shortly." });
    active.add(key);
    try {
      const path = enrollmentFile(directory, key);
      const saved = await readJson(path);
      if (!saved) return reply(401, { error: "Invalid enrollment code." });
      const name = `canvas-${key.slice(0, 24)}`;
      const hostname = `${name}.${domain}`;
      if (request.method === "DELETE") {
        if (saved.status !== "revoked") {
          await writePrivate(
            path,
            JSON.stringify({ ...saved, status: "revoking" }),
          );
          await provider.revoke(name, hostname, saved.tunnelId);
          await writePrivate(path, JSON.stringify({ status: "revoked" }));
        }
        return reply(200, { revoked: true });
      }
      if (saved.status)
        return reply(410, {
          error: "This enrollment was revoked. Request a new code.",
        });
      const instanceId = request.headers["x-canvas-instance"] ?? "";
      if (!enrollmentPattern.test(instanceId))
        return reply(400, { error: "Invalid Canvas instance ID." });
      if (saved.instanceId && saved.instanceId !== instanceId)
        return reply(409, {
          error: "This code is paired to another Canvas instance.",
        });
      if (!saved.instanceId)
        await writePrivate(path, JSON.stringify({ ...saved, instanceId }));
      const tunnelId = saved.tunnelId ?? (await provider.ensureTunnel(name));
      if (!saved.tunnelId)
        await writePrivate(path, JSON.stringify({ tunnelId, instanceId }));
      const token = await provider.configure(tunnelId, hostname);
      return reply(200, { origin: `https://${hostname}`, frontend, token });
    } catch (error) {
      console.error(
        `Remote sharing setup for ${key.slice(0, 12)}: ${error.message}`,
      );
      return reply(502, {
        error:
          "The provisioning service could not complete setup. Contact its operator or retry.",
      });
    } finally {
      active.delete(key);
    }
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const env = process.env;
    const directory = env.CANVAS_REMOTE_SERVICE_STATE;
    if (!directory)
      throw new Error(
        "Set CANVAS_REMOTE_SERVICE_STATE to a private persistent directory.",
      );
    if (process.argv[2] === "issue-code") {
      console.log(await issueCode(directory));
    } else if (process.argv[2] === "serve") {
      const server = provisioningServer({
        directory,
        domain: env.CANVAS_REMOTE_DOMAIN,
        frontend: env.CANVAS_REMOTE_FRONTEND,
        provider: cloudflare({
          accountId: env.CANVAS_CF_ACCOUNT_ID,
          zoneId: env.CANVAS_CF_ZONE_ID,
          apiToken: env.CANVAS_CF_API_TOKEN,
        }),
      });
      const port = Number(env.CANVAS_REMOTE_SERVICE_PORT ?? 8095);
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error("Set a valid service port.");
      server.listen(port, "127.0.0.1", () =>
        console.log(
          `Canvas remote sharing provisioner listening locally on port ${port}.`,
        ),
      );
    } else {
      throw new Error(
        "Usage: node scripts/remote-sharing-service.mjs serve|issue-code",
      );
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
