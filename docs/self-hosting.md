# Self-hosting Canvas

For a team installation, use the versioned Linux package below. One host runs SpacetimeDB 2.12.0 for board state and subscriptions, a Rust companion for the UI and private files, an archive worker, Caddy for HTTPS, and local organization sign-in. The module publish job exits after setup. Operators can also configure Keycloak with PostgreSQL or an existing OIDC provider. The shared Canvas account service is optional.

This is an initial implementation, not a certified production release. See the verification record below. SpacetimeDB's release license limits this deployment to one production instance; review the pinned release's license before redistribution or scaling.

## Versioned Linux package

Use an amd64 Linux host with Docker Engine and Compose v2 or later, Bash, `flock`, `curl`, OpenSSL, and `sha256sum`. Give the host a DNS name and allow inbound TCP 80 and 443. The packaged start command checks prerequisites, loads the bundled images locally and waits for HTTPS, live editing, and the organization sign-in endpoint. The database container must be able to reach the same HTTPS hostname to validate sign-in tokens. No host Node.js or Rust installation is needed for this path.

Extract a trusted `canvas-<version>-linux-amd64.tar.gz`, enter its directory, and run:

```sh
./canvas start canvas.example.org
```

### Same-LAN host

For a workshop on one private network, use Docker Compose 2.24.4 or later, assign the Linux host a stable private IPv4 address, and start the package with that exact address:

```sh
./canvas start --lan 192.168.1.20
```

This mode binds HTTPS port 8443 only to the supplied host IPv4 address and prints `https://192.168.1.20:8443/?mode=shared`. It does not publish HTTP or scan the network to discover an address. Allow inbound TCP 8443 on the LAN. Keep the address stable; the URL is part of sign-in identity. Caddy creates a private local certificate authority and the command exports its root certificate to `work/canvas-lan-root.crt`. Copy that certificate to each participating client over a trusted channel and install it as a trusted root CA in that device's OS/browser certificate store, then open the printed URL. This is required for browser secure-context features such as Web Crypto. Protect the CA key inside the Docker volume and the exported root certificate from replacement. Anyone able to issue certificates from that CA can impersonate the Canvas host to clients that trust it. This is a private-network setup, not a public DNS deployment.

The LAN mode is available for a new package install. Use the same directory and address when restarting with `./canvas start --lan 192.168.1.20`. Packaged upgrades of LAN installations are not supported yet; keep a verified backup and do not run `./canvas upgrade` on one.

Choose the first administrator’s username and password when prompted. Then open `https://canvas.example.org/?mode=shared` and select **Sign in with your team account**. Normal guest links still work. The local accounts and token signing key belong to the organization. The standard package starts without Keycloak or the shared Canvas account service.

Run `./canvas start` again from the same installation to start stopped services. Use `./canvas user-add USERNAME` to provision another member and `./canvas password-reset USERNAME` to change a password through the operator shell. A reset takes effect for subsequent password sign-ins. Existing signed credentials can remain usable until expiry, and the current database connection can remain open. Use the instance’s block controls to remove board access immediately. Keep the hostname stable because SpacetimeDB uses the full issuer URL in account identities.

For unattended first setup, set `CANVAS_ADMIN_USERNAME` to the desired username and `CANVAS_ADMIN_PASSWORD_FILE` to an absolute path to a private file containing the desired password. The command reads the password through standard input inside the organization container. It reuses the account identity if an enrollment attempt needs to be repeated.

```sh
CANVAS_ADMIN_USERNAME=admin CANVAS_ADMIN_PASSWORD_FILE=/private/canvas-password ./canvas start canvas.example.org
```

Use an existing private password file; keep its contents out of commands and logs. The package includes root `AGENTS.md` with this operator workflow for a coding agent. Supply the agent with the trusted local unpacked package, hostname, username and password-file path. `./canvas --help` prints the commands without contacting Docker. Unattended first setup checks for credentials before starting services. If Docker is stopped or the current operator cannot access its daemon, startup reports that prerequisite before loading images. Do not rerun installation from a new directory to fix an existing instance.

Build a release from a trusted checkout with `bash scripts/package-release.sh 0.1.1`. The command builds the matching runtime and frontend images, produces the archive under `work/`, and prints its SHA-256 digest. Save that output separately if distributing the archive. The package includes the SpacetimeDB 2.12.0 runtime and the compiled Canvas module. The data-plane API, reducers and subscriptions remain in SpacetimeDB.

### Offer a package from the Canvas frontend

After verifying the release checksum, place the archive at `downloads/canvas-linux-amd64.tar.gz` under the public frontend’s static root. For the independent Compose frontend, put the file at `work/downloads/canvas-linux-amd64.tar.gz` on the Docker host or set `CANVAS_SHARED_DOWNLOADS_DIR` to the directory containing it. The homepage’s **Download and host Canvas** guide shows the download when the file is present. Keep the archive outside Git and stage it again with each new static deployment.

### Upgrade a packaged organization

Install Python 3.10 or later on the host. Unpack the next release into a new directory. From the **original installation directory**, run:

```sh
./canvas upgrade /srv/canvas/canvas-0.1.2
```

The command stops writes, creates and verifies a backup, and restores it into new volumes. It starts the new release against those volumes and checks the original instance ID, HTTPS, and WebSocket before switching the installation’s active release. A failing candidate leaves the original volumes available and the command resumes the previous services. Keep operating the installation from the original directory. Schedule downtime and have space for the pre-upgrade backup and both volume sets. `CANVAS_BACKUP_DIR` can name an existing private directory outside the installation for upgrade backups.

The archive includes the local account database and its signing key alongside board state. Treat it as private and keep a separate off-host copy. An existing source or native deployment with browser-issued identities keeps its current authentication configuration. Moving those identities to local accounts requires a deliberate access migration.

## VPS quick start

Use a Linux VPS with Docker Engine, Compose, `curl` and `openssl`. Point a public DNS hostname at the VPS and allow inbound TCP 80 and 443. From a fresh Canvas checkout, run:

```sh
sh scripts/install.sh canvas.example.org
```

The installer generates private configuration, starts Compose with invite-only admission, and probes HTTPS and the live WebSocket handshake. It prints the setup URL and prompts for the identity shown in **Connection settings** so it can enroll the first administrator. A rerun preserves `.env` for the same address.

For a separately served Canvas frontend, add its exact origin:

```sh
sh scripts/install.sh canvas.example.org --frontend https://app.example.org
```

Open that frontend and choose **Connect to an instance** to open the setup guide. Select **I have a server address**, enter `https://canvas.example.org`, and click **Connect**. Create a workspace or board and share an invitation. The invite identifies the backend and asks the recipient to confirm before connecting. The backend serves board data and private images directly to the browser. Caddy grants the configured frontend cross-origin access to the browser API and the live socket. Canvas still checks each caller’s permissions on the backend.

The default installer builds from this checkout. For a registry that already contains matching versioned `*-database` and `*-web` images, add `--images registry.example.org/team/canvas`. It pulls the pair using the `CANVAS_VERSION` tag. Both paths use the same Compose configuration. The included frontend at the backend address also works for the operator.

After deployment, run this read-only check on another network using Node 24. Copy the 64-character database instance ID from `/api/instance` on the known deployment.

```sh
node scripts/verify-hosting.mjs https://canvas.example.org INSTANCE_ID
# Add the frontend origin when the UI is served elsewhere:
node scripts/verify-hosting.mjs https://canvas.example.org INSTANCE_ID https://app.example.org
```

It checks trusted HTTPS, the instance ID, browser API permissions for a separate frontend, the live WebSocket handshake, and OIDC discovery when configured. Then rehearse a real sign-in and invitation from both networks. [Interview acceptance steps](interview-demo.md#public-rehearsal-acceptance)

## Shared frontend account login

The quick start uses server-issued browser identities. For a separately served frontend and OIDC, follow the provider configuration below. Register a public PKCE client for the shared frontend with its exact root callback URL and web origin. Set `CANVAS_SHARED_OIDC_CLIENT_ID` to that client ID, and configure it to issue the audience trusted by this Canvas instance. Keep the local frontend’s callback registered on its own client. The shared frontend validates its callback destination and discovers the backend identity again before using the returned token.

## Share a board or the organization

- On a board you own, choose **Share** and create a viewer, commenter, or editor link. That link applies to that board.
- On the dashboard, an instance administrator can choose **Share organization** to issue a single-use invitation. The recipient gets view access to every active board on the instance, including private workspace boards and boards created later. The invitation expires if unused. **Remove access** in the sharing dialog revokes the recipient’s organization access after redemption. Direct board access and workspace membership follow their own grants.
- Recipients can open a link directly or paste it into **Use an invitation link** on the landing screen. The confirmation shows which server they’re joining. Organization invitations require an identity from the issuer configured on that server.

## Close the workshop

During a vote, each participant sees their own dots. Once the facilitator ends the round, the board shows totals by object. The organization’s database operator has administrative access to stored ballots.

Select the board notes you want to carry forward, open **Workshop**, then choose **Workshop recap**. Review or edit the selected notes and current action items before copying the recap. The included link opens the same board for recipients who already have access. Use **Share** to grant access separately.

## Optional Canvas accounts and AI starter boards

The shared frontend can use the [Canvas account service](canvas-account-service.md) for sign-in, saved backend addresses, and AI starter boards. Setup and inference credentials belong to the Canvas operator. A user’s backend stores their boards and enforces board permissions using its own identity system.

## Run the shared frontend independently

`compose.shared.yaml` serves the frontend and optional product features through a separate Compose project. It has its own gateway and account volume. Each organization runs the regular `compose.yaml` on its own host or in a separate project. The browser sends board operations directly to the organization’s address.

From a Canvas checkout on a Linux Docker host, create a private account environment file and start the shared project.

```sh
(umask 077; set -C; printf 'CANVAS_CONTROL_SIGNUP_CODE=%s\n' "$(openssl rand -hex 24)" > .env.canvas-accounts)
docker compose -f compose.shared.yaml up --build -d --wait
```

The default frontend listens on `http://127.0.0.1:8090`. For public HTTPS, point a DNS hostname at the host and allow inbound TCP 80 and 443. Set `CANVAS_SHARED_SITE` to the hostname and set `CANVAS_SHARED_BIND=0.0.0.0`, `CANVAS_SHARED_HTTP_PORT=80`, and `CANVAS_SHARED_HTTPS_PORT=443` in the Compose environment. Set each organization’s `CANVAS_FRONTEND_ORIGIN` to the exact public frontend origin, for example `https://app.example.org`. The organization must also expose its own reachable HTTPS address. Run `sh scripts/install.sh canvas.example.org --frontend https://app.example.org` on a new organization host.

Only the account container receives `.env.canvas-accounts`. It can hold the optional Workers AI credentials described in the [account service guide](canvas-account-service.md#run-the-account-service). The gateway reaches the account API through the shared project’s Docker network. The account port and the organization’s database administration ports remain internal to their respective deployments.

Back up the shared project’s `accounts` volume and account configuration separately from organization state. Stop the account service before copying the SQLite volume, or use SQLite’s online backup API. A restart of the account service leaves the static frontend and organization connections running. An organization outage affects its own boards. The account service can still sign users in and return saved addresses.

## Deployment decisions

| Decision | Why | Cost and review point |
| --- | --- | --- |
| Keep boards, grants, edits, and history on the organization instance | One server decides which identity can see or modify each board. The same transaction commits the edit, receipt, and history. | Each instance needs upgrades, monitoring, and tested restores. Revisit the operating model if teams need managed hosting. |
| Connect browsers directly to an instance | The shared service avoids relaying every edit and asset. Operators can use the application served by their instance as well. | Every connected instance needs reachable HTTPS and an allowed frontend origin. Operators also trust the JavaScript served by any frontend they allow. Rehearse setup, revoke, and restore on a second host before expanding the pilot. |
| Keep Canvas accounts separate from board identities | Saving an instance address or buying inference cannot grant board access. The board server chooses whom to trust. | Signing in to Canvas on a new device restores the address list. Users still need an instance invitation or an identity provider the instance trusts. Verify OIDC and account recovery before offering persistent team access across devices. |
| Deploy the frontend and account service independently of board servers | Each can be upgraded and restored without copying another organization’s data. One host can run separate services and volumes. | There are more endpoints and health checks to operate. A host failure still affects every service it runs. Split hosts when availability or operational ownership warrants it. |
| Use SQLite for the account directory and credit ledger | One process can commit account and credit changes atomically with minimal infrastructure. | This deployment runs one account service against the volume. Move to a client-server database if measurements justify multiple account-service replicas or require a different recovery target. |

## Local installation

Install Docker Engine/Desktop with Compose v2, Node.js 22+ for the setup helper, Git, and Python 3.10+ for recovery tools. Linux containers are required. Build dependencies (Node and Rust) run inside Docker; do not install them globally for the Compose path. Allow ample disk for image builds and retained history. The product plan's 4 CPU / 8 GiB reference machine is a proposed benchmark, not a measured supported capacity.

From the project root:

```sh
npm run setup
# The helper creates .env with two random passwords and preserves an existing configuration.
docker compose config --quiet
docker compose up --build -d
docker compose ps -a
curl --fail http://localhost:8080/api/health
```

Open http://localhost:8080. The default binds only to the loopback interface and enables invite-only admission. A browser receives a local server-issued identity; protect its saved bearer token as a credential. Browser data deletion loses that identity unless you saved its credential or use OIDC. Identity creation alone cannot create boards or workspaces on an invite-only instance. Complete the first-administrator step below.

The `publish` container is a one-shot job. It creates a persistent local publisher identity, publishes the compiled Rust WASM module, configures trusted enrollment issuer/audience, and exits. The web container starts only after this succeeds. Publishing uses `--delete-data=never`; incompatible upgrades fail instead of clearing the database. Only the internal Compose network can reach administrative APIs. Do not publish port 3000 or expose the database service directly.

## First administrator and workspace admission

1. Configure your chosen authentication mode first. For bundled OIDC, create your account in Keycloak as described below, then sign in to Canvas. For a loopback guest-only installation, keep the browser's identity credential safe.
2. Open **Connection settings → Advanced connection settings** and copy **Your identity**. From the installation's operator shell, run:

   ```sh
   docker compose exec -T database /app/admin-account.sh YOUR_64_HEX_IDENTITY admin
   ```

3. Refresh Canvas. Open **Manage workspaces and members**, create a workspace, then create a named member invitation. An optional account identity binds it to a particular account; otherwise the first signed-in recipient can redeem the single-use link. Links expire within 30 days and can be revoked before redemption. Send links privately. Account names alone are not verified identities.
4. Members select the workspace, create private boards and share them with named workspace members. Membership alone reveals no private board. Folder records persist when empty and can be renamed or removed. Removing a folder keeps its boards.

The same operator command accepts `member` to recover/admit an account or `blocked` to disable it. Blocking removes future board/workspace access and prevents invitation redemption. A workspace administrator can recover boards whose owner has left or been disabled; this is an administrative ownership operation and then permits that administrator to read the board. The founder can transfer workspace ownership to another member. Moving a board between workspaces clears its shares and revokes its guest invitations so owners must review sharing again.

Removing a workspace member deletes their member board grants and active editing state. It does not revoke a separate explicit guest invitation; revoke that guest link/grant in the board's sharing dialog as well. Rejoining never revives deleted member grants. Already delivered board data cannot be taken back.

`CANVAS_INVITE_ONLY=false` deliberately permits every identity from the configured trusted issuer to create personal boards/workspaces; it still grants no access to existing private boards. Native development starts in this open mode. Keep Compose's default `true` when admitting identities is necessary for voting budgets or resource control. Publisher credentials stay inside the database volume and operator shell; the web app has no bootstrap secret or public first-user claim endpoint.

Images are pinned by release tag; Cargo and npm lock files fix source dependency resolution. For a controlled release, record the resolved container digests in your release manifest and retain the matching images in your private registry or offline image archive. Version tags alone do not provide cryptographic supply-chain guarantees.

## HTTPS and real accounts

For other machines, use a DNS hostname reachable both from users' browsers and the database container. SpacetimeDB must fetch the OIDC issuer's discovery/JWKS documents. `localhost` inside a container refers to that container, so it is unsuitable as an OIDC issuer for a multi-container deployment. Run the default local guest configuration first, or configure a reachable HTTPS hostname for account login.

Set these values in `.env` for Caddy-managed public HTTPS:

```dotenv
CANVAS_BIND=0.0.0.0
CANVAS_HTTP_PORT=80
CANVAS_HTTPS_PORT=443
CANVAS_SITE=canvas.example.org
CANVAS_PUBLIC_URL=https://canvas.example.org
CANVAS_OIDC_ISSUER=https://canvas.example.org/auth/realms/canvas
CANVAS_OIDC_CLIENT_ID=canvas
CANVAS_OIDC_REDIRECT_URI=https://canvas.example.org/
CANVAS_AUTH_ISSUER=https://canvas.example.org/auth/realms/canvas
CANVAS_AUTH_AUDIENCE=canvas
```

Point DNS to the server's public IP and allow inbound TCP 80 and 443 in the host and cloud firewalls. On a public VPS, those rules are sufficient for Caddy's ingress. If the server sits behind a home router with a public IP, also forward those ports from the router to the server. Start the bundled provider:

```sh
docker compose --profile auth up --build -d
docker compose --profile auth ps -a
```

Visit `https://canvas.example.org/auth/admin/`, log in with `CANVAS_AUTH_ADMIN` (default `admin`) and your bootstrap password, select the **Canvas** realm, and create the first users. Give users an initial temporary password so they must choose their own. Self-registration is disabled. The imported `canvas` public OIDC client uses authorization code flow with S256 PKCE, a fixed application redirect URI, and a `canvas` audience. No password or client secret is sent to the companion. Set up your own SMTP/reset-password policy in Keycloak if desired.

The initial realm import substitutes `CANVAS_PUBLIC_URL`. Keycloak skips an already existing realm; later URL/client changes must also be made in its admin console. Remove the bootstrap password environment variable after creating permanent administrator credentials and restarting Keycloak. The example Compose file currently requires the variable for configuration validation, so retain a noncredential placeholder value when the bootstrap account is no longer needed.

Changing trusted issuer changes enrollment policy. Existing browser guest identities and OIDC identities are distinct: never assume names or email addresses make them the same user. Before changing authentication mode, grant the new OIDC identity access from the old board owner. Record the migration and take a backup. The application's enrollment configuration determines whether local guest profiles can be created alongside account login; verify this behavior before enabling invitations in account mode.

For an **existing provider**, omit `--profile auth`. Set `CANVAS_OIDC_ISSUER`, `CANVAS_AUTH_ISSUER`, `CANVAS_OIDC_CLIENT_ID`, `CANVAS_AUTH_AUDIENCE`, and the exact root redirect URI. Create a public OIDC client with authorization code + PKCE S256; disable implicit and direct password grants. Ensure the returned token has the configured audience. The provider needs standard discovery and JWKS endpoints reachable by the database. Caddy's `/auth/` route is only for the bundled provider and may be removed when using another issuer. Your external provider's storage/keys must be backed up separately.

## Storage and private images

Compose owns these persistent volumes (prefixed by the Compose project name):

| Volume | Contents |
| --- | --- |
| `database` | SpacetimeDB data/commit logs, local JWT signing keypair, publisher identity and CLI configuration |
| `assets` | Image bytes in random per-board paths |
| `archives` | Immutable checksummed history/checkpoint/generation files and storage-worker health marker |
| `archive-credentials` | Dedicated storage-worker identity; mounted only by the publisher and storage worker |
| `security-reports` | Private incoming vulnerability reports and administrator-managed status |
| `auth-db` | Bundled provider accounts, password hashes, sessions, realm signing keys/configuration |
| `proxy-data`, `proxy-config` | Caddy certificates, account keys, and configuration state |

`docker compose down` retains volumes. **`down --volumes` destroys them.** Keep `.env` private; it contains deployment passwords. Do not rotate local database signing keys casually: saved guest bearer tokens depend on them.

The companion accepts PNG, JPEG, GIF and WebP, validates file signatures and dimensions, rejects SVG/HTML, limits images to 40 megapixels and 10 MiB by default, and generates random asset IDs. Set `CANVAS_MAX_UPLOAD_BYTES` to change its byte limit and adjust Caddy's 11 MB request limit consistently. Images require owner/editor permission to upload and current board read permission to download. The companion forwards the caller's bearer to the caller-scoped `my_boards` view for every request; it never accepts an identity supplied by the browser. A registration reducer rechecks authorization after writing bytes. HTTP image responses are private/no-store with `nosniff` and a sandbox policy.

Bytes and metadata are separate commits. The companion reserves an upload on the server before writing bytes; reservations expire after 15 minutes. Completed bytes are synced before metadata registration. A rejected registration removes the file; an ambiguous timeout retains it because the reducer may already have committed. The storage worker scans for UUID-named regular files older than 24 hours in the dedicated asset volume. It keeps registered assets, fresh files and active reservations. Before deleting an orphan it commits a cleanup tombstone that prevents late registration or ID reuse. Registered but unused images remain retained, because saved checkpoints/history may still reference them. Do not use the asset volume for unrelated files. No raw images or portable ZIP archives live in the database.

## History, cold storage and resource limits

The `archive-worker` service uses its own identity, rather than the publisher credential. It can read one immutable pending archive job at a time, acknowledge verified disk storage and claim abandoned-upload cleanup. The web service has read-only archive storage and cannot read the worker's credential volume. Keep both volumes in backups. Missing worker credentials, a failing worker health check or growing pending-archive diagnostics require operator attention.

Retention freezes old history/checkpoints, writes archives to a temporary file, syncs file contents, renames and syncs the directory on Unix, reads back and verifies SHA-256, then acknowledges the exact checksum and size in the database. Only then can database payloads be pruned. Failed or ambiguous writes/acknowledgements preserve source rows; corrupt existing files fail closed. A staged checkpoint restore pins its source through completion/cancellation/expiry. Retired generations remain through a 24-hour recovery window and durable acknowledgement before bounded pruning. Cold checkpoint metadata stays available and restores by authenticated checksum-verified download into a new hidden generation. Archive bytes stay on disk; no automatic disk-history expiry is enabled.

Scene staging uses batches of at most 250 objects and 512 KiB, with complete reference/asset validation at activation. Existing readers keep the previous generation until the pointer switches atomically. Concurrent board changes or active editing leases reject activation. Unfinished staging appears under **History and checkpoints** for explicit activation when complete or cancellation. Cancelled/expired staging is collected in bounded batches; IDs remain tombstoned through the retry window. Portable-import assets and discussion/action metadata still use separate transactions; an interrupted import is moved to Trash where possible, and its original archive can be imported again.

An instance administrator opens **Manage workspaces and members → Instance resources** to refresh/download diagnostics and replace the JSON resource policy. Zero disables an optional quota; omitted fields reset to defaults. Board/account/workspace counts and per-identity asset budgets are operator limits, not subscription tiers. Default scene bounds are 5,000 live objects, 10,000 retained rows and 8 MiB; the configurable database-content budget defaults to 256 MiB. That budget counts scene/history/checkpoint/discussion/draft/action payload strings, including staged/retired content and pending archive payloads. It does **not** measure table/index overhead, process RSS, commit-log disk or filesystem capacity. Measure those separately on the deployment host. Configuring the content budget to zero disables its scan/enforcement.

Asset budgets count both registered assets and live reservations, including simultaneous reservations from other clients. Discussion and membership quotas commit atomically with their records. Invalid or over-budget transactions roll back rather than accepting partial changes. Lowering a quota keeps existing data; new mutations can remain blocked while above the database-content budget. Reads/exports and storage-worker pruning continue. Drain pending archives or raise the budget through administrator controls before resuming edits. A stalled archive worker intentionally retains database data rather than deleting it to satisfy a quota.

Revocation blocks subsequent requests and operations. It cannot remove bytes already delivered to an authorized browser.

## Consistent backup

The private HTTPS reporting form is served at `/security/report`; administrators review it in the instance resource controls. It stores reports locally, sends no email/external notification, and has explicit submission/storage limits. See [the security-reporting process](../SECURITY.md). Monitor this inbox and retain the `security-reports` volume with the installation. Backup format 3 requires it; restore still validates older format-1/2 backups, which predate this feature.

Use the supplied tool from the installation root, with an **existing running installation** and a new destination outside the source tree:

```sh
python3 scripts/backup.py /srv/backups/canvas-2026-10-18
python3 scripts/restore.py /srv/backups/canvas-2026-10-18 --verify-only
```

The script records running containers and pulls its tar helper before maintenance. It stops ingress, the companion and the archive worker, then sends `SIGINT` to the database and checks for a clean exit before copying volumes. It captures signing keys, publisher and archive worker identities, bundled IdP storage, assets, archives, security reports, Caddy keys, `.env`, source and lock files, and image IDs in a checksummed backup. It resumes the same containers afterward, which preserves operator settings stored in the database. A failed run leaves an incomplete directory that restore refuses.

Backup is an outage. Schedule it when writes may pause. Do not run another publisher, worker, direct database client, or `compose up` concurrently. No host application should mount/write the managed volumes outside this stack. Filesystem snapshots of a live data directory are not a substitute for this procedure.

Backups include credentials and account hashes. Restrict access, encrypt off-machine copies with your backup system, and retain matching images. Checksums detect corruption; they are not a signature against a malicious backup author. Only restore backups you trust.

## Restore and recovery drill

On a clean server, copy the backup's `source/` directory into your chosen installation location, including its `.env`. Verify its checksums, load the matching images recorded in the manifest, and choose a **new** Compose project name. Keep the old backend offline before bringing up the restored copy at the same address.

```sh
python3 scripts/restore.py /srv/backups/canvas-2026-10-18 --verify-only
python3 scripts/restore.py /srv/backups/canvas-2026-10-18 --project-name canvas-recovery
docker compose --project-name canvas-recovery up --no-build --pull never --no-deps -d --wait database
# Run these two commands if the backup included bundled OIDC:
# docker compose --project-name canvas-recovery --profile auth up --no-build --pull never --no-deps -d --wait auth-db
# docker compose --project-name canvas-recovery --profile auth up --no-build --pull never --no-deps -d --wait auth
docker compose --project-name canvas-recovery up --no-build --pull never --no-deps -d --wait web archive-worker proxy
docker compose --project-name canvas-recovery ps -a
```

`--no-deps` keeps the publisher stopped. The restored database loads the module and settings already in the backup. Run the publisher during a deliberate upgrade or configuration change.

Restore validates the full checksum list and archive member paths before contacting Docker. It refuses running services, nonempty target volumes, archive links/devices, and path traversal. Volume names come from the current Compose configuration, never from untrusted backup target names. It leaves services stopped after extraction for inspection. A failed partial extraction is not retried over partially restored data; choose another new project name. It never deletes existing data to make recovery succeed.

Before declaring a recovery successful, verify existing accounts, board ownership and grants, comments, snapshots, and image checksums. Connect two clients, edit and reconnect, and confirm revocation blocks board and asset reads. For a simultaneous lab, use a separate address and distinct credentials. Production OIDC redirect and issuer addresses must remain consistent or be deliberately migrated in both provider and app configuration.

## Isolated Compose recovery rehearsal

On a Docker test host with matching `canvas-database:0.1.0`, `canvas-web:0.1.0` and `caddy:2.10.2-alpine` images, run:

```sh
python3 scripts/compose_recovery.py /tmp/canvas-recovery-lab
```

The drill makes two uniquely named projects and uses a new private directory and loopback ports 3190 and 3191. It tests the actual backup and restore commands, puts the recovered backend on the same address, and verifies access, data, receipts and writes after cutover. It measures the time to a verified write and compares the restored receipts to acknowledgements recorded outside the database. To include a live browser, give the drill `--observer DIRECTORY` and run `node scripts/compose-recovery-browser.mjs DIRECTORY` with Playwright Chromium installed. Use a shared private directory if the observer runs from Windows and the Docker host is WSL.

The lab stops its services after the run and retains the backup, volumes, and `result.json`. The backup and optional observer directory contain synthetic credentials. See the [verification record](verification.md) for measured results and scope.

## Isolated native recovery rehearsal

Run `npm run test:recovery` after building the native artifacts. The script uses project-owned standalone/CLI/companion executables and the existing WASM artifact; it prints SKIP if these artifacts are absent. It never reads or copies the development installation's database, keys, publisher or assets. New synthetic data lives in `work/native-recovery-<timestamp>-<random>/`, with separate `original/`, `backup/` and `restored/` trees. Default test ports are 3100/3101; override `CANVAS_RECOVERY_DB_PORT` and `CANVAS_RECOVERY_ASSET_PORT` if needed. Occupied ports and normal development ports are refused.

The rehearsal creates guest identities, grants, an image, comment thread with a reply and resolution, checkpoints, disk archives and a synthetic private security report, waits for writes to finish, stops only its owned server/companion children and waits for exit before copying. It copies database files, signing keys, publisher/CLI and storage-worker credentials, assets, archives and the reporting inbox together, starts the restored tree without republishing and verifies identity, data, checksums and access controls. It also tests resource-policy races, upload cleanup, post-restore editing/checkpoint restore, administrator revocation and report status. On Windows, Node terminates native child processes; this is a stopped-copy/durable-replay test with no in-flight writes, not a claim of graceful POSIX service draining. It does not exercise `backup.py`, `restore.py`, Docker volumes, external OIDC or cross-version migrations.

Successful runs retain `result.json` with artifact hashes and checks; failures retain `failure.txt` and logs. Every run retains its directories for diagnosis. These synthetic backups still include bearer credentials and signing keys: keep them private and remove only explicitly chosen test directories after inspection. See [verification](verification.md) for the current source/artifact hashes and the actual tested run.

## Upgrades and rollback

1. Read the new release's schema/authentication notes. Stop workshop sessions and create/verify a backup with the old version.
2. Restore that backup into an isolated project using the exact old source. Verify the drill before applying the upgrade there.
3. Replace the isolated source with the proposed release, preserving its `.env`. Build and start the new database/publish job. `--delete-data=never` rejects destructive migrations. Never substitute `always` or `on-conflict` to bypass a failure.
4. Confirm the health endpoint, two-client edits, grants, images, OIDC login, and historical checkpoint access. Only then repeat the tested change on the production installation during maintenance: `docker compose stop proxy web`, `docker compose build`, `docker compose up -d --force-recreate publish web proxy` (include `--profile auth` when used).
5. If the update fails, keep ingress stopped. For rollback restore the pre-upgrade backup into **new empty volumes** with its matching old source/images and switch traffic after verification. Changing only an image tag does not roll back a migrated schema. Preserve the failed volumes for diagnosis.

The [native preview rehearsal](verification.md#november-10-preview-upgrade-and-rollback) passed with two Canvas module builds on SpacetimeDB 2.12.0. It required a maintenance window for the client-breaking schema change. A release must record its exact supported migration and recovery drill. A rollback to a stopped backup restores the write boundary of that backup, so include any post-backup acknowledged writes in the recovery decision.

## Operations and verification record

`GET /api/health` checks that the configured database is published and reachable; it is not an end-to-end workshop test. `GET /api/config` returns browser connection/OIDC configuration without secrets. `docker compose logs --tail 100 web database publish archive-worker` helps diagnose startup. Container logs rotate at 10 MB × 3 files. Monitor disk free space on all volumes, database resident memory, host CPU, failed registrations, and growing history/asset storage. The database keeps tables in memory; disk persistence does not remove memory requirements. The storage worker archives immutable history/checkpoints before scheduled pruning, and administrator controls expose resource policies and content-byte diagnostics. Content-byte counters are not actual process RSS, filesystem usage or a capacity benchmark.

The native VPS passed public certificate issuance. Lab runs covered Keycloak and packaged local sign-in, a stopped-volume restore with browser reconnection, and a packaged upgrade. A separate native fixture restored onto a second host. Restoring the organization and its external identity provider together and rehearsing packaged rollback on the deployment host remain open. [Verification record](verification.md)

The native Windows development command is documented in [README](../README.md). `setup.ps1 -InstallTools` installs only into `work/tools`; `build:all` uses the debug profile, and `dev:stack` owns the foreground processes. Keep the terminal open. Preserve `work/stdb-data`, `work/stdb-keys`, `work/cli`, `work/assets`, `work/archives` and `work/security-reports` together. The Compose backup tool snapshots Docker volumes and does not back up this native development tree. Stop all native processes and direct writers, then run `node scripts/checkpoint.mjs` for a new private source/state/artifact copy in `work/checkpoints/`; the helper refuses occupied development ports and verifies its SHA-256 manifest. It includes credentials and is a stopped Windows development copy, not the Docker/POSIX backup procedure. `node scripts/checkpoint.mjs --verify DIRECTORY` rechecks a saved manifest. Do not copy an actively changing database directory.

Current database bounds are 5,000 live objects, 10,000 retained element rows and an 8 MiB scene. Default retained history is 100 commands per actor per board, 20 checkpoints per board and 500 activity entries; the publisher-only retention reducer controls the supported retention range. Per-command batches and retry-time windows have additional explicit bounds in [backend contract](backend-contract.md). These prevent unbounded scene transactions; they are not a measured capacity promise. Images remain outside database memory in the local filesystem volume.

See [verification and known gaps](verification.md) for the central test record. Deployment configuration was checked using portable Compose2.40.3 (`config --quiet`, with the auth profile) and Caddy2.10.2 (`validate`) without a daemon. This verifies configuration parsing, not container startup or recovery behavior.

Relevant upstream references: [SpacetimeDB self-hosting](https://spacetimedb.com/docs/how-to/deploy/self-hosting/), [HTTP authorization](https://spacetimedb.com/docs/http/authorization/), [HTTP SQL and publish API](https://spacetimedb.com/docs/http/database/), [Keycloak containers](https://www.keycloak.org/server/containers), [realm import](https://www.keycloak.org/server/importExport).
