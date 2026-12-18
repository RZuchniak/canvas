# Product-plan audit

The preview feature inventory below dates to November 1, 2026. The release and acceptance gaps were updated December 9 against the [product plan](product-plan.md) and [verification record](verification.md).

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
- A self-hosted private reporting form, administrator-only inbox, retry-safe receipts, bounded submissions/storage, explicit close/download/delete controls and backup coverage.
- Native development tooling, a Compose configuration, optional Keycloak/OIDC configuration, stopped-copy native recovery rehearsal, and Docker backup/restore validation tools.

Recent changes close the missing threaded-reply and server-clock gaps and complete the four-quadrant impact/effort template. Archive v2 carries nested replies; current imports also accept v1. Imported comments/replies are new records authored by the importing identity, rather than impersonating the original users. See [verification](verification.md) for actual checks and limits.

## Implementation still required

| Area | Remaining work |
| --- | --- |
| Account signup from an invitation | Guests join with a browser-held key, and permanent accounts are operator-created (`./canvas user-add`). Planned: an invitation link carries a signup code and opens a create-account page on the instance, so the new account redeems the invitation and access follows it. This needs a registration endpoint in `scripts/organization-auth.mjs` (rate-limited, gated by the code); no Rust change. The public demo must first move from browser identities to instance sign-in, which changes the trusted issuer and requires re-enrolling the administrator and existing boards. A later option is upgrading a guest to an account by linking its grants to the new identity, which needs a new reducer and a republish. |
| Packaging and maintenance | The versioned Linux amd64 package passed fresh install and a backup-backed upgrade to 0.1.4 in the lab. Rehearse a packaged rollback and a database runtime upgrade, complete dependency and redistribution review, and establish the upstream maintainer reporting channel. |
| Interrupted import recovery | The updated backend keeps unfinished destinations visible only to the importer and publishes the board after verifying scene, asset and metadata counts. Cancellation keeps the destination private. The remaining work is an operator cleanup or user resume flow for interrupted imports and their retained assets. |

## Acceptance work still required

- Exercise organization sign-in and collaboration from two independent client networks. Public HTTPS passed on the native VPS and both packaged local login and Keycloak login passed in lab browsers.
- Recover the organization and identity provider together on a second host. A [native fixture restored across hosts](verification.md#december-6-identity-workshops-and-off-host-restore) and the packaged upgrade restored local account data in the lab.
- Rehearse rollback of a packaged release on the deployment host. The [native preview drill](verification.md#november-10-preview-upgrade-and-rollback) verified rollback across two module builds on the pinned runtime.
- Resolve the native SDK `test-utils` dependency/toolchain failures or execute these tests on a compatible supported toolchain. Current WASM compilation and real-runtime integration pass.
- Run five-person hour-long collaboration and a ten-person retrospective; return the next day and verify saved work and exports.
- Measure the specified 10-editor/25-client load, 2,000/5,000-object scenes, 100 ms RTT, rendering frame times, committed-render latency, memory and archive/history growth on the named Linux reference host. The optimized module removes the write-time quota scan. Subscribing to the editor's full board view set still costs more than subscribing to scene elements alone. Measure each view and move panel-only views to on-demand subscriptions where the UI permits. [Benchmarks](verification.md#december-9-backend-follow-up)
- Complete Firefox/Safari and tablet/touch checks, a full keyboard/accessibility review, security testing, and crash/disk-full/account-recovery drills. Chromium smoke coverage does not establish these.

The next implementation priorities are subscription fan-out, interrupted-import cleanup, and capacity and recovery tooling. Stage activation, cold storage, upload cleanup, reporting and quota rollback have isolated real-runtime coverage. Long-window retention and measured memory and disk growth remain release gates.

## Browser tests that need work

`npm run test:browser` runs the Playwright suite; six tests are marked `test.fixme` in `scripts/browser.spec.ts`, each with its reason:

- Four tests (administrator inbox, checkpoints and resource controls, workspace management, workshop drafts) and the threaded-discussion timer test follow menus that have since moved. They need to be rewritten against the current interface.
- "Two browsers collaborate" also found a real fault: when two people add a note at the same moment, the second save can be rejected, because Excalidraw re-measures an untouched text object after fonts load and Canvas saves that as an edit. It happened in roughly 1 run in 7. Ignoring re-measurement alone broke two other tests, so it needs a more careful fix.

The `Checks` workflow in `.github/workflows` runs the type check, unit tests and account-service tests. It does not run the browser suite, which needs the SpacetimeDB and Rust toolchain and has only been run on Windows.
