# Canvas

A self-hosted collaborative whiteboard preview built with React, Excalidraw 0.18.1, a Rust SpacetimeDB 2.12.0 module, and a Rust Axum companion. Boards and permissions are authoritative on the server. Image bytes stay in a local filesystem volume. No cloud account or paid service is required.

The working flows include private boards, workspaces and named member invitations, object editing with field-aware conflicts and own-action undo/redo, board grants and guest invitations, threaded comments, checkpoints, server-clock workshops, authenticated images, and versioned board archive import/export. Large scenes activate through hidden staged generations; immutable history/checkpoints archive to disk before pruning. Instance administrators control admission and resource limits and review the private reporting inbox. This is a working preview; the [product plan](docs/product-plan.md) describes the broader public-release goal. See the [remaining-work audit](docs/remaining-work.md) and [verification record](docs/verification.md) before relying on it for production workshops.

## Run locally on Windows

Use Node.js22+ (a portable installation is sufficient) and PowerShell7. The tool installer stores Rust, LLVM-MinGW and SpacetimeDB under this checkout's ignored `work/tools`; it does not change global PATH or install system services.

```powershell
pwsh -File scripts/setup.ps1 -InstallTools
npm ci
npm run build:all
npm run dev:stack
```

Open **http://127.0.0.1:5173**. Keep the terminal open; Ctrl+C stops the local processes. For a later session, run `npm run dev:stack` again. Database data, JWT signing keys, publisher credentials and image files remain in `work/`; preserve the entire directory when moving this development installation. If another stack already uses the database port, startup refuses to attach to it. A normal UI-only Vite session remains available as `npm run dev` when database/companion are already running.

`build:all` builds debug Rust WASM/companion, regenerates TypeScript bindings, bundles fonts locally, typechecks and builds the UI. Debug is intentional for the verified native Windows path. Release container builds use pinned Rust1.99.1 on Linux. Existing keys and publisher identity are reused, and publishing always uses `--delete-data=never`.

## Install an organization

On a Linux amd64 host with Docker Compose, point a hostname at the server, extract the versioned Canvas release, then run `./canvas start canvas.example.org`. The command loads the bundled images, starts Canvas, checks HTTPS and WebSockets, and prompts for the first administrator’s local credentials. [Packaged install and upgrades](docs/self-hosting.md#versioned-linux-package)

## Docker deployment from source

Install Docker Engine/Desktop with Compose v2 and Node22+ for the small setup helper:

```sh
npm run setup
docker compose up --build -d
```

Open **http://localhost:8080**. The setup helper creates `.env` with random credentials and preserves an existing file. The default uses loopback and invite-only admission. Follow the [first-administrator setup](docs/self-hosting.md) before creating boards. The native rehearsal passed public HTTPS and live board sharing. Keycloak sign-in passed over lab HTTPS, and a separate VPS fixture restored successfully on a different host. [Verification record](docs/verification.md)

The [managed remote sharing pilot](docs/remote-sharing.md) adds an opt-in setup wizard for sharing a self-hosted backend through a hosted frontend without port forwarding. The pilot operator provides the setup URL and a Canvas enrollment code.

Use the [independent shared frontend deployment](docs/self-hosting.md#run-the-shared-frontend-independently) to serve the frontend and Canvas accounts separately from organization board servers.

The [interview rehearsal](docs/interview-demo.md) covers the private VPS setup, Canvas accounts, AI starter boards, and a two-browser walkthrough.

## Print frames or save a PDF

Add frames around the material you want to share, then open **Board menu → Print frames / PDF**. Choose the frames and click **Prepare preview**, then **Print / Save PDF** to open your browser's print dialog. Each selected frame fits one landscape page, in board order. Images are embedded after authenticated loading; an image-loading failure blocks the preview so it can be retried. Viewers can export boards they can access. Prepare the preview again to include later edits.

## Check changes

```sh
npm test
npm run build
npm run test:integration
npm run test:browser
npm run test:recovery
```

Integration/browser tests require the local database, companion and Vite processes. Browser tests also require Playwright's Chromium installation. From a PowerShell session, `. ./scripts/env.ps1` exposes the local Rust tools; then run `cargo test --manifest-path companion/Cargo.toml`. The isolated native recovery rehearsal (`npm run test:recovery`) uses new ignored test data and alternate ports, retaining artifacts while leaving the development database untouched; see [scope and prerequisites](docs/self-hosting.md#isolated-native-recovery-rehearsal). Recovery validation tests use `python scripts/backup_test.py` (or `python3` on Linux).

## License

Canvas application code is AGPL-3.0-only. Excalidraw is MIT; the Rust module SDK is Apache-2.0 and the TypeScript SDK metadata declares ISC but its shipped notice contains BSL (see NOTICE). The **SpacetimeDB server uses BSL1.1 with a single-production-instance grant and a restriction on the defined Database Service**. The full dependency stack is not unrestricted open source. Read [NOTICE](NOTICE), [LICENSE](LICENSE), and the notices under [licenses](licenses/) before redistribution or changing deployment topology.
