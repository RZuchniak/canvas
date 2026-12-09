# Managed remote sharing pilot

The operator runs Canvas on their own machine. A Canvas provisioning service creates a tunnel and assigns an HTTPS address on a domain managed by the pilot operator. The hosted frontend uses that address for live editing, uploads, and invites. Canvas stores boards, images, and permissions on the operator’s machine. The operator and their guests can use the pilot without creating a Cloudflare account or changing their router. The backend and connector must stay online for remote access.

## Installation wizard

Use a Canvas checkout with Node.js 22 or later and Docker with Compose. The pilot operator supplies a provisioning URL and a private enrollment code for the installation. Run the wizard from the host running Canvas.

```sh
node scripts/remote-sharing.mjs enable
```

Enter the provisioning URL and enrollment code when prompted. A distributor can set `CANVAS_REMOTE_SETUP_URL` to prefill the URL. The wizard starts Canvas if needed, creates the public address, and starts the connector. It checks the public instance identity, CORS, and a live WebSocket upgrade before reporting **Ready to share**.

1. Open the printed link to the hosted Canvas app. Confirm the prefilled backend address and set your display name.
2. On a new installation, open **Connection settings → Advanced connection settings**, copy **Your identity**, and paste it into the terminal wizard to enroll the first administrator. Refresh the hosted frontend after enrollment.
3. Create a workspace and board, then make an editor invitation in the board’s sharing dialog. A guest opens the invitation in their browser and confirms the connection to the self-hosted backend.

The pilot starts with Canvas’s server-issued browser identities. Existing browser identities are scoped to the frontend origin. On an existing installation, signing in to the shared frontend with a fresh browser identity does not transfer existing board ownership. Cross-origin OIDC and identity migration are outside this pilot. The `enable` command can resume an interrupted setup against the same database and enrollment code.

```sh
node scripts/remote-sharing.mjs status
node scripts/remote-sharing.mjs disable
```

`disable` stops the local connector, revokes the public address, and removes the local connector credentials. The local Canvas stack and board data stay available. If the provisioning service is temporarily unavailable, run `disable` again to finish revocation. Re-enabling after successful revocation requires a new enrollment code and creates a new address. Preserve `work/remote-sharing` privately if moving an active installation to another host. Use the same Canvas instance backup with signing keys and never run both connectors concurrently against independent database copies.

## Operating the provisioning service

Prepare a hosted copy of Canvas’s built frontend, a Cloudflare-managed DNS zone for the assigned installation addresses, and an HTTPS endpoint for the provisioning service. Keep the managed zone free of cache rules that override the gateway’s `Cache-Control: private, no-store`. The local tunnel gateway exposes the Canvas browser APIs, and the existing gateway screens out database control routes. Board and asset access continue to require Canvas permissions.

Run a single provisioning service process with a private persistent state directory. Give its Cloudflare API token permission to edit tunnels in the selected account and DNS in the selected zone. Keep the API token on that server. Give each pilot installation its own enrollment code and send the code through a private channel. The code authorizes both setup and revocation for that installation.

```sh
export CANVAS_REMOTE_SERVICE_STATE=/var/lib/canvas-remote-sharing
export CANVAS_REMOTE_DOMAIN=connect.example.org
export CANVAS_REMOTE_FRONTEND=https://app.example.org
# Set CANVAS_CF_ACCOUNT_ID, CANVAS_CF_ZONE_ID, and CANVAS_CF_API_TOKEN via your service manager.
node scripts/remote-sharing-service.mjs serve
```

Use the assigned address domain from the DNS zone identified by `CANVAS_CF_ZONE_ID`. Use a zone or certificate configuration that covers hosts beneath `CANVAS_REMOTE_DOMAIN`. The process listens on `127.0.0.1:8095` by default. Put `/v1/remote-sharing` behind the provisioning service’s HTTPS reverse proxy. Preserve `Authorization` and `X-Canvas-Instance` and redact enrollment credentials from request logs. Only the provisioner stores the Cloudflare account API token. The connector receives its own tunnel token through a private local file.

Issue a code on the service host with the same state directory environment.

```sh
node scripts/remote-sharing-service.mjs issue-code
```

The provisioner records the instance ID and tunnel ID for each enrollment. Retrying after partial provisioning uses the same hostname. An operator can revoke an enrollment through the wizard’s `disable` action. Cloudflare relays live traffic and terminates HTTPS at its edge. [Cloudflare Tunnel setup](https://developers.cloudflare.com/tunnel/get-started/) · [Cloudflare proxy TLS](https://developers.cloudflare.com/dns/proxy-status/use-cases/#client-certificate-mtls-validation)

## Local verification

```sh
node --test scripts/remote-sharing.test.mjs
npm run build
node scripts/instance-lab.mjs --remote-sharing
```

The service test simulates Cloudflare responses, including a lost creation response and a partial revocation. The browser lab substitutes a disposable local HTTPS listener for the public tunnel edge and uses the remote gateway rules with real SpacetimeDB instances. A live pilot still needs a test on an actual Cloudflare tunnel from a second network, including a connector restart and revocation.
