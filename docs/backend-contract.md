# Backend contract — Rust SDK 2.12.0

All tables private; only public views expose content. All actors derive from ctx.sender(). Generated TS names camelCase. Identity fields are Identity objects; i64/u64 bigint; dates Unix ms. role is string: owner/editor/commenter/viewer.

## Field edits and workspace extension (October 31)

`apply_scene_fields(board_id,session_id,op_id,issued_at,patches)` uses patches `{id,json,expected_revision,geometry,style,text,structure,groups:u8,deleted}`. Masks are geometry=1, style=2, text=4, structure=8, all=15. The shared field contract lives in `contracts/scene-fields.json`; text dimensions belong to text and unknown fields belong to structure. Commands compare selected group stamps and merge only those groups into authoritative JSON; creation/deletion/resurrection require all groups. `board_element_fields` exposes caller-authorized group stamps. The original full-revision reducers remain supported. Own-action inverse commands check and change only the original affected groups, preserve other users' compatible fields, and rebase adjacent own history. Restore invalidates all group stamps.

`acquire_field_leases(board_id,session_id,targets)` and `release_field_leases(...)` accept `{element_id,groups}` targets (at most 500). Text and geometry are independently leased for 15 seconds; style is lease-free unless a structural/legacy whole-object lease exists. Structure intersects every field. All explicit and implicit changes, including connector-reference cleanup, respect leases. Identity and session must both match on release/renewal. `board_field_leases` exposes the session/name/expiry and mask. Legacy whole-object leases remain authoritative and cannot be bypassed through the new reducer.

Private additive workspace tables preserve existing board schemas. `my_boards` now includes `workspace_id` (empty for personal boards). Global caller-scoped views are `my_admission`, `my_workspaces`, `workspace_members`, `workspace_invitations`, `my_folders` and administrator-only `workspace_orphan_boards`. Member names come from the profile table; invitation tokens/hashes and enrollment records are never exposed. Workspace membership alone reveals no board. Non-guest board grants and ownership require current workspace membership. Guest grants remain explicit and independent.

Publisher-only `configure_admission(invite_only)` and `set_instance_account(identity,role)` control admission and account disable/recovery. Publisher-only `create_admin_claim(token, expires_at)` stores the hash of a random 32..256-byte token, valid for at most 7 days, replacing any earlier claim; `claim_admin(token)` from an account of the trusted issuer makes the caller an instance administrator and deletes the claim. The private `admin_claim` table is never exposed. Compose defaults to invite-only; native development remains open. Workspace reducers create/rename a workspace, create/revoke/redeem a named single-use invitation, change/remove members, transfer founder ownership, recover departed/disabled-owner boards and move boards between workspaces. Invitations have 32..256-byte random bearer tokens, optional one-account binding, and expiry within 30 days. Redeeming a valid invitation admits an account from the trusted issuer and adds membership atomically; replay cannot re-add removed membership. Moving a board resets sharing and revokes old guest invitations. See `spacetimedb/src/workspace.rs` for exact signatures and [self-hosting](self-hosting.md) for first-admin provisioning.

## Typing together (December)

`merge_text(board_id,generation_id,session_id,op_id,issued_at,element_id,epoch,update)` needs editor access and merges a yrs/Yjs v1 update (at most 64 KiB) into one text object. An empty update creates or replaces the history. `board_text_docs` rows are `{id,board_id,element_id,epoch,state}`. It respects text and structure leases held by other sessions, writes no undo entry and leaves size measurement to clients. See [typing together](typing-together.md).

## Original reducer reference

`authorize_board_draft(workspace_id)` checks admission, board quotas, and workspace membership without writing any rows. The frontend calls it before sending a prompt to the Canvas account service. `create_board_with_scene(workspace_id,board_id,title,op_id,issued_at,patches)` applies normal board creation and scene validation in one transaction. It accepts 1 to 64 new elements, records a command receipt, and rejects attempts to overwrite an existing board. Original command retries use the same actor, board ID, operation ID, and retry window as scene edits.

Staging extension: `begin_scene_generation(board_id,generation_id,expected_revision,expected_count,label)`, `stage_scene_elements(board_id,generation_id,elements)` and `activate_scene_generation(board_id,generation_id,op_id,issued_at)` preserve the active scene until complete validation/activation. Batches are capped at 250 objects and 512 KiB; the generation is bound to its actor, base board revision and expected count. Incomplete, stale, expired or leased scenes reject activation. `apply_scene_generation` adds a generation ID to field-group edits. Legacy commands cannot write a switched generation, while a known original receipt still reconciles successfully. `begin_snapshot_generation` / `stage_snapshot_batch` copy checkpoint data in bounded batches. Public `my_scene_generations` contains authorized progress metadata, never hidden content. Unpublished cancelled/expired data is collected in bounded batches, with retry-window ID tombstones.

Retention freezes old history and checkpoints into immutable jobs. Publisher-only `configure_archive_worker` provisions the dedicated storage principal; only it can read `archive_jobs` (one bounded pending job), acknowledge its exact checksum/size, ping worker authorization, or claim upload cleanup. `board_archives` exposes durable metadata only to current board readers. Checkpoint metadata includes `archive_id` and `sha256`; after durable acknowledgement, reader pins and generation recovery deadlines govern bounded payload pruning. History inverse/rebasing skips frozen entries. Retired generation revision floors remain monotonic through empty scenes, and clients pin both operation generations and original text draft generations.

Upload extension: `begin_asset_upload(board_id,id,mime_type,size,sha256)` reserves an actor-bound upload for 15 minutes. `register_asset` requires that reservation and rechecks current board permissions, content attributes and deadline. Exact existing registrations remain idempotent. Storage-worker-only `claim_upload_cleanup` atomically checks metadata/reservations and inserts a permanent tombstone before file removal. Future reservation/registration under that ID fails. The companion collector considers only old UUID-named regular files beneath its configured asset root; registered assets remain available for checkpoints/archives.

`configure_resources(json)` and `refresh_diagnostics()` require an instance administrator or publisher. The JSON policy rejects unknown fields; optional quotas use zero for unlimited, and omitted fields reset to defaults. Scene ceilings remain bounded by 8 MiB / 5,000 live / 10,000 retained objects. Installation/account/board/discussion/asset/reservation/content budgets are checked by Rust reducers. `operator_diagnostics` is caller-authorized and reports sampled counts/content bytes, pending archive work and the policy, excluding private board payloads. Content bytes are not process RSS or total disk usage. See `spacetimedb/src/resources.rs` for defaults and all supported fields.

Operator initialization: configure_auth(issuer:String,audience:String), publisher identity only. Local issuer localhost, audience spacetimedb. Fails closed before configuration. Then set_profile(name), create_board(board_id,title). Board creation requires configured JWT issuer/audience. Profiles and invitation redemption also accept local server-issued guests (issuer localhost, audience spacetimedb), including with OIDC configured. Guest enrollment alone never grants board access.

Views (SELECT * FROM view_name):
- my_profile: identity:Identity,name:String
- server_clock: id:u8,now:i64 (server UTC Unix milliseconds; no board data)
- my_boards: id,title,folder,owner_id:Identity,role:String,updated_at:i64,revision:u64,archived:bool,favorite:bool
- board_elements: id:String composite database key, element_id:String original Excalidraw ID,board_id,json:String,revision:u64,deleted:bool. Map element_id to domain id.
- board_comments: id,board_id,author_id:Identity,author_name,body,x:f64,y:f64,element_id,resolved:bool,created_at:i64
- board_comment_replies: id,board_id,thread_id,author_id:Identity,author_name,body,created_at:i64
- board_activity: id,board_id,actor_id:Identity,actor_name,kind,created_at:i64
- board_grants: id,board_id,identity:Identity,name,role,expires_at:i64,invite_id (owner only)
- board_invitations: id,board_id,role,expires_at:i64,revoked:bool (owner only; no hashes)
- board_presence: id,board_id,identity:Identity,name,x:f64,y:f64,selected_ids:Vec<String>,updated_at:i64
- board_workshops: board_id,timer_ends_at:i64,timer_running:bool,voting_open:bool,vote_budget:u32,private_writing:bool,presenter_id:String,frame_id:String,voting_round:u64
- board_votes: id,board_id,voter_id:Identity,element_id,round:u64. Only the caller’s votes from an open round on a readable board.
- board_vote_results: id,board_id,element_id,count:u32. Totals for the last closed round on a readable board. The view includes no voter identities.
- board_action_items: id,board_id,body,assignee,done:bool
- board_snapshots: id,board_id,label,created_at:i64,author_name
- my_drafts: id,board_id,author_id:Identity,body (caller only)
- my_receipts: id,op_id,board_id,actor:Identity,created_at:i64 (caller only)
- my_history: id,board_id,actor:Identity,sequence:u64,undone:bool (caller only)
- board_assets: id,board_id,mime_type,size:u64,sha256
- board_leases: id,board_id,element_id,identity:Identity,expires_at:i64
- board_edit_leases: id,board_id,element_id,identity:Identity,session_id,name,expires_at:i64

All unannotated fields are String. Boolean fields as indicated. All board views revoke subsequent reads when membership changes. Clock updates every second to expire guest grants without client traffic; write permissions use actual reducer time. Presence TTL 30s and lease TTL 15s. Grants expire at invite expiry and are removed on invite revocation.

`reply_to_comment(thread_id,id,body)` infers the board from the root comment and requires current commenter/editor/owner access on a non-archived board. Replies are private rows exposed only through the authorized board view. Bodies are nonblank and at most 8000 UTF-8 bytes, with at most 200 replies per thread and 5000 per board. A new reply requires an open thread. Exact retries of the same ID, actor, root and body return success without a duplicate, even after resolution; revoked access still rejects a retry. IDs cannot be reused with different contents or authors. Resolution/reopening applies to the entire thread.

The browser anchors `server_clock` ticks to `performance.now()` for countdowns, presence age and command issue timestamps, avoiding device wall-clock skew. Presence throttling also uses the monotonic clock. Commands with issue timestamps wait for a server sample; they do not fall back to the device wall clock. Clock updates do not rebuild the frontend scene arrays. Tick scheduling/transport introduces timing granularity and latency; this is not precision clock synchronization.

Portable archive v2 nests ordered replies under each root comment. The current reader accepts v1 and v2; v1-only readers must reject v2 rather than drop discussions. Imports validate reply contents/counts before creating a board, assign new root/reply IDs, preserve reply ordering and resolve each thread after its replies are written. Imported discussion records are authored by the importing identity. Scene editing is disabled while the bounded multi-transaction metadata/asset import completes; this is not hidden server generation staging. Total expanded archive content is capped at 100 MiB; individual assets remain capped at 20 MiB.

Reducer signatures below are extracted from lib.rs (ctx omitted in generated TS). ElementPatch = {id:String,json:String,expected_revision:u64,deleted:bool}. Max 500 patches per apply_scene and 5000 live elements per board. New element expected revision 0; deleted tombstones preserve revisions. JSON must match ID. Full element revision conflict detection; field-group merging is not implemented. Caller-owned undo/redo compare affected current revisions before inverse write. Operation IDs scene/undo/redo/restore deduplicate per actor with 24h issued_at retry window, at most 60s clock ahead. Permission checked before deduplication. Capture original issued_at for retry.

The invitation client generates at least 32 random bytes, encodes the token as base64url, sends it to `create_invite`, and places it in the share URL. The server retains only its SHA-256 hash. `revoke_invite` removes derived grants. Each admitted identity can cast multiple dots on the same object within its budget. The client generates unique IDs, so retrying `cast_vote` with the same ID cannot count twice. The backend enforces ballot visibility in its SQL and subscription views. The current frontend requires both private voting views before enabling voting. Upgrade older organization modules before using voting for sensitive decisions.

Snapshot restore atomic and saves pre-restore checkpoint. Bounded in-memory snapshots; hidden staging generations for arbitrary large archives are not implemented. import_scene(board_id,op_id,issued_at,elements_json) validates and imports up to 5000 elements atomically into an empty board (8 MiB input). Images must already have asset metadata on that board. Retries deduplicate before the empty-board check. Files and scene remain separate transactions. All snapshots include deleted records; maximum 10000 retained elements. Private drafts strictly caller-only until reveal_drafts atomically creates public text objects and closes writing.


Leases and presence survive individual connection closure until TTL, because identity-level records may be shared by several tabs or HTTP requests. Revocation immediately removes the member presence, leases, and private drafts. Expired or revoked drafts are excluded from reveal. Whole-element leases also protect implicit connector cleanup. Undo validates the entire resulting reference graph, and rebases matching own older history across safe own inverse changes. Snapshot restore rejects active foreign leases, validates graph/assets/resources, clears unavailable comment anchors, preserves a pre-restore checkpoint, and clears old undo history.

The editor uses `acquire_edit_leases(board_id,session_id,element_ids)` and `release_edit_leases(board_id,session_id,element_ids)` with a distinct session UUID per mounted editor. Acquisition/renewal validates the whole set atomically (1..500 live targets), lasts 15 seconds and renews every 5 seconds. Release requires both the caller identity and matching session; a second tab of the same identity cannot release or overwrite another session's edit. `apply_scene_session(board_id,session_id,op_id,issued_at,patches)` checks that scope for explicit patches and implicit connector cleanup. Legacy `apply_scene` cannot bypass an active session lease. Undo and checkpoint restore reject affected active session leases. Downgrade/revocation removes session leases immediately; TTL handles an abandoned connection.

The canvas retains gesture leases through debounce and acknowledgement. Native text and bound note containers acquire leases together; the accessible text dialog uses the same protocol. Unsent text drafts are scoped to endpoint/database/identity/board/element and preserve the original element revision across reload. A recovered draft fails safely if a teammate committed newer text. Successful text saves clear that draft.

The browser journals scene, import, undo/redo and restore commands before submission. Records retain the original reducer arguments, operation ID, issued timestamp, revisions and editing session; recovery is scoped by endpoint/database/identity. Reconnect/reload checks the authorized receipt view before offering an exact retry. Confirmed reducer rejection is distinguished from the SDK's unknown-call-result error. An expired or unreadable record is never replayed; users can download/discard it. A hash ties an acknowledgement to its scene recovery snapshot, so a later unsubmitted gesture survives reconciliation. New scene editing is blocked while unresolved recovery is present. Discarding a local record does not cancel a reducer already submitted.

## Retention and supported bounds

configure_retention(commands:u32,checkpoints:u32,activities:u32), publisher only, changes defaults of 100 retained commands per actor per board, 20 checkpoints per board, 500 activities per board. Accepted ranges 1-1000 commands, 2-100 checkpoints, 10-10000 activities. Trimming runs with board activity; reductions apply on the next modifying command. Receipts last 24h independently. Older commands/checkpoints/activity are deleted rather than archived to disk; back up/export before reducing limits. This differs from the product plan requirement for archived history segments.

Scenes allow 5000 live elements, 10000 retained IDs including tombstones, 8 MiB aggregate element JSON, 128 KiB per element, and 500 explicit interactive patches. Atomic imports accept up to 5000 elements. Restore can reject if restored objects plus current tombstones exceed limits. Snapshots retain whole scenes in memory; history retains before/after JSON. These are correctness bounds, not demonstrated capacity or memory targets. Memory grows with actor count/history; the scene cap does not cap installation memory. Global quotas for boards, comments, assets, identities, and participants are not implemented. Voting budgets are per admitted identity and not resistant to repeated guest identities.

Full-object revisions reject simultaneous edits on one object even for independent fields. Field-group merging and per-field leases are not implemented; whole-element leases are available. Atomicity covers one submitted batch plus reference cleanup, not separate client batches. Automatic offline merging is not implemented. Restore/import use bounded whole transactions instead of generation staging. No production throughput or 5000-object usability claim has been verified.

## Current source and module

The October 23 source/cache mismatch was resolved by compilation and data-preserving publication on October 31. The duplicate-board regressions pass against the rebuilt module. Subsequent additive comment-thread/clock and edit-session lease schemas have also been compiled and published locally with `--delete-data=never`. See [verification](verification.md) and the current `work/edit-leases-*.log` records for exact coverage; ongoing goal work may update artifact hashes.

## Verification record

October 18, 2026: debug WASM built using Rust 1.99.1 Windows x64 gnullvm, pinned SDK/runtime 2.12.0; rustfmt completed. Publication used --delete-data=never and retained database identity/content/signing keys. scripts/integration.mjs passed against four real server-issued identities over HTTP: caller privacy/private SQL denial; role/operator denial; deduplication/time window; atomic batch rollback; disjoint simultaneous edits; stale tombstones; interleaved multi-step undo/redo/branching/concurrent conflict; graph references/cleanup; lease ownership/revocation; private draft isolation/reveal/revocation; invitation admission/revocation; comment anchoring; vote budgets; checkpoint recovery and foreign-lease rejection; atomic validated import and retry. The final regression also covers leased connectors implicitly affected by deletion.

Run node scripts/integration.mjs against a locally published/configured server. CANVAS_TEST_SERVER and CANVAS_TEST_DATABASE override defaults. Tests create identities/private boards and archive completed boards; avoid running against production data. Unit/transactional SDK test source exists in lib.rs but native test-utils was not executed because server-core/V8 dependencies are substantial. Expiry has native test source but was not waited out in the live suite.

Optional CANVAS_BENCHMARK=1 probes 500 text elements and 30 single-object edits: loopback HTTP acknowledgement then second-identity SQL visibility. One local debug run: import 64ms, p50 33ms, p95 36ms, max 36ms, Node 24.21.0 Windows x64. Excludes WebSocket fan-out, browser rendering, real network latency, ten concurrent editors, large assets, and production hardware. This is a diagnostic observation, not a service-level claim. Retention maximums are not stress-tested.

## Actual reducer signatures

```rust
pub fn configure_retention(
    ctx: &ReducerContext,
    commands: u32,
    checkpoints: u32,
    activities: u32,
) -> Result<(), String>;
pub fn configure_auth(
    ctx: &ReducerContext,
    issuer: String,
    audience: String,
) -> Result<(), String>;
pub fn set_profile(ctx: &ReducerContext, name: String) -> Result<(), String>;
pub fn create_board(ctx: &ReducerContext, board_id: String, title: String) -> Result<(), String>;
pub fn update_board(
    ctx: &ReducerContext,
    board_id: String,
    title: String,
    folder: String,
) -> Result<(), String>;
pub fn archive_board(ctx: &ReducerContext, board_id: String, archived: bool) -> Result<(), String>;
pub fn toggle_favorite(ctx: &ReducerContext, board_id: String) -> Result<(), String>;
pub fn duplicate_board(
    ctx: &ReducerContext,
    board_id: String,
    new_board_id: String,
) -> Result<(), String>;
pub fn apply_scene(
    ctx: &ReducerContext,
    board_id: String,
    op_id: String,
    issued_at: i64,
    patches: Vec<ElementPatch>,
) -> Result<(), String>;
pub fn import_scene(
    ctx: &ReducerContext,
    board_id: String,
    op_id: String,
    issued_at: i64,
    elements_json: String,
) -> Result<(), String>;
pub fn undo(
    ctx: &ReducerContext,
    board_id: String,
    op_id: String,
    issued_at: i64,
) -> Result<(), String>;
pub fn redo(
    ctx: &ReducerContext,
    board_id: String,
    op_id: String,
    issued_at: i64,
) -> Result<(), String>;
pub fn acquire_lease(
    ctx: &ReducerContext,
    board_id: String,
    element_id: String,
) -> Result<(), String>;
pub fn release_lease(
    ctx: &ReducerContext,
    board_id: String,
    element_id: String,
) -> Result<(), String>;
pub fn update_presence(
    ctx: &ReducerContext,
    board_id: String,
    x: f64,
    y: f64,
    selected_ids: Vec<String>,
) -> Result<(), String>;
pub fn add_comment(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    body: String,
    x: f64,
    y: f64,
    element_id: String,
) -> Result<(), String>;
pub fn resolve_comment(ctx: &ReducerContext, id: String, resolved: bool) -> Result<(), String>;
pub fn reply_to_comment(ctx: &ReducerContext, thread_id: String, id: String, body: String) -> Result<(), String>;
pub fn grant_member(
    ctx: &ReducerContext,
    board_id: String,
    identity: Identity,
    role: String,
) -> Result<(), String>;
pub fn revoke_member(
    ctx: &ReducerContext,
    board_id: String,
    identity: Identity,
) -> Result<(), String>;
pub fn create_invite(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    token: String,
    role: String,
    hours: u32,
) -> Result<(), String>;
pub fn revoke_invite(ctx: &ReducerContext, id: String) -> Result<(), String>;
pub fn redeem_invite(ctx: &ReducerContext, token: String) -> Result<(), String>;
pub fn save_snapshot(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    label: String,
) -> Result<(), String>;
pub fn restore_snapshot(
    ctx: &ReducerContext,
    id: String,
    op_id: String,
    issued_at: i64,
) -> Result<(), String>;
pub fn set_timer(ctx: &ReducerContext, board_id: String, seconds: u32) -> Result<(), String>;
pub fn start_voting(ctx: &ReducerContext, board_id: String, budget: u32) -> Result<(), String>;
pub fn end_voting(ctx: &ReducerContext, board_id: String) -> Result<(), String>;
pub fn cast_vote(
    ctx: &ReducerContext,
    board_id: String,
    element_id: String,
    id: String,
) -> Result<(), String>;
pub fn set_private_writing(
    ctx: &ReducerContext,
    board_id: String,
    enabled: bool,
) -> Result<(), String>;
pub fn save_draft(ctx: &ReducerContext, board_id: String, body: String) -> Result<(), String>;
pub fn reveal_drafts(ctx: &ReducerContext, board_id: String) -> Result<(), String>;
pub fn present_frame(
    ctx: &ReducerContext,
    board_id: String,
    frame_id: String,
) -> Result<(), String>;
pub fn add_action_item(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    body: String,
    assignee: String,
) -> Result<(), String>;
pub fn toggle_action_item(ctx: &ReducerContext, id: String, done: bool) -> Result<(), String>;
pub fn register_asset(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    mime_type: String,
    size: u64,
    sha256: String,
) -> Result<(), String>;
```
