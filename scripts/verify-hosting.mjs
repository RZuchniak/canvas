import { verifyPublic } from "./remote-sharing.mjs";
import { enrollmentPattern, httpsOrigin } from "./remote-sharing-common.mjs";

async function json(url) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok)
    throw new Error(
      `${new URL(url).pathname} returned HTTP ${response.status}.`,
    );
  return response.json();
}

try {
  const [address, instanceId, ui, ...extra] = process.argv.slice(2);
  if (!address || !enrollmentPattern.test(instanceId ?? "") || extra.length)
    throw new Error(
      "Usage: node scripts/verify-hosting.mjs INSTANCE_HTTPS_ORIGIN INSTANCE_ID [FRONTEND_HTTPS_ORIGIN]",
    );
  const origin = httpsOrigin(address);
  const frontend = ui ? httpsOrigin(ui) : origin;
  const { oidc } = await verifyPublic({ origin, frontend, instanceId });
  console.log(
    `Verified trusted HTTPS, Canvas instance ID, and live WebSocket at ${origin}.`,
  );
  if (frontend !== origin)
    console.log(`Verified browser API permissions for ${frontend}.`);
  if (oidc) {
    const issuer = URL.parse(oidc.issuer);
    if (
      !issuer ||
      issuer.protocol !== "https:" ||
      issuer.username ||
      issuer.password ||
      issuer.search ||
      issuer.hash ||
      oidc.redirectUri !== `${frontend}/`
    )
      throw new Error(
        "The instance advertises incompatible HTTPS sign-in settings.",
      );
    const metadata = await json(
      `${issuer.href.replace(/\/$/, "")}/.well-known/openid-configuration`,
    );
    if (
      metadata.issuer !== oidc.issuer ||
      URL.parse(metadata.jwks_uri)?.protocol !== "https:"
    )
      throw new Error(
        "The OIDC discovery document does not match the configured issuer.",
      );
    const jwks = await json(metadata.jwks_uri);
    if (!Array.isArray(jwks.keys) || !jwks.keys.length)
      throw new Error("The OIDC issuer returned no signing keys.");
    console.log(
      "Verified the OIDC issuer, redirect URL, and public signing keys.",
    );
  }
} catch (error) {
  console.error(error.message);
  if (error.cause?.code) console.error(error.cause.code);
  process.exitCode = 1;
}
