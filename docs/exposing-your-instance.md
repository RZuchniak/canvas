# Reaching your instance without opening ports

Canvas needs one browser-reachable HTTPS origin. Live editing runs over WebSockets to that origin, so any front door must pass WebSocket upgrades. Cloudflare Tunnel and Tailscale both do. This page covers when to use each and what Canvas needs from them.

**Status:** this is design guidance. We have not tested Canvas through either service. The existing public-HTTPS, WebSocket and restore checks used Caddy on a VPS ([verification record](verification.md)). Run the checklist at the end on a second network before you rely on either one.

## What Canvas needs

- Set `CANVAS_PUBLIC_URL` in `.env` to the exact `https://` address browsers will use. The companion hands this value to the frontend as the database address, so the client does not derive it from the page URL. If it is left at `http://localhost:8080`, remote browsers try to connect to themselves.
- Leave `CANVAS_BIND=127.0.0.1` and `CANVAS_HTTP_PORT=8080`, and point the tunnel at `http://localhost:8080`. The tunnel provides HTTPS, so leave `CANVAS_SITE` unset. Caddy then serves plain HTTP on that loopback port and you do not forward any router ports.
- If you use OIDC sign-in, set the issuer, redirect URI and audience values from [HTTPS and real accounts](self-hosting.md#https-and-real-accounts) to the same public hostname. The database container must be able to fetch the issuer's discovery and JWKS documents from that hostname. The default invite-only guest mode needs none of this.
- Moving a board to another instance requires that instance to have an `https://` address.

## Cloudflare Tunnel (public address)

`cloudflared` on the server opens an outbound connection to Cloudflare. Cloudflare serves your hostname over HTTPS and relays requests, including WebSockets, to the local port.

1. Add a domain to Cloudflare and create a named tunnel in Zero Trust (Networks → Tunnels), or run `cloudflared tunnel create`.
2. Add a public hostname such as `canvas.example.org` with service `http://localhost:8080`.
3. Set `CANVAS_PUBLIC_URL=https://canvas.example.org`, then restart: `docker compose up -d`.

Notes:

- Anyone with the URL can reach the sign-in and invitation pages. Board access still depends on Canvas permissions, and you can add Cloudflare Access in front for a second gate.
- `cloudflared tunnel --url http://localhost:8080` (a quick tunnel) needs no account but gives a random address that changes on restart. Use it for trials only, and update `CANVAS_PUBLIC_URL` each time.
- Cloudflare can close long-lived connections when it deploys or restarts edge servers. The client reconnects and resumes, which is the case the reconnect tests cover.
- Cloudflare limits request body size by plan (100 MB on the free plan). Canvas caps uploads well below that.

The [managed remote sharing pilot](remote-sharing.md) automates this tunnel setup behind a hosted frontend.

## Tailscale (private to your tailnet)

Tailscale is a layer-3 WireGuard network, not a LAN emulation. Devices get `100.x.y.z` addresses and a MagicDNS name, and ordinary TCP, including WebSockets, works. Broadcast and mDNS discovery do not, and Canvas uses neither.

The catch is HTTPS. Over `http://100.x.y.z:8080` the browser has no secure context. A page served over HTTPS cannot open a plain `ws://` connection either. Use `tailscale serve` for a real certificate:

1. In the Tailscale admin console, enable MagicDNS and HTTPS certificates.
2. On the server: `tailscale serve --bg 8080`. It prints a URL such as `https://host.your-tailnet.ts.net`.
3. Set `CANVAS_PUBLIC_URL` to that URL, then restart: `docker compose up -d`.

Notes:

- Every person who connects needs Tailscale installed and access to the node, either as a tailnet member or through node sharing. Free-plan user limits apply.
- `tailscale funnel` exposes the same endpoint publicly. It has bandwidth limits, accepts only certain ports, and needs a Funnel ACL attribute.
- OIDC with the bundled Keycloak is harder here. The database container must resolve the `.ts.net` name, and Docker containers usually cannot. Use guest invitations, or an external issuer on a public address.

## Choosing

| Situation | Use |
| --- | --- |
| Invite guests from anywhere with a link | Cloudflare Tunnel |
| Private team where everyone can install a client | Tailscale with `serve` |
| Public VPS with open ports 80 and 443 | Caddy ([HTTPS and real accounts](self-hosting.md#https-and-real-accounts)) |

## Acceptance checklist

Run this from a device on a different network than the server:

- [ ] `https://YOUR_ADDRESS/api/instance` returns JSON.
- [ ] A board opens, and an edit made in a second browser appears live without a refresh.
- [ ] Restart the tunnel or `tailscale serve` while a board is open. The client shows disconnected, then reconnects with no lost edit.
- [ ] An image upload and an invited guest's join link both work.
- [ ] Record the date, service and result in [verification.md](verification.md).
