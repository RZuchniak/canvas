# Self-hosted collaborative board — product and implementation plan

Prepared October 18, 2026. This is a proposed build plan, not an implemented product or a performance claim.

## Product decision

Build a familiar collaborative whiteboard for small teams: brainstorming, retrospectives, planning, and lightweight diagrams. The complete application should run on the user's own server without a paid account, mandatory hosted service, per-seat charges, or application-imposed board limits. Operators can set resource limits appropriate to their hardware.

The initial audience is teams of roughly 2–20 people, clubs, community groups, and self-hosters. Prioritize desktop browsers and comfortable mouse/trackpad use; provide usable tablet viewing and basic touch navigation. Full pen/tablet authoring is a later milestone.

The first release succeeds when a team can install it, run a real workshop, return to its saved work, and recover the installation from backup without developer assistance. Novelty is unnecessary. Familiar controls, predictable collaboration, and reliable ownership of data are the value.

## The feature advantage we are aiming for

The target is a strong free package of everyday team features. This is not a claim to exceed every existing free product in every category.

| Baseline from research | Proposed release advantage |
| --- | --- |
| Miro Free: three editable boards; no board privacy within the team; guest editing and several facilitation tools are paid | Boards limited by operator resources, private sharing, guest editors, voting, timer, reusable templates |
| Whimsical Free: monthly creation allowance and watermarked exports | No monthly object allowance; watermark-free exports |
| FigJam Starter: three shared team FigJam files; draft editing invitations require an upgrade | Multiple shared boards and per-board permissions |
| Free Excalidraw: already a capable collaborative editor | A complete team workspace with workshop sessions, permissions, comments, history, and maintained deployment tools |
| ExcaliDash: already offers self-hosted persistent Excalidraw workspaces, sharing, and history | Workshop facilitation and a polished, coherent team workflow; benchmark usability against this existing alternative |

Sources: [Miro Free](https://help.miro.com/hc/en-us/articles/360017730373-Free-Plan), [Whimsical pricing](https://whimsical.com/pricing), [FigJam Starter](https://help.figma.com/hc/en-us/articles/13838684089751-Starter-plan-overview), [Excalidraw](https://github.com/excalidraw/excalidraw), [ExcaliDash](https://github.com/ZimengXiong/ExcaliDash).

## Complete scope for the first public release

### Everyday editing

- Infinite pan/zoom canvas, sticky notes, plain text, basic shapes, freehand drawing, and images.
- Connectors attached to shapes, arrowheads, and connector labels.
- Selection, multi-selection, duplicate, copy/paste, resize, group/ungroup, alignment, basic snapping, ordering, and object locking.
- Frames to organize work, fit-to-content, board search, and a frame navigation list.
- Keyboard shortcuts, visible focus, labeled controls, and a keyboard-accessible object list for finding and editing note text.
- Undo/redo for the user's own actions, with explicit conflict handling.
- Clear states for saving, saved, reconnecting, and edits that could not be committed.

### Team workspace and collaboration

- Workspace, folders, recent boards, favorites, search by title, duplicate board, trash, and restore.
- Live cursors, collaborator names, selections, and presence expiry after disconnect.
- Private boards by default; owner, editor, commenter, and viewer roles.
- Named member invitations and optional guest links with expiry, revocation, and view/comment/edit roles.
- Guest participation without requiring an external SaaS account.
- Anchored comment threads, resolution, and a board activity feed.
- Named board checkpoints and configurable retained history. A restore preserves the pre-restore state.

### Workshop features

- Templates: blank, retrospective, brainstorming, prioritization matrix, and planning board. Users can save their own templates.
- Shared timer controlled by a facilitator; countdown derived from server time.
- Dot-voting sessions with per-person budgets and deterministic server-side counting.
- Private-writing mode: participants prepare their own notes, then the facilitator reveals them together.
- Presenter/follow mode and frame-by-frame presentation.
- Action items with assignee and completion state, exportable after the session.

Private-writing mode hides drafts from other participants through server access control. It does not promise anonymity from the instance operator. Guest voting is one budget per admitted identity; invite-only admission is needed when duplicate identities matter.

### Ownership and operation

- PNG and SVG exports without watermarks; frame export suitable for browser print/PDF.
- Versioned board archive containing JSON, assets, and checksums; export/import round-trip support.
- Docker Compose deployment, persistent volumes, health checks, upgrade instructions, and tested backup/restore.
- Self-hosted authentication, plus an option to use an existing OIDC provider.
- No required external telemetry, AI subscription, or hosted authentication service.

Defer AI generation, video calls, enterprise integrations, a plugin marketplace, full rich-text coediting inside the same note, automatic offline merging, and very large multi-server deployments until the core product is reliable. A Miro archive importer requires a separate format/access investigation; do not advertise it in the first release.

## Implementation choices

| Layer | Proposed choice and rationale |
| --- | --- |
| Web application | React and TypeScript; conventional toolbar, inspector, dashboard, and frame navigation |
| Canvas | Start with the MIT-licensed Excalidraw editor behind an application adapter. Use a clean visual style where supported; build workspace and facilitation UI around it |
| Shared durable state | SpacetimeDB module in Rust compiled to WebAssembly, generated TypeScript client bindings, and indexed subscriptions scoped by board and caller permissions |
| Identity | Organization-managed local accounts issue tokens that SpacetimeDB verifies through OIDC discovery. Browser identities support guest invitations. Teams can configure an existing provider for single sign-on. |
| Small companion service | Rust/Axum service for asset uploads/downloads, static hosting, and deployment configuration. Board edits remain in SpacetimeDB |
| Asset storage | Local persistent volume initially, optional S3-compatible storage later. Keep image bytes and old snapshot archives outside the in-memory database |
| Deployment | One versioned Canvas package and one start command. The package runs SpacetimeDB, the companion and housekeeping services together. The shared Canvas account service is optional. |

Excalidraw is a proposed foundation, not an assumption that its existing multiplayer layer can be swapped without work. The early spike must prove object-level synchronization, stable selection during remote changes, sticky notes/frames, and user-scoped undo. Keep the authoritative revision/conflict policy in our application. Do not run two independent synchronization systems over the same board. Remote updates must not be captured as local undo actions; the editor exposes a mechanism for this, but correctness still needs integration tests. [Editor API](https://docs.excalidraw.com/docs/%40excalidraw/excalidraw/api/props/excalidraw-api).

If the editor cannot support these requirements without a substantial fork, record that outcome before proceeding and re-estimate a custom canvas implementation. Do not quietly turn the project into maintenance of a large editor fork.

### Licensing constraint

Recommend AGPL-3.0 for application code, with appropriate notices for dependencies. Excalidraw is MIT-licensed. Current tldraw SDK production use requires a license; it is unsuitable as the default foundation for this unrestricted downstream self-hosting goal. [Excalidraw license](https://github.com/excalidraw/excalidraw/blob/master/LICENSE), [tldraw terms](https://tldraw.dev/community/license).

The current SpacetimeDB repository license identifies the work as 2.13.0 and grants production use with no more than one SpacetimeDB instance, excluding a defined commercial Database Service. My reading is that a fixed-schema board application deployed as one instance fits this architecture. This does not make the full dependency stack unrestricted open source. Verify the actual pinned release's license and SDK/module licenses before distribution; document the single-instance condition. Scaling to several production instances is a separate licensing decision. [Current license](https://raw.githubusercontent.com/clockworklabs/SpacetimeDB/master/LICENSE.txt).

## State and transaction design

Use a single application database per installation initially, with indexed workspace_id and board_id fields. Do not deploy a separate database server per board.

Core records: user identity mapping, workspace membership, board, board grant, folder, element, connector relationships, comment thread, comment, asset metadata, operation receipt, retained command history, snapshot metadata, workshop session, private draft, voting session, vote, and action item. Temporary presence/edit leases are separate from document history.

Each edit command includes an operation ID, actor identity from the server context, target board, and expected revisions. The reducer checks permissions and invariants before committing object changes, the operation receipt, and the history entry together. Duplicate retries return the existing outcome. After receipt expiry, an old retry must fail safely rather than replay as a new command; document the supported retry window.

| Operation | Transaction boundary and invariant |
| --- | --- |
| Move/group several objects | All affected geometry revisions change together, or the command is rejected |
| Delete a shape | Update/remove attached connector references and handle anchored comments consistently; no dangling live references |
| Submit a vote | Validate session, participant budget, target, and uniqueness before adding the vote |
| Reveal private notes | Change visibility and publish the revealed set consistently |
| Change access | Commit grants/revocations together; all subsequent writes check current grants |
| Restore a board | Stage a validated new generation, then switch the active generation atomically; readers must not see a partial restore |

Large imports/restores are staged in bounded batches, hidden from normal readers until activation. Keep old generations until the recovery window expires. Explicitly cap transaction batch sizes with understandable errors.

ACID does not choose the correct collaborative-editing behavior. Proposed policy:

- Render local interaction immediately, then reconcile with acknowledged server state.
- Patch individual objects and field groups rather than replacing the entire board JSON.
- Use revisions for geometry, style, and text so unrelated edits can coexist.
- Use short, renewable server-validated leases for active geometry/text editing. Show who is editing; release on completion or expiry.
- Reject conflicting stale updates with a recoverable UI; never silently overwrite the whole object or resurrect a deletion.
- For the first release, one person edits a given text field at a time. Preserve unsent text locally on connection failure.
- Undo creates a new inverse command. Apply it only when affected fields have not been subsequently changed in incompatible ways. If they have, explain why the undo is unavailable; do not rewind another person's work.
- Reconnect loads authoritative state, resolves operation receipts, and preserves unresolved local drafts. Automatic offline merge is deferred.

## Presence, access control, and files

Start with bounded, throttled presence records and expiring leases through SpacetimeDB so authorization follows the same model as board content. Coalesce cursor/drag updates and exclude them from application undo/history. Measure their persistence overhead. SpacetimeDB event tables still record inserts in the commit log and cannot currently be read by views; they are not a free, unlogged cursor channel. A separate authorized in-memory relay is a later optimization if measurements justify it. [Event tables](https://spacetimedb.com/docs/tables/event-tables/).

Keep board data in private tables and expose caller-authorized views. Client-side subscription filters are not permissions. Reducers validate roles on every command, and subscriptions must stop delivering newly unauthorized data after revocation. Previously delivered data cannot be taken back from a client. Test direct SDK access, guessed IDs, cross-board references, revoked links, expired leases, and permission changes during an open session. [Access permissions](https://spacetimedb.com/docs/tables/access-permissions/).

Map OIDC issuer and subject to a stable application user. Restrict trusted issuers and audiences; do not equate possession of any valid identity with membership. Guest identities receive explicit, expiring board grants after redeeming an invitation. Restrict upload and download access using the same grants. Persist deployment identity/signing configuration in backup. [Authentication](https://spacetimedb.com/docs/core-concepts/authentication/).

File writes and database commits are separate operations. Upload to a staging area, verify type/size/checksum, then commit asset metadata; periodically remove abandoned uploads. Serve private images through authenticated routes. Never claim a database rollback automatically rolls back a filesystem write.

## Delivery milestones and exit criteria

| Milestone | Deliverable | Required exit evidence |
| --- | --- | --- |
| 0 — Resolve foundations | Pin runtime/SDK/editor versions; validate licenses; choose bundled identity provider; build two-client editor spike | Two users move/edit/delete objects; remote edits preserve selection; undo doesn't erase the other user's work; unauthorized board reads fail; local deployment needs no cloud account |
| 1 — Daily-use board alpha | Dashboard, private boards, core tools, images, frames, save states, import/export, one-server deployment | Build a real planning board; restart server and browser; board and assets survive; portable export round-trips |
| 2 — Team beta | Roles, invitations, guests, live presence, conflict handling, comments, trash, checkpoints | Five people use it together for an hour; disconnect/retry tests pass; revocation stops new access; restore preserves prior work |
| 3 — Workshop release candidate | Templates, timer, voting, private writing, presentation/follow, action items | Run a complete retrospective with ten participants, export decisions, and reopen the board the following day |
| 4 — Public self-hosted v1 | Packaged setup, backup/restore, migrations, retention, diagnostics, accessibility and browser polish | A new operator installs it from documentation, restores onto a clean machine, and upgrades an earlier supported installation without losing boards or assets |

Backup support starts in the alpha; the last milestone validates and documents it. Keep testing real boards from the first milestone so reliability work does not arrive only at the end.

Use the first two milestones to calibrate effort. A two-browser demo is much smaller than the complete release. Authentication, export fidelity, collaboration conflict behavior, and operator tooling must be included in any schedule estimate.

## Release acceptance targets

These are targets to measure, not established capacity claims. Start the benchmark with a documented 4-vCPU, 8-GiB RAM, SSD Linux machine and a modern desktop browser. Record versions, asset mix, network latency, and database/history size.

- Ten concurrent editors on one board, 25 connected clients across the instance, and a 5,000-element reference board.
- Typical 2,000-element boards feel smooth during pan/zoom/drag; target 60 FPS on the named reference client and report frame-time distributions.
- Under simulated 100 ms network RTT, target p95 under 300 ms from command submission to another client's committed rendering at the ten-editor load.
- A 5,000-element reference board becomes usable within three seconds under documented network conditions and bounded asset sizes.
- No loss of acknowledged operations after process restart; no duplicate results from retried commands; predictable recovery of unacknowledged local work.
- No cross-board read/write access through direct API calls, role changes, asset URLs, or guest links.
- Backup restore and a supported version upgrade pass on a clean machine with representative boards, comments, identities, grants, and images.
- Automated multi-client tests plus manual Chrome, Firefox, and Safari checks for editing, export, and reconnect.

If a target fails, publish the measured supported envelope and improve it before making speed or capacity claims. Profile client rendering, subscription fan-out, reducers, network payloads, and memory separately.

## Self-hosting and maintenance contract

- Provide versioned images and Compose files, a guided first-admin setup, persistent storage paths, and reverse-proxy examples. Make one working default deployment the primary documentation path.
- Keep data-plane endpoints separate from administrative publish/control access. Configure HTTPS, WebSocket forwarding, credentials, and invite-only registration in the deployment guide.
- Provide conservative backup first: pause writes, drain file jobs, cleanly stop the database, copy its data plus assets, identity storage, keys, and version manifest, then restart. Test the exact procedure on the pinned runtime. Do not copy an actively changing data directory and call it a consistent backup.
- Require a backup before schema upgrades; exercise migrations on restored fixtures. Rollback instructions must match the schema version, not merely the container image tag.
- Make history retention and resource quotas operator-configurable. Archive immutable checkpoints/history segments to disk before pruning database rows; verify checksums and watermarks so cleanup cannot race readers or recovery.
- Track that SpacetimeDB tables reside in memory even though they are persisted. Board archives and images should not grow resident database memory without bound. Measure whether later cold-board unloading is warranted. [Table storage](https://spacetimedb.com/docs/tables/).
- Include health checks, disk/memory monitoring guidance, log rotation, recovery documentation, dependency updates, and an issue/security reporting process.

## First implementation backlog

1. Create the app/module/companion/deployment workspace and pin dependencies.
2. Implement one private board with member grants and caller-authorized subscriptions.
3. Connect the editor adapter to object-level create, patch, delete, and acknowledgement flows.
4. Prove two-client conflicts, deletion, undo, reconnect, and command retry behavior.
5. Add the identity provider and a default local deployment that survives restart.
6. Implement assets, portable export/import, and a working backup/restore script.
7. Demo a real planning session and record gaps before expanding into workshop features.

The next concrete deliverable should be the foundation spike and its recorded go/no-go results. It should settle editor integration and authenticated synchronization before substantial dashboard or visual polish work.
