export interface OidcConfig {
  issuer: string;
  clientId: string;
  redirectUri?: string;
}
export interface RuntimeConfig {
  spacetimeUri: string;
  database: string;
  invitationEntry?: boolean;
  backendDownload?: boolean;
  oidc?: OidcConfig | null;
}
export interface AuthTarget {
  endpoint: string;
  database: string;
  instance?: { origin: string; id: string };
}
const storageKey = "canvas.oidc.flow";
const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
export async function startSignIn(config: OidcConfig, destination: AuthTarget) {
  const issuer = config.issuer.replace(/\/$/, "");
  const discovery = await fetch(
    `${issuer}/.well-known/openid-configuration`,
  ).then(checkJson);
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(24)));
  const nonce = base64url(crypto.getRandomValues(new Uint8Array(24)));
  const challenge = base64url(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ),
  );
  const redirectUri = config.redirectUri || `${location.origin}/`;
  sessionStorage.setItem(
    storageKey,
    JSON.stringify({
      verifier,
      state,
      nonce,
      issuer,
      clientId: config.clientId,
      redirectUri,
      createdAt: Date.now(),
      returnTo: location.href,
      destination,
    }),
  );
  const target = new URL(discovery.authorization_endpoint);
  target.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid profile",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  location.assign(target);
}
async function checkJson(response: Response) {
  if (!response.ok)
    throw new Error(`Authentication provider returned ${response.status}`);
  return response.json();
}
export async function finishSignIn(): Promise<
  { token: string; destination: AuthTarget } | undefined
> {
  const query = new URLSearchParams(location.search);
  if (!query.has("code") && !query.has("error")) return;
  const raw = sessionStorage.getItem(storageKey);
  if (!raw)
    throw new Error("No matching sign-in attempt. Please start sign-in again.");
  const flow = JSON.parse(raw);
  sessionStorage.removeItem(storageKey);
  if (
    query.get("state") !== flow.state ||
    Date.now() - flow.createdAt > 600_000 ||
    !flow.destination
  )
    throw new Error("The sign-in attempt expired or could not be verified.");
  if (query.has("error"))
    throw new Error(query.get("error_description") || "Sign-in was declined.");
  const discovery = await fetch(
    `${flow.issuer}/.well-known/openid-configuration`,
  ).then(checkJson);
  const result = await fetch(discovery.token_endpoint, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: query.get("code")!,
      client_id: flow.clientId,
      redirect_uri: flow.redirectUri,
      code_verifier: flow.verifier,
    }),
  }).then(checkJson);
  if (typeof result.id_token !== "string")
    throw new Error("The identity provider did not return an ID token.");
  const part = result.id_token.split(".")[1];
  const claims = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
  if (claims.nonce !== flow.nonce || claims.iss !== flow.issuer)
    throw new Error("Unexpected identity response.");
  // SpacetimeDB validates the signed token and module validates issuer/audience.
  const returnTo = new URL(flow.returnTo);
  const previousHash = location.hash;
  history.replaceState(
    {},
    "",
    returnTo.origin === location.origin
      ? returnTo.pathname + returnTo.search + returnTo.hash
      : "/",
  );
  if (previousHash !== location.hash)
    window.dispatchEvent(new Event("hashchange"));
  return { token: result.id_token, destination: flow.destination };
}
