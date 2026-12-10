# Host a workspace from your laptop

Run a Canvas board server on a Mac, Windows or Linux laptop and give it a temporary public HTTPS address, with no router changes and no domain. By default the hosted app at <https://canvas.robertzuchniak.com> is the interface and your laptop is only the server behind it; `--standalone` makes the laptop serve its own app instead. This is for trials and demos. The address changes whenever the tunnel restarts, and your boards live on the laptop.

**Status:** the script's own logic (address parsing, `.env` handling, option handling, the order of Docker commands, identity validation) is checked against stand-in `docker`, `cloudflared` and `curl` commands. The `--standalone` mode was run once on a Mac with real Docker and a Cloudflare quick tunnel, and a guest edited a board through it. The default mode, where the hosted app connects to the laptop, needs a dress rehearsal on real hardware. [Reaching your instance without opening ports](exposing-your-instance.md) says the same about tunnels in general. Do the dress rehearsal below on the machine and network you will use.

## What you need

- Docker Desktop (Compose v2) running.
- `cloudflared`. On macOS: `brew install cloudflared`. A quick tunnel needs no Cloudflare account.
- A checkout of this repository.

## Before the day: build once

The first build compiles the Rust module and the companion inside Docker. It is slow on a laptop and I have no measured time for Apple silicon, so assume tens of minutes and do it at home on a good connection.

```sh
scripts/host-on-laptop.sh --prepare
```

Keep the images. Do not run `docker system prune` afterwards.

This is the precompile step. After it, `scripts/host-on-laptop.sh` starts from the cached images with `docker compose up -d --no-build` and takes seconds. Docker caches each build layer, so changes to the frontend (`src/`) only rebuild the frontend, but any change under `companion/`, `spacetimedb/`, `crates/` or `contracts/` recompiles Rust. Do not `git pull` changes to those folders after preparing. The module is built for WebAssembly, so only the companion binary is specific to the Mac's CPU.

There are no published multi-architecture images yet. Building and pushing them from CI to a registry is the proper fix and would remove the compile for everyone. Release packages built with `scripts/package-release.sh` hold Linux amd64 images only, so on an Apple silicon Mac they would run under emulation, which we have not tried.

## Start it

```sh
scripts/host-on-laptop.sh
```

The script:

1. Opens a Cloudflare quick tunnel to `http://localhost:8080` and reads its `https://….trycloudflare.com` address.
2. Writes that address into `.env` as `CANVAS_PUBLIC_URL`, and the hosted app's address as `CANVAS_FRONTEND_ORIGIN` (creating `.env` with random passwords the first time), then starts the stack from the cached images, or builds them if they are missing.
3. Waits until the public address answers `/api/instance`, then prints the server address and the app to open.
4. Offers to make you the administrator (see below), and keeps the Mac awake with `caffeinate` while it runs.

Options:

- `--standalone` serves the app from the tunnel address too, so the address alone is enough for everyone. Use it as the fallback if the hosted app is unreachable.
- `--frontend https://app.example.org` uses a different hosted app. It must be an `https` origin. You can also set `CANVAS_LAPTOP_FRONTEND`.

In the default mode the tunnel address shows only a short "Canvas board server" page, and the app comes from the hosted frontend. Guests open invitation links made there.

## Become the administrator (first run on a new volume)

An invite-only server cannot create boards until someone is enrolled as administrator.

1. Open the hosted app (`https://canvas.robertzuchniak.com`). In the workspace menu, or on the first screen, choose **Connect to your own server** and enter the server address the script printed.
2. You connect, but have no access yet, so you see the empty dashboard. Copy **Your identity** (64 hex characters) from the notice, or from **Profile and settings → Server**, and paste it into the script's prompt. It runs `docker compose exec -T database /app/admin-account.sh IDENTITY admin`.
3. Refresh the page. You can now create boards and use **Share**.

With `--standalone`, open the printed address with `?mode=shared` instead and copy the identity from the same place.

Your identity belongs to that browser profile and that address. Keep using the same browser profile, and do not clear site data. A new tunnel address means a new server, so enroll again if the address changed.

If the hosted app says it could not reach the server, the server was probably started without allowing that app. Check that `CANVAS_FRONTEND_ORIGIN` in `.env` is the app's address, and run the script again, or use `--standalone`.

## Demo flow (about two minutes)

1. Show the dashboard's **Host a workspace** entry and say what it does.
2. Run the script, or have it already running. Open the hosted app and use **Connect to your own server** with the printed address.
3. Create a board, click **Share**, create an editor link, and open it on the phone.
4. Edit on the phone and watch the board update on the laptop.

## When it goes wrong

- **No address after 45 seconds.** The network may block Cloudflare's outbound tunnel connection. Switch to a phone hotspot and run the script again.
- **The address works locally but not for guests.** Re-run the script. It writes the current address and recreates the containers.
- **It will not start at all.** Fall back to the VPS instance and say it is the same stack, hosted on a server.

## Limits worth stating

- The address and any invitation links made on it stop working when the tunnel restarts.
- The laptop must stay awake, online and open to the tunnel for guests to reach it.
- Boards and the administrator identity live in Docker volumes on this laptop. Run `scripts/host-on-laptop.sh --stop` to stop everything. Your boards stay.
- Cloudflare terminates HTTPS and relays traffic, so it can see it. Use your own domain and a named tunnel if that matters.
