import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  scrypt,
  sign,
  timingSafeEqual,
} from "node:crypto";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

process.umask(0o077);
const root = "/api/organization-auth";
const publicOrigin = new URL(process.env.CANVAS_PUBLIC_URL).origin;
const issuer = `${publicOrigin}${root}`;
const clients = new Map([["canvas", `${publicOrigin}/`]]);
if (
  process.env.CANVAS_FRONTEND_ORIGIN &&
  process.env.CANVAS_FRONTEND_ORIGIN !== "disabled" &&
  process.env.CANVAS_SHARED_OIDC_CLIENT_ID
) {
  if (process.env.CANVAS_SHARED_OIDC_CLIENT_ID === "canvas")
    throw new Error("Choose a distinct client ID for the shared frontend");
  clients.set(
    process.env.CANVAS_SHARED_OIDC_CLIENT_ID,
    `${new URL(process.env.CANVAS_FRONTEND_ORIGIN).origin}/`,
  );
}
const db = new DatabaseSync(
  process.env.CANVAS_LOCAL_AUTH_DB || "/state/organization.sqlite",
);
db.exec(`PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS signing_key (id INTEGER PRIMARY KEY CHECK(id=1), pem TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS account (username TEXT PRIMARY KEY, subject TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, password TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS code (hash TEXT PRIMARY KEY, client TEXT NOT NULL, redirect TEXT NOT NULL, challenge TEXT NOT NULL, nonce TEXT NOT NULL, subject TEXT NOT NULL, expires INTEGER NOT NULL);`);
const derive = promisify(scrypt);
const passwordOptions = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 };
const passwordPrefix = "scrypt$";
const hash = (value) => createHash("sha256").update(value).digest("base64url");
const random = () => randomBytes(32).toString("base64url");
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const lookup = db.prepare("SELECT * FROM account WHERE username = ?");
const usernamePattern = /^[a-z0-9][a-z0-9_.-]{1,63}$/;
const opaque = /^[A-Za-z0-9_-]{32,128}$/;
const pem = () =>
  db.prepare("SELECT pem FROM signing_key WHERE id = 1").get()?.pem;
if (!pem()) {
  const { privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  db.prepare("INSERT OR IGNORE INTO signing_key VALUES (1, ?)").run(privateKey);
}
const privateKey = pem();
const jwk = {
  ...createPublicKey(privateKey).export({ format: "jwk" }),
  alg: "ES256",
  use: "sig",
};
jwk.kid = hash(JSON.stringify(jwk));

function token(subject, client, nonce) {
  const now = Math.floor(Date.now() / 1000);
  const audience = client === "canvas" ? client : [client, "canvas"];
  const payload = {
    iss: issuer,
    sub: subject,
    aud: audience,
    azp: client,
    iat: now,
    exp: now + 8 * 3600,
    nonce,
  };
  const message = `${encode({ alg: "ES256", kid: jwk.kid, typ: "JWT" })}.${encode(payload)}`;
  return `${message}.${sign("sha256", Buffer.from(message), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

async function credentials(username, password) {
  const user = lookup.get(username);
  const legacy = user && !user.password.startsWith(passwordPrefix);
  const actual = await derive(
    password,
    user?.salt ?? "canvas-invalid-user",
    64,
    legacy ? {} : passwordOptions,
  );
  if (
    !user ||
    !timingSafeEqual(
      actual,
      Buffer.from(user.password.replace(/^scrypt\$/, ""), "hex"),
    )
  )
    return null;
  if (legacy) {
    const upgraded = await derive(password, user.salt, 64, passwordOptions);
    db.prepare(
      "UPDATE account SET password = ? WHERE username = ? AND password = ?",
    ).run(passwordPrefix + upgraded.toString("hex"), username, user.password);
  }
  return user;
}

async function databaseIdentity(subject) {
  const endpoint =
    process.env.CANVAS_SPACETIME_INTERNAL_URI || "http://database:3000";
  const response = await fetch(`${endpoint}/v1/identity/websocket-token`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token(subject, "canvas", "provisioning")}`,
    },
    signal: AbortSignal.timeout(12000),
    redirect: "error",
  });
  if (!response.ok)
    throw new Error(
      `SpacetimeDB could not verify local sign-in (HTTP ${response.status})`,
    );
  const jwt = (await response.json()).token;
  const claims = JSON.parse(
    Buffer.from(jwt.split(".")[1], "base64url").toString(),
  );
  const identity = String(claims.hex_identity).replace(/^0x/, "");
  if (!/^[a-f0-9]{64}$/.test(identity))
    throw new Error("SpacetimeDB did not return a stable identity");
  return identity;
}

async function provision(command, username) {
  if (!usernamePattern.test(username ?? ""))
    throw new Error(
      "Use 2–64 lowercase letters, digits, dots, underscores or dashes for the username",
    );
  let password = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    password += chunk;
    if (Buffer.byteLength(password) > 1024)
      throw new Error("Password is too long");
  }
  password = password.replace(/\r?\n$/, "");
  if (password.length < 12 || password.length > 256)
    throw new Error("Use a password of 12–256 characters");
  const existing = lookup.get(username);
  if (command === "reset" && !existing)
    throw new Error("The organization account does not exist");
  const subject = existing?.subject ?? randomUUID();
  if (existing && command === "create") {
    if (!(await credentials(username, password)))
      throw new Error("Use the existing account password to finish enrollment");
  } else {
    const salt = random();
    const digest =
      passwordPrefix +
      (await derive(password, salt, 64, passwordOptions)).toString("hex");
    if (existing)
      db.prepare(
        "UPDATE account SET salt = ?, password = ? WHERE username = ?",
      ).run(salt, digest, username);
    else
      db.prepare("INSERT INTO account VALUES (?, ?, ?, ?)").run(
        username,
        subject,
        salt,
        digest,
      );
  }
  return databaseIdentity(subject);
}

async function form(request) {
  if (
    !request.headers["content-type"]?.startsWith(
      "application/x-www-form-urlencoded",
    )
  )
    throw new Error("Expected a form submission");
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > 8192) throw new Error("Form is too large");
  }
  return new URLSearchParams(body);
}

const escape = (value) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
function authorization(query) {
  return (
    query.get("response_type") === "code" &&
    query.get("scope")?.split(" ").includes("openid") &&
    clients.get(query.get("client_id")) === query.get("redirect_uri") &&
    query.get("code_challenge_method") === "S256" &&
    ["state", "nonce", "code_challenge"].every((key) =>
      opaque.test(query.get(key) ?? ""),
    )
  );
}
function loginPage(query, failed) {
  const fields = [
    "client_id",
    "redirect_uri",
    "response_type",
    "scope",
    "state",
    "nonce",
    "code_challenge",
    "code_challenge_method",
  ];
  const preserved = fields
    .map(
      (key) =>
        `<input type="hidden" name="${key}" value="${escape(query.get(key))}">`,
    )
    .join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in to Canvas</title>
  <style>body{margin:0;background:#f7f8fc;color:#27334a;font:16px/1.5 system-ui;display:grid;place-items:center;min-height:100vh}main{width:min(24rem,calc(100% - 4rem));background:white;padding:1.5rem;border:1px solid #dce1ea;border-radius:12px}label,input{display:block}label{margin-top:1rem}input,button{font:inherit;border:1px solid #8591a9;border-radius:6px;padding:.65rem;box-sizing:border-box;width:100%}button{margin-top:1.25rem;background:#3654d7;color:white;border:0}p{color:#9c2937}</style>
  <main><h1>Sign in to Canvas</h1>${failed ? '<p role="alert">Check your username and password.</p>' : ""}<form method="post" action="${root}/authorize">${preserved}<label>Username<input required name="username" maxlength="64" autocomplete="username"></label><label>Password<input required type="password" name="password" maxlength="256" autocomplete="current-password"></label><button>Sign in</button></form></main></html>`;
}

function serve() {
  const headers = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  let windowStart = Date.now();
  let attempts = 0;
  let active = 0;
  const server = createServer(
    { requestTimeout: 15000 },
    async (request, response) => {
      const origin = request.headers.origin;
      const json = (status, result, cors = false) => {
        response.writeHead(status, {
          ...headers,
          "Content-Type": "application/json",
          Vary: "Origin",
          ...(cors && origin ? { "Access-Control-Allow-Origin": origin } : {}),
        });
        response.end(JSON.stringify(result));
      };
      const crossOrigin = [...clients.values()].some(
        (value) => new URL(value).origin === origin,
      );
      try {
        const url = new URL(request.url, publicOrigin);
        if (
          request.method === "GET" &&
          url.pathname === `${root}/.well-known/openid-configuration`
        )
          return json(
            200,
            {
              issuer,
              jwks_uri: `${issuer}/jwks`,
              authorization_endpoint: `${issuer}/authorize`,
              token_endpoint: `${issuer}/token`,
              response_types_supported: ["code"],
              subject_types_supported: ["public"],
              id_token_signing_alg_values_supported: ["ES256"],
              code_challenge_methods_supported: ["S256"],
              token_endpoint_auth_methods_supported: ["none"],
            },
            crossOrigin,
          );
        if (request.method === "GET" && url.pathname === `${root}/jwks`)
          return json(200, { keys: [jwk] });
        if (
          url.pathname === `${root}/authorize` &&
          ["GET", "POST"].includes(request.method)
        ) {
          if (request.method === "POST" && origin !== publicOrigin)
            return json(403, { error: "invalid_origin" });
          const query =
            request.method === "GET" ? url.searchParams : await form(request);
          if (!authorization(query))
            return json(400, { error: "invalid_request" });
          if (request.method === "POST") {
            const password = query.get("password") ?? "";
            if (
              password.length > 256 ||
              !(query.get("username") ?? "").match(usernamePattern)
            )
              return json(400, { error: "invalid_credentials" });
            if (Date.now() - windowStart > 60000) {
              windowStart = Date.now();
              attempts = 0;
            }
            if (active >= 4 || attempts >= 60)
              return json(429, { error: "try_again_later" });
            attempts++;
            active++;
            try {
              const user = await credentials(query.get("username"), password);
              if (user) {
                const code = random();
                db.prepare("DELETE FROM code WHERE expires < ?").run(
                  Date.now(),
                );
                db.prepare("INSERT INTO code VALUES (?, ?, ?, ?, ?, ?, ?)").run(
                  hash(code),
                  query.get("client_id"),
                  query.get("redirect_uri"),
                  query.get("code_challenge"),
                  query.get("nonce"),
                  user.subject,
                  Date.now() + 60000,
                );
                const target = new URL(query.get("redirect_uri"));
                target.searchParams.set("code", code);
                target.searchParams.set("state", query.get("state"));
                response.writeHead(303, { ...headers, Location: target.href });
                return response.end();
              }
            } finally {
              active--;
            }
          }
          const callback = new URL(query.get("redirect_uri")).origin;
          response.writeHead(200, {
            ...headers,
            "Content-Type": "text/html; charset=utf-8",
            "Referrer-Policy": "same-origin",
            "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${callback}; frame-ancestors 'none'; base-uri 'none'`,
          });
          return response.end(loginPage(query, request.method === "POST"));
        }
        if (request.method === "POST" && url.pathname === `${root}/token`) {
          if (origin && !crossOrigin)
            return json(403, { error: "invalid_origin" });
          const params = await form(request);
          const client = params.get("client_id");
          const verifier = params.get("code_verifier") ?? "";
          const code = params.get("code") ?? "";
          if (
            params.get("grant_type") !== "authorization_code" ||
            !clients.has(client) ||
            !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
            !opaque.test(code)
          )
            return json(400, { error: "invalid_grant" }, crossOrigin);
          const grant = db
            .prepare(
              "DELETE FROM code WHERE hash = ? AND client = ? AND redirect = ? AND challenge = ? AND expires >= ? RETURNING subject, nonce",
            )
            .get(
              hash(code),
              client,
              params.get("redirect_uri"),
              hash(verifier),
              Date.now(),
            );
          if (!grant) return json(400, { error: "invalid_grant" }, crossOrigin);
          return json(
            200,
            { id_token: token(grant.subject, client, grant.nonce) },
            crossOrigin,
          );
        }
        return json(404, { error: "not_found" });
      } catch (error) {
        if (!response.headersSent)
          json(
            error.code?.startsWith("SQLITE") ? 500 : 400,
            { error: "request_failed" },
            crossOrigin,
          );
        else response.end();
      }
    },
  );
  server.listen(
    Number(process.env.CANVAS_LOCAL_AUTH_PORT || 8097),
    process.env.CANVAS_LOCAL_AUTH_BIND || "0.0.0.0",
  );
  const shutDown = () => server.close(() => db.close());
  process.once("SIGTERM", shutDown);
  process.once("SIGINT", shutDown);
}

try {
  const [command, username] = process.argv.slice(2);
  if (command === "serve") serve();
  else if (command === "create" || command === "reset")
    console.log(await provision(command, username));
  else throw new Error("Use serve, create USERNAME, or reset USERNAME");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
