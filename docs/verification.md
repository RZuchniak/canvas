# Verification record and remaining release work

Updated December 9, 2026 (America/Toronto). Canvas is a working self-hosted preview. The product plan remains a target, not a completed public-release acceptance record.

## December 9 public instant-drawing deployment

- The existing VPS took a stopped backup, then loaded the current Rust module and frontend. The upgrade preserved the database instance ID and the set of existing board IDs. The local account configuration of the Linux package remains separate from the public VPS's browser-issued identities.
- On the public root URL in a fresh Chromium profile, a visitor opened the editor, drew, and reloaded the same name and drawing. The browser made no Canvas backend requests during this flow. Trusted HTTPS and the public database WebSocket also passed.

## December 9 instant drawing and local boards

- Chromium opened the production build with a fresh browser profile, drew a rectangle, downloaded it, reloaded, and checked the same element. It renamed the drawing, created an empty second board, switched back, and reopened the first board after reload. The browser made no Canvas API request during those actions.
- A separate Chromium test drew locally and opened **Share a copy**. The disposable SpacetimeDB instance had no board before confirmation, even after the page reloaded. Confirming the displayed destination created the shared copy. Going back to the local board retained the original drawing.
- The archive unit test checked that an image currently on the board is exported while images from deleted objects and unused files stay local. All 33 frontend unit tests and the TypeScript/Vite build passed.
- The exact Linux amd64 `0.1.6-preview` archive passed a fresh unattended LAN install in CanvasLab. The only published web listener was the selected private address on TCP 8443. A trusted-CA client loaded the UI and the installer's HTTPS, WebSocket and issuer checks succeeded. An isolated client container exchanged local sign-in credentials and SpacetimeDB verified the resulting token. The fixture stopped after verification. This used virtual interfaces on one Linux host. Joining from a physical phone and automatic discovery were outside the test.

## December 9 backend follow-up

- The existing public deployment at [canvas.robertzuchniak.com](https://canvas.robertzuchniak.com) passed trusted HTTPS, instance discovery and live WebSocket handshake. The module changes below were tested on isolated instances.
- An optimized Linux WASM build passed the default reducer integration suite on SpacetimeDB 2.12.0. The database-wide quota counter matched an independent scan afterward. An in-place test upgraded the preceding packaged WASM with existing scene, comment and draft data. The first write initialized the counter and applied its delta. An exact-limit write succeeded and an over-limit write rolled back, preserving the previous draft and byte count.
- The portable-import integration test checked that an organization viewer saw no board, scene or metadata after every intermediate commit. Incomplete finalization and early sharing failed. Complete publication, identical retries and cancellation passed. Chromium locally imported a scene, folder, discussion and action item via the normal file input. That browser fixture contained no images. The production frontend build and all 32 frontend unit tests passed.

The optimized before/after builds ran on the same loopback runtime. Times are p95 from SDK write submission to the last subscriber observing the update. Each ten-writer phase used six bursts of ten writes to separate notes on a fixed ten-note board, with the quota enabled.

| Workload | Previous release | Counter and import changes |
| --- | ---: | ---: |
| 25 clients, 10 writers, scene view, no unrelated boards | 94 ms | 47 ms |
| 25 clients, 10 writers, scene view, 3,000 unrelated elements | 155 ms | 59 ms |
| 25 clients, 1 writer, 19 board views, no unrelated boards | 89 ms | 67 ms |
| 25 clients, 10 writers, 19 board views, no unrelated boards | 878 ms | 712 ms |
| 25 clients, 10 writers, 19 board views, 3,000 unrelated elements | 1,268 ms | 989 ms |

The single-view workload confirms that an installation-wide scan is no longer needed on successful writes. When subscribing to all 19 board views, the quota-off phase still had a 1.12 s p95 after the change, so the quota is insufficient to explain the remaining latency. These are short sequential phases on Windows loopback with one Node SDK process and Linux-built optimized WASM. They exclude browser rendering, the editor's other subscriptions, and network delay. To reproduce, set `CANVAS_LOAD_WASM` to the module path and run `node scripts/subscription-load.mjs`. Add `--board-views` for the 19-view run.

## December 9 interview design review

### Agent-assisted package installation

The locally built Linux amd64 `0.1.5-preview` archive had SHA-256 `768e5a0a04ba7cc2158913fd2ffc96c991f9a2ed51468a78cd73163754651478`. The lab extracted it, found the root operator `AGENTS.md`, verified the bundled image archive, and ran the packaged start command unattended with a private password file. HTTPS, the WebSocket upgrade, first-admin enrollment, and the local issuer's token exchange and database token verification passed. The disposable Compose project used a lab CA, a network alias and a loopback-only port override. It stopped after verification. Public installation by an independent operator remains an acceptance check.

### Follow-up with concurrent subscriptions

The [subscription probe](../scripts/subscription-load.mjs) opens confirmed-read WebSockets with distinct editor identities on a fresh loopback instance. Every client subscribes to the same board-elements view. Writers repeatedly edit separate existing notes on a fixed ten-note board. The measurement ends when the last connected SDK client observes that edit. Single-writer phases used 20 samples and ten-writer phases used 60. Run `node scripts/subscription-load.mjs` from a checkout with installed npm dependencies, the pinned native runtime and compiled debug WASM.

| Connected / writing | Additional private data | Default quota | Median | p95 |
| --- | --- | --- | ---: | ---: |
| 1 / 1 | Empty | On | 3.6 ms | 4.2 ms |
| 25 / 1 | Empty | On | 13.9 ms | 19.5 ms |
| 25 / 10 | Empty | On | 62.9 ms | 123.1 ms |
| 25 / 10 | 3,000 elements on six other boards | On | 340.1 ms | 612.5 ms |
| 25 / 10 | Same | Off | 141.7 ms | 257.7 ms |
| 25 / 10 | Same | Restored | 299.1 ms | 544.9 ms |

The scene views now authorize each board before reading its elements. Previously they repeated authorization for every returned element. The reducer suite passed after the change. The installation-wide quota count still runs during successful edits. Disabling it in the disposable fixture isolates part of that cost and also removes the storage safeguard. A durable replacement needs transactional byte accounting on every mutation path and initialization from existing installations. These phases also accumulate edit history. All clients shared a Node process, one subscription each, on one Windows machine with debug WASM. The ten-editor browser-render and network-latency targets still need a separate test.

### Editor and single-writer checks

- All 32 frontend unit tests passed. TypeScript and the production frontend build passed. The Rust module built with locked, cached dependencies for WASM. The default reducer integration suite passed against that module on a fresh loopback SpacetimeDB 2.12.0 instance. Checks included guest revocation, independent field edits, same-field conflicts, own-action undo, retry receipts, private ballots and atomic scene activation. [Integration entry point](../scripts/integration.mjs)
- Two fresh Chromium profiles exercised the object-list regression against a real local database. After invite redemption through the reducer, the guest added a sticky note through the UI. The facilitator saw it appear, opened its text editor by keyboard, and saved new text. The guest saw the saved wording after reload and lost the open board when the invitation was revoked. This check failed on the missing text-edit control before the fix and passed afterward. The production frontend also passed the focused three-session text-lease test. Both runs used preconfigured browser connections. Windows could not launch the native companion for the full image-inclusive browser check. The public deployment and package were outside this rerun. [Object tree](../src/components/ObjectTree.tsx) · [Browser tests](../scripts/browser.spec.ts)
- A local quota probe timed edits to one text element on Windows using the debug WASM module, one sequential HTTP writer, and the `apply_scene` reducer. Each phase had six warm-up edits and 35 timed edits. After the baseline, six separate boards each received 500 text elements with 900-character bodies through `import_scene`. The tiny target board stayed the same size. Each phase added edit history.

| Phase in run order | Median HTTP edit | p95 HTTP edit |
| --- | ---: | ---: |
| Default quota, before loading unrelated boards | 3.4 ms | 4.2 ms |
| Default quota, six unrelated boards populated | 28.3 ms | 29.2 ms |
| Same data, installation content quota disabled | 7.2 ms | 7.9 ms |
| Same data, default quota restored | 33.8 ms | 35.8 ms |

The enable/disable comparison points to the installation-wide content count as a cost on this write path. These timings cover one HTTP request through its response. Measuring committed rendering under concurrent browser subscriptions and realistic network latency remains open. [Quota implementation](../spacetimedb/src/resources.rs) · [Reference-workload targets](product-plan.md)

## December 9 packaged organization release

- The exact Linux amd64 Canvas 0.1.4 archive was extracted and its bundled images loaded in CanvasLab. `canvas start` created a new organization, passed HTTPS and WebSocket probes, and enrolled a local administrator without a copied browser identity. The local issuer passed redirect allowlisting, PKCE, one-time code exchange, nonce propagation, and SpacetimeDB token verification.
- Two fresh Chromium profiles signed into the same local administrator account and saw the same private board. A separate local account could only open the board after accepting its editor invitation. The tests used one client machine and trusted lab HTTPS for the installer checks.
- The packaged upgrade restored the stopped backup into fresh volumes and verified the same instance ID before activating Canvas 0.1.4. A fresh sign-in after upgrade recovered the same administrator identity, saved board note, and the second account’s existing editor grant. Both releases used SpacetimeDB 2.12.0. The final local sign-in image exited cleanly on SIGTERM.
- The public VPS still serves the earlier native installation with browser-issued identities. Its HTTPS and live WebSocket were checked separately. [Package commands](self-hosting.md#versioned-linux-package)

## December 8 public HTTPS rehearsal

- Cloudflare resolves `canvas.robertzuchniak.com` to the existing VPS. Caddy obtained a Let's Encrypt certificate, redirected HTTP to HTTPS, and passed the public instance-ID and WebSocket checks. The root domain kept its prior DNS answer. The private gateway and its upstream services still listen on loopback.
- Chromium reached the public origin in two isolated profiles on one client machine. A disposable member created and shared a board, the invited editor saved an edit, both profiles saw the copy after reload, and the open guest board lost access on revocation. The test archived its board and blocked its temporary member. The public gateway also rejected a foreign WebSocket origin and kept the database log route private.
- The deployed dashboard was checked in Chromium at 1440, 390, and 320 px. The check covered larger navigation and card text, long board titles, search, favorites, and board options without horizontal page overflow. The release kept the instance ID and recorded facilitator enrollment. The production build, all 32 frontend unit tests, and the public sharing rehearsal passed.
- The VPS uses browser-issued board identities, a setup code for Canvas account registration, and sample AI output. Public sign-in through an OIDC provider and collaboration from a second physical network still need verification. [Public rehearsal steps](interview-demo.md#public-rehearsal-acceptance)

## December 6 identity, workshops, and off-host restore

- Chromium completed authorization code sign-in with S256 PKCE against Keycloak 26.8.0 and PostgreSQL 17.6 over lab HTTPS. The same team account had the same SpacetimeDB identity and could open its private board from a fresh browser context. A second team account received a different identity, could join its editor invitation, and could only open the shared board. Both contexts ran on one client machine.
- Direct SQL and live browser subscriptions verified that open rounds expose only the caller’s ballot and closed rounds expose counts without voter identities. An outsider could read neither view. Chromium verified selecting a saved note, editing and copying the workshop recap, and opening its link with and without existing access. The full reducer integration suite passed on an isolated SpacetimeDB 2.12.0 database. The production build and all 32 frontend unit tests passed.
- The private VPS upgrade used a stopped backup and preserved the instance ID and existing board records. Its deployed module answered the aggregate voting query. The VPS continues to use the existing SSH-forwarded URL and browser identities.
- A separate VPS service with synthetic data was stopped cleanly, and its checksummed backup was transferred to a fresh CanvasLab directory on a different physical machine. Restore preserved the instance ID, owner and editor credentials, existing board access, outside denial, the saved scene, and the exact image checksum. A new edit succeeded after recovery. Revocation then blocked that editor’s writes and image access. This off-host test exercised the native stack and browser-issued identities.
- The [hosting check](../scripts/verify-hosting.mjs) passed certificate validation using the lab CA, the live WebSocket handshake, and HTTPS OIDC discovery and signing-key retrieval. A separate run passed the browser API preflight and WebSocket handshake for a different frontend origin. Public DNS and certificate issuance passed on December 8. Login and collaboration across two independent client networks and restoring Keycloak alongside Canvas still need verification. [Public rehearsal steps](interview-demo.md#public-rehearsal-acceptance)

## Independent shared deployment

- The shared frontend and account images built and started under their own Compose project. Only the frontend gateway published ports. The non-root account service mounted its private SQLite volume. The shared gateway served no instance configuration or SpacetimeDB API.
- Chromium used the shared frontend to sign up, save two independent organizations, and join an editor invitation on a separate origin. After the account container stopped, the frontend served a fresh page, both boards reopened, and the guest saved an edit.
- After account restart, the saved addresses were still available. With one organization gateway stopped, another browser could sign in to the same Canvas account and connect to the remaining organization. It received its own board identity and could not see the account owner’s private board. The owner could reload that board.
- These checks used loopback addresses and separate Compose projects on one Linux lab host. The production frontend build and 31 unit tests passed, along with the account and simulated tunnel-service tests. [Deployment decisions](self-hosting.md#deployment-decisions)

## Landing and organization sharing

- The invite-only CanvasLab instance passed the [organization integration test](../scripts/organization-integration.mjs). It rejected non-admin issuance and revocation, serialized a two-identity redemption race, preserved direct editor grants after revocation, and exposed current and future active boards to an organization viewer. It also checked that an unrevealed draft stayed private and the revealed text landed below the existing board content.
- Chromium on the updated private VPS passed desktop landing and mobile-width invitation entry, read-only organization access after reload, live removal from an open board, and a separate scoped editor invitation. Deployment used a stopped backup and preserved the prior instance ID and existing board records.
- The production build and 31 unit tests passed. The sharing rehearsal used browser identities. [Board and organization sharing](self-hosting.md#share-a-board-or-the-organization)

## December 6 account and connection onboarding

- Chromium checks covered the setup tutorial, keyboard focus between steps, error recovery, prefilled setup links and instance-ID mismatch rejection. The prefilled link waited for user confirmation before contacting the backend. Layouts were reviewed at desktop and 390 px widths.
- A browser run connected to two real CanvasLab instances, registered an account, saved both instances, and switched between them. Signing in from AI board creation returned to the draft with its original title. Starting from a new account returned to the saved-instances view after profile setup. A first-time guest set a display name in the invite and opened the shared board directly.
- The production frontend build and 31 unit tests passed. The updated frontend is deployed on the private VPS rehearsal. [Self-hosting guide](self-hosting.md#vps-quick-start)

## December 6 private VPS rehearsal

- Ubuntu x86-64 started the current React build, Rust companion, SpacetimeDB 2.12.0 module, account service and Caddy under the Canvas systemd service. The proxy and all upstream ports bound to loopback. The browser reached the VPS through an SSH forward.
- Two isolated Chromium profiles passed owner enrollment, setup-code rejection and registration, sign-in, a saved instance connection, sample AI preview and board creation. The guest could read the board after accepting an editor invitation, made an edit that the owner could read, and lost access after revocation. Reload and a Canvas service restart preserved the edit, board and backend identity.
- The rehearsal surfaced a startup race between automatic and explicit instance connection. An explicit connection completed while runtime config was pending. A fresh same-origin browser also connected automatically. Existing saved connection targets and legacy invites retain their paths.
- A separate browser test on the rebuilt frontend connected to two real WSL lab backends, saved both addresses, metered a demo preview, persisted its board on the chosen instance, and switched to the other instance with an independent board list.
- The frontend production build, all 31 frontend tests, the Rust WASM build, account and simulated tunnel service tests, and default Caddy config validation passed. The VPS test used one client machine, two browser profiles and sample inference. A second physical computer, public TLS, live Workers AI, and OIDC were outside this rehearsal. [Rehearsal runbook](interview-demo.md)

## December 6 Canvas account and inference pilot

- The production frontend build and all 31 frontend tests passed. The account service integration test verified credential checks, backend directory isolation, a zero-credit denial, credit restoration after a simulated inference failure, duplicate requests without duplicate debits, and token usage recording.
- A Windows policy prevented launching the rebuilt native companion. The local pilot instead ran the current frontend and WASM module with two isolated, cached Canvas Linux runtime stacks in CanvasLab. The browser passed new account setup, saving and switching independent backends, generating and metering a demo preview, and creating and reloading the board. Windows protection settings stayed enabled.
- The local pilot uses fixed sample inference. Live Workers AI credentials, external tunnel acceptance, and a payment integration remain open. See [Canvas account service](canvas-account-service.md).

## December 5 AI starter boards

- The TypeScript/Vite build, all 31 frontend tests, and all 13 companion Rust tests passed. A loopback Workers AI mock verified admission and workspace checks before inference, prompt-only user input to the provider, output validation, and rate and concurrency limits.
- The [Chromium instance lab](../scripts/instance-lab.mjs) ran with a real SpacetimeDB 2.12 module and a simulated inference response. It verified preview, regeneration, cancel without persistence, atomic rollback, retry without duplicate or replacement content, successful creation, and a manual edit that survived reload. See [results](../work/instance-lab-1796532134105-27367ba7/result.json).
- The separate native Windows SpacetimeDB unit-test build was blocked by dependency compilation issues in `temporal_rs`, OpenSSL, and jemalloc. The compiled WASM reducer was exercised directly in the browser lab. A live request from the Canvas companion to Workers AI still needs configured credentials.

## December 5 managed remote sharing pilot

- The provisioning service passed a loopback test with simulated Cloudflare responses. Repeating setup after an uncertain tunnel creation reused the tunnel and address. The enrollment rejected a different Canvas instance. An interrupted revocation resumed, removed the DNS entry and tunnel, and invalidated the enrollment.
- Compose validated the connector and gateway overlay with synthetic configuration. The Vite build and all 31 frontend tests passed.
- The [remote sharing browser lab](../scripts/instance-lab.mjs) passed with Chromium, real SpacetimeDB 2.12 servers, and a disposable HTTPS edge using the remote gateway configuration. The wizard readiness probe passed. The gateway denied unrelated routes and another database ID. The hosted frontend opened the setup link, joined editor invites, loaded private images, saved a live edit, reconnected, and enforced revocation. See [results](../work/instance-lab-1796527601208-4b2a745d/result.json).

The HTTPS fixture substituted for Cloudflare. Public DNS and TLS issuance, running the real connector, and testing from a second network remain part of live pilot acceptance. See the [pilot setup guide](remote-sharing.md).

## Current native environment

Windows x64, Node.js 24.21.0, SpacetimeDB 2.12.0, React 19.2.0 and Excalidraw 0.18.1. Portable tools, database data, signing keys, publisher identity, assets and build outputs live in ignored `work/`. The installed Rust stable-gnullvm manifest identifies Rust 1.99.1. Setup and Linux container sources pin 1.99.1. The `CanvasLab` WSL 2 distribution runs Debian 13 with Docker Engine 29.9.3 and Docker Compose v5.7.0. Its virtual disk lives under `work/wsl/CanvasLab`. The original Windows feature installation is recorded in `work/wsl-install-result.json` and `work/wsl-install-elevated.log`.

```powershell
pwsh -File scripts/setup.ps1 -InstallTools
npm ci
npm run build:all
npm run dev:stack
```

Open http://127.0.0.1:5173 and keep the terminal open. Preserve `work/stdb-data`, `work/stdb-keys`, `work/cli`, `work/assets`, `work/archives` and `work/security-reports` together. Startup reuses existing signing keys and publisher identity, refuses an occupied database endpoint, and publishes with `--delete-data=never`. It owns its child services and stops them on Ctrl+C; Vite requires its advertised port and HTTP readiness.

## November 10 Compose backup and cold recovery

The [Compose rehearsal](../scripts/compose_recovery.py) passed on Debian WSL with separate primary and recovered projects. The primary went offline before the recovered backend took the same address. The backup and primary restart took **15.67 seconds**. Cutover to a verified API edit took **58.74 seconds**. An open Chromium tab reconnected and saved a verified edit **46.84 seconds** after its original WebSocket closed, without a reload.

The restore kept the instance ID, existing credentials, operator policy, guest grant, board and revisions, comments and replies, private image bytes, cold archive checksum, and closed security report. Both pre-backup edits and their receipts survived. The single edit acknowledged after the backup was absent, as expected for that recovery point. Access revocation worked after recovery. The publisher stayed stopped while restoring, and a database setting that differed from `.env` survived both the primary restart and the cutover.

Standalone exited cleanly on `SIGINT`. A separate guard test force-killed only the disposable recovered database and verified backup refused it before writing an archive. Restore also refused to extract over the populated volumes. All six backup validation tests passed. See [results](../work/compose-recovery-result.json) and `work/compose-recovery-guards.log`.

These are small-fixture measurements on one Docker host with guest identities and cached images. The December 6 drill exercised native recovery onto a different host. OIDC provider data recovery remains open.

## November 10 instance linking and VPS installer

- Built the versioned web and database images on Debian x86-64 and started a fresh Compose deployment with invite-only admission. The installer passed HTTPS, the configured frontend preflight and a live WebSocket upgrade using a disposable Caddy CA. The first cold start exposed the signing-key format error in the database image. The fixed image generates PKCS#8. A separate test verified conversion of an existing SEC1 key without changing its public identity and confirmed first-admin enrollment. Evidence is in `work/instance-vps-linux-fixed.log` and `work/instance-key-admin-final.log`.
- The [two-instance lab](../scripts/instance-lab.mjs) passed against real SpacetimeDB servers and HTTPS gateways. It checked board and workspace links, independent credentials, private image upload and download, a live edit, reload using the saved identity, invite revocation, an unapproved WebSocket origin, a mismatched instance ID and switching back to a saved backend. Results are in `work/instance-lab-1794363054319-b57909a9/result.json`.
- The full Chromium suite passed **22/22**, frontend tests **31/31**, companion tests **11/11**, and the TypeScript/Vite build passed. Public DNS and certificate issuance, cross-origin OIDC and pulling Canvas images from a published registry remain to be exercised.
- The Windows frontend connected to a separate, loopback-only Docker demo at `http://127.0.0.1:3180`, created and saved a board, and reopened it after reload (`work/instance-demo-browser.log`). This demo enables open admission for local experimentation.

## November 10 preview upgrade and rollback

An isolated copy of the October 31 preview backup ran its embedded older Canvas module on SpacetimeDB 2.12.0. The CLI refused the upgrade with its default client compatibility check. The older module and seeded data remained readable after refusal. A second publish explicitly allowed the breaking client change and used `--delete-data=never`. The database identity, existing bearer credentials, board content and revisions, editor permissions, comment, checkpoint, and image bytes survived. An exact pre-upgrade operation retry kept the original revision, and a new edit succeeded.

Restoring the stopped pre-upgrade copy recovered the old module and data. The acknowledged test edit made after the upgrade was absent after rollback, as expected for that recovery point. A new edit succeeded on the restored copy. Scope was one Windows host, sequential writers, synthetic data and HTTP checks. Linux volume restore, runtime version upgrades, WebSocket client continuity and failover across hosts still need separate drills.

The [rehearsal](../work/preview-upgrade-rehearsal.mjs) and [result](../work/preview-upgrade-1794360127232-edbb3fb1/result.json) record the steps, measured timings and module hashes. The backup directories contain synthetic credentials and signing keys.

## November 5 navigation controls

Canvas's editor adapter now maps 1 to Hand and shifts the other numbered tools: 2 Selection, 3 Rectangle, 4 Diamond, 5 Ellipse, 6 Arrow, 7 Line, 8 Draw, 9 Text and 0 authenticated image upload. Eraser retains E. Toolbar hints, tooltips and accessible key shortcuts match this map. Plain wheel scrolling on the drawing surface zooms around the pointer; panels/text fields retain scrolling, and native modifier/pinch gestures remain available. Navigation does not write board elements or enter collaborative undo history.

The focused Chromium run passed **2/2** for every mapped digit, image picker, actual numeric typing in the board title, wheel zoom in/out without element writes, and the existing narrow-viewport keyboard/dialog smoke (`work/navigation-controls-browser.log`). Hidden color-picker dialogs initially blocked subsequent shortcuts; the guard now uses the editor's actual open-dialog state. Frontend unit tests passed **31/31** (`work/navigation-controls-unit.log`). TypeScript passed; production build evidence is in `work/navigation-controls-build.log`. This focused UI verification does not rerun the full backend/browser acceptance suite.

## November 1 tested checkpoint

This supersedes the earlier continuation's failed 16/17 browser run and its older build hashes. It includes the loading/recovery corrections, editor fingerprint caching, origin/identity-pinned private asset operations and the private reporting form/inbox.

| Check | Result and evidence |
| --- | --- |
| Complete build | Passed locked WASM and companion builds, generated bindings, local fonts, TypeScript and production Vite output (`work/security-build-all.log`). Existing dependency/tool caches were used. |
| Frontend unit tests | **31/31 in 8 files** (`work/security-unit-final.log`). |
| Rust scene core | **8/8** (`work/security-scene-core-final.log`). |
| Companion Rust tests | **11/11** (`work/security-companion-tests-final.log`), including storage failure/corruption, private authorization, report retries, cross-origin/oversize rejection, bounded request rate and concurrent last-slot admission. Loopback fixtures require the network-enabled run; the initial sandboxed attempt did not pass. |
| Backend integration | Passed the complete scene/role/retry/undo/lease/comment/clock/field/workspace/generation regressions (`work/security-integration-final.log`). |
| Complete Chromium suite | **21/21** (`work/security-browser-full.log`). Includes account-free reporting, administrator-only inbox, escaped report text, download/close/reopen/confirmed deletion and revocation; identity changes during private image copies; initial subscription loading; recoverable deleted-object drafts; lost acknowledgements and durable receipts; collaborative editing/undo; workshops; archive round-trips; selected-frame printing. The initial focused form test exposed browser form CRLF normalization in the assertion; the full run uses the corrected comparison. |
| Isolated stopped-copy recovery | Passed (`work/native-recovery-1793561084671-76cd4b80/result.json`, `work/security-native-recovery.log`). Verifies identities/keys/grants/images/discussion, archive checksums and reader pinning, admission/workspace state, upload tombstones and quota races, plus report content/closed status and current administrator authorization after restore. This is Windows stopped-copy/replay, not Docker/POSIX backup or an elapsed 24-hour retention drill. |
| Backup validation | **6/6** (`work/security-backup-tests-final.log`), including format-3 reporting-volume requirements. |
| Compose configuration | `work/tools/docker-compose.exe --profile auth config --quiet` passed with the reporting volume and isolated archive worker. Containers have not run. |

Hashes from the successful native fixture:

- WASM: `ac0070af950b3cb54f040ce7a1451b67a83976c574c47a5a13aa895e0b6ba89b`
- Companion: `5d133d3d9c0967ff1ba5c3a0314b5ede5d24658e1bad495710e60d17c548995b`
- Standalone server: `af9a0eb31eb483ee0bc0770114cf4b0a34da034f628bad63ae736ef461d3af1b`

The private development checkpoint and post-restart work are described in [continuation](continuation.md). Linux/Docker, OIDC/HTTPS, release/upgrade/rollback, full portable-import staging, reference-host performance and human/browser acceptance remain open; these test passes do not complete the product plan.

## October 31 verification

### Workspace, generation and storage continuation

The older table below records an earlier checkpoint, before field groups and storage generations were integrated. The running module now has geometry/style/text/structure stamps and field-scoped leases, private workspaces and admission, hidden staged generations, disk archival, reserved uploads, resource limits and diagnostics. Existing private board/element schemas were preserved through additive tables and view/reducer extensions.

- Unit suite: **28/28 in 7 files**, including grouped-revision command journals, original-generation text baselines and discoverable deleted-object drafts (`work/draft-recovery-unit.log`). Rust scene-core: **8/8** from the earlier native run. Companion: **7/7**, including verified/idempotent archive writes, corruption and failed disk writes (`work/upload-companion-tests.log`).
- New real-runtime tests cover disjoint field races, independent text/geometry leases, field-aware undo, hidden three-batch 750-object activation, graph/asset validation, stale board/generation barriers, checkpoint staging, membership/invitation privacy and quota races. Quota failures roll back content/revisions, and a single remaining byte or membership slot admits exactly one concurrent writer.
- The last broad Chromium run passed **16/17**: cold checkpoint restore and administrator controls passed, but a lost-ack test cut off incoming messages before initial subscription readiness (`work/resources-browser-full.log`). The loading race was fixed with an explicit board-loaded state and editor guard. Focused tests then passed **4/4** for subscription loading, lost acknowledgements, original text baselines and download/discard of unsent text after object deletion/reload (`work/draft-recovery-browser.log`). A new complete run is still required after that fix; this record does not call the earlier failed suite a pass.
- The isolated native storage/recovery fixture passed with field/generation/workspace/storage code in `work/native-recovery-1793486826824-543cf4e6/result.json`. It verifies durable acknowledgement before pruning, reader pinning through multiple scheduler ticks, corrupt-file refusal, cold checkpoint download/restore, source signing keys and worker credentials, membership/admission recovery, old orphan collection versus fresh/active/registered files, and tombstone rejection of late upload commits. This is Windows stopped-copy/replay, not Docker/POSIX draining, a real disk-full drill or a 24-hour elapsed retention test.
- Backup validation passed **5/5**, including format-2 archive/credential-volume requirements. The source backup now includes `crates/` and `contracts/`. Updated Compose with the archive worker, credential isolation and extra volumes passed `--profile auth config --quiet`; containers remain unexecuted here.

Latest native fixture hashes are recorded in its `result.json`; source has since gained final generation-policy/draft checks. The older hash list below is historical and must not be treated as the current module. Final rebuild/regression and packaging records will supersede it.

### Earlier October 31 checkpoint

| Check | Result and scope |
| --- | --- |
| `npm run build:all` | Passed. Cargo compiled `canvas-module` from current Rust source for `wasm32-unknown-unknown`; the unchanged companion reused its matching build. TypeScript bindings, local fonts, typechecks and production Vite output completed. This used existing dependency caches, not an empty toolchain/cache build. |
| Local module publication | Passed against existing native development data and credentials with `--delete-data=never`. The image-copy guard, UTF-8 title bounds, additive private comment-reply table and server-clock view are compiled and deployed. Existing comment/board schemas were preserved. |
| `npm test` | Passed: 21 tests in 6 files (scene/archive/server clock, editing-lease lifecycle, unsent-text drafts, and durable command journal). Covers original command payloads/revisions/timestamps, identity/endpoint isolation, invalid journal records, and failed lease acquisition as well as the prior archive/clock cases. |
| `npm run build` | Passed after the final threaded-comment, clock, archive/import, responsive timer and prioritization-template changes, including TypeScript and the production bundle. |
| `npm run test:integration` | Passed the complete suite against the rebuilt module, including formerly excluded duplicate-board regressions: image-bearing reducer copies fail without creating a destination board; copied Unicode titles stay within 200 UTF-8 bytes. Also covers privacy/roles, retry receipts/time bounds, atomic rollback, concurrency, own-action undo/redo and branching, tombstones, connector references, leases, drafts, voting, comments, checkpoints, imports, revocation, private-table SQL denial and operator authorization. |
| Chromium browser suite | Latest complete suite passed 14/14 (`work/recovery-browser-full.log`): collaboration/reconnect/revocation; narrow-viewport keyboard/modal/object text smoke; lease renewal and same-account tabs; native geometry with delayed acknowledgement; unsent-text reload/conflict safety; original-command retry; lost-acknowledgement receipt reconciliation; later queued-scene preservation; expired/corrupt journal rejection; stale-scene recovery; archive v2; workshop/history; shared clocks/discussions; and frame print/PDF. |
| Editing leases | Live integration passed atomic acquisition, same-identity tab isolation, legacy-write bypass rejection, own-action undo protection, role downgrade/revocation, actual 15-second expiry and reacquisition (`work/edit-leases-integration.log`). Browser tests hold the text dialog beyond its first TTL, observe renewal and named editing badges in other tabs, and verify release. A native drag's write is deliberately held in transit: its leases remain until acknowledgement. |
| Command recovery | Writes are journaled before submission with original operation IDs, timestamps, revisions and session. Interrupted sends retry once; committed-but-unacknowledged commands resolve from caller-scoped receipts after reload. Scene hashes prevent an older acknowledgement from deleting newer queued local work. Expired/corrupt records are blocked; download/discard controls are tested. The editor blocks new scene edits while unresolved recovery is present. These are recovery records, not alternate authoritative board persistence or automatic offline merging. |
| Rust scene core | The new independent `canvas-scene-core` crate passed 8 native tests for field classification, disjoint merges, revision conflict/deletion rules and own-history rebasing. It is preparatory work; the running backend still uses whole-element revisions until the new reducer/history integration is complete. |
| Thread and clock regressions | Backend integration passed role/guessed-ID/cross-board denial, exact retry deduplication even after resolution, ID-reuse rejection, concurrent replies, resolution/reopening, 200-reply enforcement, private-table SQL denial, revocation and scheduled clock advancement. Browser checks use device clocks +6 hours and -3 hours, then set one `Date.now()` to zero: countdowns agree within one second, continue advancing and remain visible at 390px width; a scene edit still commits using a server-derived issue timestamp. Replies propagate across clients, survive reload and lose access on revocation. |
| Prioritization template | Completed the four impact/effort quadrants. Created a board through the normal template picker and visually inspected `work/prioritization-matrix.png`; archived the temporary review board. |
| Final archive-order check | After the full 7/7 browser pass, the focused archive browser test passed again with two responses in a resolved thread. Restore uses new IDs with an order prefix to keep array order when reply timestamps share a millisecond. The final frontend build and formatting checks passed after this change. |
| Frame print/PDF regression | A viewer exports two chosen frames from three in board order, with clipped artwork and an authenticated image, excluding outside-frame text and embedded scene metadata, without changing database elements/revisions. Simulated image HTTP 503 blocks printing; retry succeeds after recovery. Changing selection invalidates the preview. Chromium PDF output has exactly two pages; both were rendered with Poppler and visually inspected. Artifacts: `work/frame-print-preview.png`, `work/frame-print.pdf`, `work/frame-print-page-1.png`, `work/frame-print-page-2.png`. |
| Companion Rust tests | Passed 5/5 using `cargo test --locked --manifest-path companion/Cargo.toml`, including loopback mock-database authorization and credential forwarding, image validation and path checks. A sandboxed attempt returned 503 because loopback could not reach the mock; the network-enabled run passed. |
| Native stopped-copy recovery | Latest run passed with the session-lease module, fresh data and ports 3100/3101. Board/revision rows, database/guest identities, publisher credentials, keys, threaded replies/resolution, image checksum, grants/outsider denial, post-restore edits/checkpoint restore and revocation passed. Artifacts: `work/native-recovery-1793463056440-afb344c7/result.json`. Windows child termination after completed writes verifies stopped native copy/replay, not POSIX graceful draining or Docker recovery. |
| Recovery validation | `scripts/backup_test.py` passed 4/4 with bundled Python and `TEMP`/`TMP` directed to `work/tmp`. Covers corruption/traversal validation and backup logic, not a live Docker restore. |
| Native Rust module unit-test attempt | Did not reach test execution. The SDK `test-utils` dependency tree failed compiling `temporal_rs 0.1.2` against locked ICU calendar APIs; jemalloc's native build also could not find its POSIX build command on this Windows toolchain. This is separate from the successful WASM build and real-runtime integration suite. No native module unit-test pass is claimed. |

Some checks need local loopback networking beyond the command sandbox. No security policies were disabled or bypassed. The October 23 compiler execution block did not recur; its cause is not established here.

Final backend artifact SHA-256 values:

- WASM: `6b686daa61823e8273c6ea7a3cb8f8827c75d629ea11147d406dd08e31af65e3`
- Companion: `38916d3e667eaa7de1e59a783a2757ccbb18c101b20f26f27e1fc07cb9f4ff2d`
- Standalone server: `af9a0eb31eb483ee0bc0770114cf4b0a34da034f628bad63ae736ef461d3af1b`

The local stack is running at http://127.0.0.1:5173 with existing development data. Logs are in `work/continuation-*.log`, `work/thread-clock-*.log`, `work/edit-leases-*.log`, `work/journal-*.log`, and `work/recovery-*.log`; runtime data and credentials remain ignored by Git. A development storage probe saved 2,000- and 5,000-rectangle scenes (about 0.89/2.24 MB of UTF-8 JSON) successfully in an isolated browser context. This is not a full capacity/performance benchmark; browser recovery quotas can still be exhausted. The [remaining-work audit](remaining-work.md) records gaps separately from release validation.

## Resolved source/artifact mismatch

The October 23 record warned that `duplicate_board` had a source-only fix: rejecting direct image-bearing copies and bounding copied titles to 200 UTF-8 bytes. Windows Application Control prevented compilation then, so the cached module lacked the fix. On October 31 the module compiled, was published locally with data preservation, and passed both new regressions in the complete integration suite. The frontend board-copy flow copies assets through the authenticated companion before importing the scene.

## Earlier evidence and browser coverage

October 23 configuration checks passed with portable Compose 2.40.3 (`--profile auth config --quiet`) and Caddy 2.10.2 (`validate --config deploy/Caddyfile --adapter caddyfile`). These check parsing, not container startup. An earlier native recovery rehearsal passed against the then-cached module in `work/native-recovery-1792813965618-f72e5c0e/`; October 31 supersedes that artifact coverage.

The keyboard smoke at 390 x 844 checks visible controls, keyboard board creation/text editing, modal disabled-control wrapping, initial reverse-Tab, Escape and focus restoration. It passes in the current Chromium suite. It is not a full accessibility audit.

Firefox remains unverified. Official Playwright Firefox 157.0 (build 1555) was downloaded into `work/browsers` October 23, but no Firefox test ran successfully: Windows CodeIntegrity events identified `mozglue.dll` as failing Enterprise signing requirements. No policy was changed or bypassed. On an approved host:

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = "$PWD/work/browsers"
npx playwright install firefox
$env:CANVAS_BROWSER_MATRIX = "1"
npx playwright test --project=firefox
```

## Limits and release gates

- Public certificate issuance and two-profile collaboration passed on the native VPS. Keycloak login and packaged local sign-in passed under lab HTTPS. A separate native fixture restored on a second physical host. Remaining checks include collaboration from independent client networks and restoring the identity provider alongside Canvas. [December 6 recovery evidence](#december-6-identity-workshops-and-off-host-restore)
- The packaged upgrade to 0.1.4 passed on SpacetimeDB 2.12.0. Runtime-version upgrades and a packaged rollback rehearsal on the intended deployment host remain open.
- Native Rust SDK `test-utils` module tests remain unexecuted for the dependency/toolchain reasons above. The current module has a successful WASM compilation and real-runtime integration coverage.
- Earlier loopback-only measurements used 500 objects, 30 HTTP commits and second-user reads: scene import 64 ms, commit p50 33 ms and p95/max 36 ms. This is an informal development sample, not the product plan's reference-host benchmark, ten-editor load test, WAN latency or an SLA.
- No full accessibility, tablet/touch, browser-matrix, long-running workshop, disk-full/crash, account recovery, load-capacity or security audit is claimed. Disk archival, conservative orphan cleanup and content-budget diagnostics are implemented; actual memory/disk growth and long-window retention still need measurement. Repeated guest identities consume resources and do not provide one-person-one-vote admission.
- Frame print/PDF uses vector SVG artwork and embedded images, one A4 landscape page per selected frame by default. Chromium printing and pagination were verified. Other browsers and user-overridden paper/margin settings remain unverified. The preview is a snapshot; prepare again to capture later edits.
- Archive v2 retains discussion bodies/order and resolution; imports create new IDs and author all restored discussion records as the importing identity. V1-only clients must be upgraded to read v2 archives. The current reader accepts both versions. Hidden server scene generations activate atomically. Discussion/action imports still follow scene activation in separate transactions; full portable-metadata staging or destination quarantine remains implementation work.
- Review the [product plan](product-plan.md) against the UI before public-release claims. Focused tests do not accept the entire plan.
- Review [NOTICE](../NOTICE) and [licenses](../licenses/) before redistribution. The server uses BSL 1.1. TypeScript package metadata declares ISC while its shipped 2.12.0 notice contains BSL; preserve the shipped text and resolve the discrepancy with upstream. Container contents/digests and a full redistribution license review remain release work.
