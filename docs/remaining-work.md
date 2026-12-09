# Product-plan audit

Reviewed November 1, 2026 against [the product plan](product-plan.md). This separates working preview features from requirements still to implement and acceptance checks still to run. It is not a public-release acceptance certificate.

## Working preview features

- Private boards, board roles, identity-based grants and expiring/revocable guest invitations.
- Team workspaces with named member discovery, single-use and optionally identity-bound invitations, operator-controlled admission/account disable, departed-owner recovery and independent folders that persist when empty. Membership alone grants no private-board access.
- Excalidraw editing, images, frames, search/object navigation, own-action undo/redo and explicit conflict/recovery states.
- Dashboard folders, recent boards, favorites, title search, asset-aware duplication, trash and restore.
- Live cursors/selections with server expiry, anchored comment threads with replies and resolution, activity, named checkpoints and pre-restore checkpoints.
- Session-scoped, renewable editing leases for native geometry/text and keyboard-accessible text editing, named editing badges, same-account tab isolation, and original-revision unsent-text recovery.
- Durable original-command journaling, caller-scoped receipt reconciliation, explicit idempotent retries, and fail-closed expired/corrupt recovery controls. A receipt clears only its matching scene snapshot; newer queued local work is retained.
- Geometry/style/text/structure revision groups and field-aware inverse commands. Disjoint edits merge; incompatible changes reject atomically. Geometry and text leases are independent; style changes can proceed during either lease.
- Built-in and workspace templates, server-clock workshop timer, voting budgets, private drafting/reveal, frame presentation/follow and action items/CSV export.
- PNG/SVG, selected-frame print/PDF, and versioned board archives with assets, checksums, discussion contents and action items.
- Hidden scene generations for imports, copies, templates and checkpoint restores: bounded batches, complete-scene validation, atomic activation, pre-activation checkpoints, explicit cancellation and generation-bound scene writes.
- Immutable disk archives for retained history, checkpoints and retired generations. A dedicated storage identity acknowledges synced/checksummed files before database pruning; staged checkpoint readers pin source data, and retired generations have a 24-hour recovery watermark. Cold checkpoints restore through the normal staged path.
- Operator-controlled installation, account, board, discussion, upload and content budgets, plus private diagnostic samples and resource-policy administration. Content-byte accounting is separate from actual process memory and disk measurements.
- Server-reserved uploads and a conservative abandoned-upload collector. Cleanup claims create tombstones before deleting old UUID-named files; fresh, active and registered files are retained, including images used by history/archives.
- A self-hosted private reporting form, administrator-only inbox, retry-safe receipts, bounded submissions/storage, explicit close/download/delete controls and backup coverage. Network deployment requires HTTPS; that deployment check remains pending.
- Native development tooling, a Compose configuration, optional Keycloak/OIDC configuration, stopped-copy native recovery rehearsal, and Docker backup/restore validation tools.

Recent changes close the missing threaded-reply and server-clock gaps and complete the four-quadrant impact/effort template. Archive v2 carries nested replies; current imports also accept v1. Imported comments/replies are new records authored by the importing identity, rather than impersonating the original users. See [verification](verification.md) for actual checks and limits.

## Implementation still required

| Area | Remaining work |
| --- | --- |
| Packaging and maintenance | Establish versioned release images/manifests, an earlier-release migration fixture and rollback evidence, and dependency/license update and redistribution review. First-admin provisioning, invite-only Compose defaults and the instance security-reporting process are implemented; Docker/OIDC/HTTPS deployment still needs validation. An upstream maintainer reporting channel must be established before an upstream public release. |
| Complete portable import | Scene activation is atomic, but imported discussion and action records are subsequently created in separate transactions. Extend staging or quarantine the destination until all portable metadata is ready so interrupted imports cannot expose an incomplete restored board. |

## Acceptance work still required

- Validate public DNS and certificate issuance plus bundled and external OIDC on the deployment host. The Linux guest-only Compose cold start, invite-only enrollment and HTTPS/WebSocket forwarding passed in a local lab with a test CA.
- Repeat the [passed stopped-volume Docker recovery](verification.md#november-10-compose-backup-and-cold-recovery) on a separate host and include the identity provider. The single-host guest drill preserved keys, identities, operator policy, grants, assets and archives, and a live browser resumed editing.
- Upgrade an earlier supported release fixture and rehearse rollback on Linux/Docker. The [native preview drill](verification.md#november-10-preview-upgrade-and-rollback) already verified preservation and rollback across two module builds on the pinned runtime.
- Resolve the native SDK `test-utils` dependency/toolchain failures or execute these tests on a compatible supported toolchain. Current WASM compilation and real-runtime integration pass.
- Run five-person hour-long collaboration and a ten-person retrospective; return the next day and verify saved work and exports.
- Measure the specified 10-editor/25-client load, 2,000/5,000-object scenes, 100 ms RTT, rendering frame times, committed-render latency, memory and archive/history growth on the named Linux reference host.
- Complete Firefox/Safari and tablet/touch checks, a full keyboard/accessibility review, security testing, and crash/disk-full/account-recovery drills. Chromium smoke coverage does not establish these.

The next implementation priorities are complete portable-import staging, release packaging, and capacity and recovery tooling. Stage activation, cold storage, upload cleanup, reporting and quota rollback have isolated real-runtime coverage. The project now has a Debian WSL Docker lab for deployment testing. Long-window retention, measured memory and disk growth, and supported release migrations remain release gates.
