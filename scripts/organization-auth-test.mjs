import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

const [address, username, passwordFile] = process.argv.slice(2);
const origin = new URL(address).origin;
const password = (await readFile(passwordFile, "utf8")).trimEnd();
const route = `${origin}/api/organization-auth`;
const random = () => randomBytes(32).toString("base64url");
const fetchBounded = (url, options) =>
  fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
    ...options,
  });
const discovery = await (
  await fetchBounded(`${route}/.well-known/openid-configuration`)
).json();
assert.equal(discovery.issuer, route);
const verifier = random();
const query = new URLSearchParams({
  client_id: "canvas",
  redirect_uri: `${origin}/`,
  response_type: "code",
  scope: "openid",
  state: random(),
  nonce: random(),
  code_challenge_method: "S256",
  code_challenge: createHash("sha256").update(verifier).digest("base64url"),
});
const foreign = new URLSearchParams(query);
foreign.set("redirect_uri", "https://example.invalid/");
assert.equal(
  (await fetchBounded(`${discovery.authorization_endpoint}?${foreign}`)).status,
  400,
);
const form = new URLSearchParams(query);
form.set("username", username);
form.set("password", password);
const response = await fetchBounded(discovery.authorization_endpoint, {
  method: "POST",
  headers: { Origin: origin },
  body: form,
});
assert.equal(response.status, 303);
const callback = new URL(response.headers.get("location"));
assert.equal(callback.origin, origin);
assert.equal(callback.searchParams.get("state"), query.get("state"));
const code = callback.searchParams.get("code");
const exchange = (proof) =>
  fetchBounded(discovery.token_endpoint, {
    method: "POST",
    headers: { Origin: origin },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: "canvas",
      redirect_uri: `${origin}/`,
      code,
      code_verifier: proof,
    }),
  });
assert.equal((await exchange(random())).status, 400);
const authorized = await exchange(verifier);
assert.equal(authorized.status, 200);
const { id_token: token } = await authorized.json();
assert.equal((await exchange(verifier)).status, 400);
const claims = (jwt) =>
  JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
assert.equal(claims(token).nonce, query.get("nonce"));
const socket = await fetchBounded(`${origin}/v1/identity/websocket-token`, {
  method: "POST",
  headers: { Authorization: `Bearer ${token}` },
});
assert.equal(socket.status, 200);
assert.match(
  String(claims((await socket.json()).token).hex_identity),
  /^(0x)?[0-9a-f]{64}$/,
);
console.log(
  "PASS: local issuer › redirect allowlist, PKCE, one-time exchange, nonce, and SpacetimeDB token verification.",
);
