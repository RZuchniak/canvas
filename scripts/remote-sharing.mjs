import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Writable } from "node:stream";
import {
  connectorTokenPattern,
  enrollmentPattern,
  httpsOrigin,
  readJson,
  setupPath,
  writePrivate,
} from "./remote-sharing-common.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const work = join(root, "work", "remote-sharing");
const statePath = join(work, "installation.json");
const tokenPath = join(work, "connector.env");

function compose(args, state) {
  const files = state
    ? ["-f", "compose.yaml", "-f", "deploy/compose.remote-sharing.yaml"]
    : [];
  const env = state
    ? {
        ...process.env,
        CANVAS_REMOTE_ORIGIN: state.origin,
        CANVAS_REMOTE_FRONTEND: state.frontend,
        CANVAS_REMOTE_INSTANCE_ID: state.instanceId,
      }
    : process.env;
  const result = spawnSync("docker", ["compose", ...files, ...args], {
    cwd: root,
    env,
    stdio: "inherit",
  });
  if (result.error?.code === "ENOENT")
    throw new Error(
      "Install Docker with the Compose plugin before running setup.",
    );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Docker Compose ${args[0]} failed.`);
}

function localDescriptor() {
  const output = execFileSync(
    "docker",
    [
      "compose",
      "exec",
      "-T",
      "web",
      "curl",
      "-fsS",
      "--max-time",
      "8",
      "http://127.0.0.1:8081/api/instance",
    ],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  const data = JSON.parse(output);
  if (data.protocol !== 1 || !enrollmentPattern.test(data.id))
    throw new Error("Canvas instance discovery failed.");
  return data.id;
}

async function provision(state, method) {
  const result = await fetch(`${state.setupUrl}${setupPath}`, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(75000),
    headers: {
      Authorization: `Bearer ${state.code}`,
      "X-Canvas-Instance": state.instanceId ?? "",
    },
  });
  const payload = await result.json().catch(() => null);
  if (result.status === 401 && !state.origin)
    await rm(statePath, { force: true });
  if (!result.ok)
    throw new Error(
      `Remote sharing setup returned HTTP ${result.status}${payload?.error ? `. ${payload.error}` : "."}`,
    );
  return payload;
}

function socketUpgrade(origin, frontend, instanceId) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(`${origin}/v1/database/${instanceId}/subscribe`, {
      timeout: 6000,
      headers: {
        Origin: frontend,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
        "Sec-WebSocket-Protocol": "v2.bsatn.spacetimedb",
      },
    });
    req.once("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode === 101);
    });
    req.once("response", (response) => {
      response.resume();
      resolve(false);
    });
    req.once("error", reject);
    req.once("timeout", () =>
      req.destroy(new Error("WebSocket check timed out.")),
    );
    req.end();
  });
}

export async function verifyPublic({ origin, frontend, instanceId }) {
  const crossOrigin = origin !== frontend;
  const options = {
    redirect: "error",
    signal: AbortSignal.timeout(6000),
    headers: { Origin: frontend },
  };
  const descriptor = await fetch(`${origin}/api/instance`, options);
  if (
    !descriptor.ok ||
    (crossOrigin &&
      descriptor.headers.get("access-control-allow-origin") !== frontend)
  )
    throw new Error(
      "The Canvas instance descriptor is unavailable from this frontend.",
    );
  const data = await descriptor.json();
  if (data.protocol !== 1 || data.id !== instanceId)
    throw new Error(
      "This public address does not point to the local Canvas instance.",
    );
  if (crossOrigin) {
    const preflight = await fetch(`${origin}/v1/identity/websocket-token`, {
      ...options,
      method: "OPTIONS",
      headers: {
        ...options.headers,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization",
      },
    });
    if (
      preflight.status !== 204 ||
      preflight.headers.get("access-control-allow-origin") !== frontend ||
      !preflight.headers
        .get("access-control-allow-headers")
        ?.toLowerCase()
        .includes("authorization")
    )
      throw new Error(
        "The instance rejects browser authentication requests from this frontend.",
      );
  }
  if (!(await socketUpgrade(origin, frontend, instanceId)))
    throw new Error(
      "The instance is reachable but the live editing WebSocket failed.",
    );
  return data;
}

async function waitForPublic(state) {
  const deadline = Date.now() + 90000;
  for (;;) {
    try {
      await verifyPublic(state);
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(2000);
    }
  }
}

async function questions() {
  if (!process.stdin.isTTY)
    throw new Error(
      "Run setup in a terminal to enter the Canvas pilot enrollment code.",
    );
  let hidden = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!hidden) process.stdout.write(chunk);
      callback();
    },
  });
  const prompt = createInterface({
    input: process.stdin,
    output,
    terminal: true,
  });
  try {
    const address =
      process.env.CANVAS_REMOTE_SETUP_URL ||
      (await prompt.question("Canvas setup service URL: "));
    const setupUrl = httpsOrigin(address.trim(), true);
    process.stdout.write("Canvas enrollment code: ");
    hidden = true;
    const code = (await prompt.question("")).trim();
    process.stdout.write("\n");
    if (!enrollmentPattern.test(code))
      throw new Error("Enter the enrollment code issued by Canvas.");
    return { setupUrl, code };
  } finally {
    prompt.close();
  }
}

function printReady({ origin, frontend, instanceId }) {
  const url = new URL(frontend);
  url.hash = new URLSearchParams({
    connect: origin,
    id: instanceId,
  }).toString();
  console.log(
    `Ready to share. Open ${url} to connect, then create an editor invite from your board.`,
  );
}

async function enable() {
  let state = (await readJson(statePath)) ?? (await questions());
  if (!existsSync(join(root, ".env")))
    execFileSync(process.execPath, [join(root, "scripts", "setup.mjs")], {
      cwd: root,
      stdio: "inherit",
    });
  let instanceId;
  try {
    instanceId = localDescriptor();
  } catch {
    compose(["up", "--build", "-d", "--wait", "--wait-timeout", "300"]);
    instanceId = localDescriptor();
  }
  if (state.instanceId && state.instanceId !== instanceId)
    throw new Error(
      "The local database changed. Disable remote sharing before enrolling a replacement.",
    );
  state = { ...state, instanceId };
  await writePrivate(statePath, JSON.stringify(state));
  const { origin, frontend, token } = await provision(state, "PUT");
  if (typeof token !== "string" || !connectorTokenPattern.test(token))
    throw new Error("Invalid connector token from the setup service.");
  state = {
    ...state,
    origin: httpsOrigin(origin),
    frontend: httpsOrigin(frontend),
  };
  await writePrivate(statePath, JSON.stringify(state));
  await writePrivate(tokenPath, `TUNNEL_TOKEN=${token}\n`);
  compose(
    ["up", "-d", "--no-deps", "remote-gateway", "remote-connector"],
    state,
  );
  console.log(
    "Checking the public Canvas address and live editing connection…",
  );
  await waitForPublic(state);
  printReady(state);
  console.log(
    "For a first installation, open Connection settings, expand Advanced connection settings, and copy Your identity.",
  );
  if (process.stdin.isTTY) {
    const prompt = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      const id = (
        await prompt.question(
          "Identity to grant instance administrator access (Enter to skip): ",
        )
      ).trim();
      if (id) {
        if (!enrollmentPattern.test(id))
          throw new Error("Copy the 64-character identity shown in Canvas.");
        compose([
          "exec",
          "-T",
          "database",
          "/app/admin-account.sh",
          id,
          "admin",
        ]);
      }
    } finally {
      prompt.close();
    }
  }
}

async function disable() {
  const state = await readJson(statePath);
  if (!state) return console.log("Remote sharing is disabled.");
  if (state.origin && existsSync(tokenPath)) {
    compose(["stop", "remote-connector", "remote-gateway"], state);
    compose(["rm", "-f", "remote-connector", "remote-gateway"], state);
  }
  const response = await provision(state, "DELETE");
  if (response?.revoked !== true)
    throw new Error("The setup service did not confirm revocation.");
  await rm(tokenPath, { force: true });
  await rm(statePath, { force: true });
  console.log("Remote sharing is disabled. Canvas is still available locally.");
}

async function status() {
  const state = await readJson(statePath);
  if (!state) return console.log("Remote sharing is disabled.");
  if (!state.origin)
    throw new Error("Setup is incomplete. Run enable to continue.");
  await verifyPublic(state);
  printReady(state);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const command = process.argv[2];
  try {
    if (command === "enable") await enable();
    else if (command === "disable") await disable();
    else if (command === "status") await status();
    else
      console.log(
        "Usage: node scripts/remote-sharing.mjs enable|status|disable",
      );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
