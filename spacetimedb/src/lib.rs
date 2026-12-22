use canvas_scene_core::{
    changed_groups, merge_groups, FieldRevisions, ALL, GEOMETRY, STRUCTURE, TEXT,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use spacetimedb::{Identity, ReducerContext, ScheduleAt, SpacetimeType, Table, ViewContext};
use std::collections::HashSet;

const DAY: i64 = 86_400_000;
include!("workspace.rs");
include!("generations.rs");
include!("archival.rs");
include!("uploads.rs");
include!("resources.rs");
include!("organization.rs");
include!("portable_import.rs");
include!("text_merge.rs");
#[spacetimedb::table(accessor=retention)]
pub struct Retention {
    #[primary_key]
    pub id: u8,
    pub commands: u32,
    pub checkpoints: u32,
    pub activities: u32,
}
#[spacetimedb::reducer]
pub fn configure_retention(
    ctx: &ReducerContext,
    commands: u32,
    checkpoints: u32,
    activities: u32,
) -> Result<(), String> {
    if ctx.db.operator().id().find(0).map(|o| o.identity) != Some(ctx.sender()) {
        return Err("Database publisher only".into());
    }
    if commands < 1
        || commands > 1000
        || checkpoints < 2
        || checkpoints > 100
        || activities < 10
        || activities > 10000
    {
        return Err("Retention outside supported range".into());
    }
    let r = Retention {
        id: 0,
        commands,
        checkpoints,
        activities,
    };
    if ctx.db.retention().id().find(0).is_some() {
        ctx.db.retention().id().update(r);
    } else {
        ctx.db.retention().insert(r);
    }
    Ok(())
}
fn retain_board(ctx: &ReducerContext, board_id: &String) {
    let limits = ctx.db.retention().id().find(0).unwrap_or(Retention {
        id: 0,
        commands: 100,
        checkpoints: 20,
        activities: 500,
    });
    let mut history: Vec<_> = ctx.db.history().board_id().filter(board_id).collect();
    history.sort_by_key(|h| std::cmp::Reverse(h.sequence));
    let mut counts = std::collections::HashMap::new();
    for h in history {
        if archived(ctx, "history", &h.id) {
            continue;
        }
        let count = counts.entry(h.actor).or_insert(0);
        *count += 1;
        if *count > limits.commands || h.sequence <= generation_history_floor(ctx, board_id) {
            archive_history(ctx, &h);
        }
    }
    let mut snapshots: Vec<_> = ctx
        .db
        .snapshot()
        .board_id()
        .filter(board_id)
        .filter(|s| !archived(ctx, "snapshot", &s.id))
        .collect();
    snapshots.sort_by_key(|s| std::cmp::Reverse(s.created_at));
    for s in snapshots.into_iter().skip(limits.checkpoints as usize) {
        archive_snapshot(ctx, &s);
    }
    let mut activity: Vec<_> = ctx.db.activity().board_id().filter(board_id).collect();
    activity.sort_by_key(|a| std::cmp::Reverse(a.created_at));
    for a in activity.into_iter().skip(limits.activities as usize) {
        ctx.db.activity().id().delete(a.id);
    }
}

#[spacetimedb::table(accessor=profile)]
#[derive(Clone)]
pub struct Profile {
    #[primary_key]
    pub identity: Identity,
    pub name: String,
}
#[spacetimedb::table(accessor=operator)]
pub struct Operator {
    #[primary_key]
    pub id: u8,
    pub identity: Identity,
}
#[spacetimedb::table(accessor=auth_config)]
pub struct AuthConfig {
    #[primary_key]
    pub id: u8,
    pub issuer: String,
    pub audience: String,
}
#[spacetimedb::table(accessor=clock)]
#[derive(Clone)]
pub struct Clock {
    #[primary_key]
    pub id: u8,
    pub now: i64,
}
#[spacetimedb::table(accessor=tick_schedule, scheduled(tick))]
pub struct TickSchedule {
    #[primary_key]
    #[auto_inc]
    pub scheduled_id: u64,
    pub scheduled_at: ScheduleAt,
}
#[spacetimedb::table(accessor=board)]
#[derive(Clone)]
pub struct Board {
    #[primary_key]
    pub id: String,
    pub title: String,
    pub folder: String,
    #[index(btree)]
    pub owner_id: Identity,
    pub updated_at: i64,
    pub revision: u64,
    #[index(btree)]
    pub archived: bool,
}
#[derive(SpacetimeType)]
pub struct BoardView {
    pub id: String,
    pub title: String,
    pub folder: String,
    pub workspace_id: String,
    pub generation_id: String,
    pub owner_id: Identity,
    pub role: String,
    pub updated_at: i64,
    pub revision: u64,
    pub archived: bool,
    pub favorite: bool,
}
#[spacetimedb::table(accessor=favorite)]
pub struct Favorite {
    #[primary_key]
    pub id: String,
    pub identity: Identity,
    pub board_id: String,
}
#[spacetimedb::table(accessor=element)]
#[derive(Clone, Serialize, Deserialize)]
pub struct Element {
    #[primary_key]
    pub id: String,
    pub element_id: String,
    #[index(btree)]
    pub board_id: String,
    pub json: String,
    pub revision: u64,
    pub deleted: bool,
}
#[derive(SpacetimeType, Clone, Serialize, Deserialize)]
pub struct ElementPatch {
    pub id: String,
    pub json: String,
    pub expected_revision: u64,
    pub deleted: bool,
}
#[spacetimedb::table(accessor=element_fields)]
#[derive(Clone)]
pub struct ElementFields {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub element_id: String,
    pub geometry: u64,
    pub style: u64,
    pub text: u64,
    pub structure: u64,
}
#[derive(SpacetimeType, Clone)]
pub struct FieldPatch {
    pub id: String,
    pub json: String,
    pub expected_revision: u64,
    pub geometry: u64,
    pub style: u64,
    pub text: u64,
    pub structure: u64,
    pub groups: u8,
    pub deleted: bool,
}
#[spacetimedb::table(accessor=field_history)]
pub struct FieldHistory {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub changes_json: String,
}
#[derive(Clone, Serialize, Deserialize)]
struct FieldHistoryChange {
    id: String,
    groups: u8,
    before: FieldRevisions,
    after: FieldRevisions,
}
#[spacetimedb::table(accessor=comment)]
#[derive(Clone)]
pub struct Comment {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub author_id: Identity,
    pub author_name: String,
    pub body: String,
    pub x: f64,
    pub y: f64,
    pub element_id: String,
    pub resolved: bool,
    pub created_at: i64,
}
#[spacetimedb::table(accessor=comment_reply)]
pub struct CommentReply {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    #[index(btree)]
    pub thread_id: String,
    pub author_id: Identity,
    pub author_name: String,
    pub body: String,
    pub created_at: i64,
}
#[spacetimedb::table(accessor=activity)]
pub struct Activity {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub actor_id: Identity,
    pub actor_name: String,
    pub kind: String,
    pub created_at: i64,
}
#[spacetimedb::table(accessor=grant)]
#[derive(Clone)]
pub struct Grant {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    #[index(btree)]
    pub identity: Identity,
    pub name: String,
    pub role: String,
    pub expires_at: i64,
    pub invite_id: String,
}
#[spacetimedb::table(accessor=invitation)]
pub struct Invitation {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub token_hash: String,
    pub role: String,
    pub expires_at: i64,
    pub revoked: bool,
}
#[derive(SpacetimeType)]
pub struct InvitationView {
    pub id: String,
    pub board_id: String,
    pub role: String,
    pub expires_at: i64,
    pub revoked: bool,
}
#[spacetimedb::table(accessor=presence)]
pub struct Presence {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub identity: Identity,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub selected_ids: Vec<String>,
    pub updated_at: i64,
}
#[spacetimedb::table(accessor=workshop)]
#[derive(Clone)]
pub struct Workshop {
    #[primary_key]
    pub board_id: String,
    pub timer_ends_at: i64,
    pub timer_running: bool,
    pub voting_open: bool,
    pub vote_budget: u32,
    pub private_writing: bool,
    pub presenter_id: String,
    pub frame_id: String,
    pub voting_round: u64,
}
#[spacetimedb::table(accessor=vote)]
pub struct Vote {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub voter_id: Identity,
    pub element_id: String,
    pub round: u64,
}
#[spacetimedb::table(accessor=action_item)]
pub struct ActionItem {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub body: String,
    pub assignee: String,
    pub done: bool,
}
#[spacetimedb::table(accessor=draft)]
pub struct Draft {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub author_id: Identity,
    pub body: String,
}
#[spacetimedb::table(accessor=snapshot)]
pub struct Snapshot {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub label: String,
    pub created_at: i64,
    pub author_name: String,
    pub elements_json: String,
}
#[derive(SpacetimeType)]
pub struct SnapshotView {
    pub id: String,
    pub board_id: String,
    pub label: String,
    pub created_at: i64,
    pub author_name: String,
    pub archive_id: String,
    pub sha256: String,
}
#[spacetimedb::table(accessor=receipt)]
pub struct Receipt {
    #[primary_key]
    pub id: String,
    pub op_id: String,
    #[index(btree)]
    pub board_id: String,
    pub actor: Identity,
    pub created_at: i64,
}
#[spacetimedb::table(accessor=history)]
pub struct History {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub actor: Identity,
    pub sequence: u64,
    pub undone: bool,
    pub before_json: String,
    pub after_json: String,
}
#[derive(SpacetimeType)]
pub struct HistoryView {
    pub id: String,
    pub board_id: String,
    pub actor: Identity,
    pub sequence: u64,
    pub undone: bool,
}
#[spacetimedb::table(accessor=asset)]
pub struct Asset {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub mime_type: String,
    pub size: u64,
    pub sha256: String,
}
#[spacetimedb::table(accessor=lease)]
pub struct Lease {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub element_id: String,
    pub identity: Identity,
    pub expires_at: i64,
}
#[spacetimedb::table(accessor=edit_lease)]
pub struct EditLease {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub element_id: String,
    pub identity: Identity,
    pub session_id: String,
    pub name: String,
    pub expires_at: i64,
}
#[derive(SpacetimeType, Clone)]
pub struct FieldLeaseTarget {
    pub element_id: String,
    pub groups: u8,
}
#[derive(SpacetimeType)]
pub struct FieldLeaseView {
    pub id: String,
    pub board_id: String,
    pub element_id: String,
    pub identity: Identity,
    pub session_id: String,
    pub name: String,
    pub expires_at: i64,
    pub groups: u8,
}

fn now(ctx: &ReducerContext) -> i64 {
    ctx.timestamp.to_micros_since_unix_epoch() / 1000
}
fn key(board: &str, id: &str) -> String {
    format!("{}:{}:{}", board.len(), board, id)
}
fn actor(ctx: &ReducerContext) -> String {
    ctx.sender().to_hex().to_string()
}
fn name(ctx: &ReducerContext) -> String {
    ctx.db
        .profile()
        .identity()
        .find(ctx.sender())
        .map(|p| p.name)
        .unwrap_or_else(|| "Guest".into())
}
fn bounded(s: &str, max: usize) -> Result<(), String> {
    if s.len() > max {
        Err(format!("Value exceeds {max} bytes"))
    } else {
        Ok(())
    }
}
fn id_valid(s: &str) -> Result<(), String> {
    if s.is_empty() {
        return Err("ID is empty".into());
    }
    bounded(s, 128)
}
fn role_rank(role: &str) -> u8 {
    match role {
        "owner" => 4,
        "editor" => 3,
        "commenter" => 2,
        "viewer" => 1,
        _ => 0,
    }
}
fn share_role(role: &str) -> Result<(), String> {
    if matches!(role, "editor" | "commenter" | "viewer") {
        Ok(())
    } else {
        Err("Invalid sharing role".into())
    }
}
fn trusted(ctx: &ReducerContext) -> Result<(), String> {
    let c = ctx
        .db
        .auth_config()
        .id()
        .find(0)
        .ok_or("Operator must configure authentication")?;
    let jwt = ctx.sender_auth().jwt().ok_or("Authentication required")?;
    if jwt.issuer() != c.issuer || (!c.audience.is_empty() && !jwt.audience().contains(&c.audience))
    {
        return Err("Untrusted issuer or audience".into());
    }
    Ok(())
}
fn trusted_participant(ctx: &ReducerContext) -> Result<(), String> {
    if trusted(ctx).is_ok() {
        return Ok(());
    }
    ctx.db
        .auth_config()
        .id()
        .find(0)
        .ok_or("Operator must configure authentication")?;
    let jwt = ctx.sender_auth().jwt().ok_or("Authentication required")?;
    if jwt.issuer() == "localhost" && jwt.audience().contains(&"spacetimedb".to_string()) {
        Ok(())
    } else {
        Err("Untrusted participant issuer".into())
    }
}
fn role(ctx: &ReducerContext, b: &Board) -> String {
    role_for(ctx, b, ctx.sender())
}
fn role_for(ctx: &ReducerContext, b: &Board, identity: Identity) -> String {
    if is_blocked(ctx, identity) {
        return String::new();
    }
    let workspace_id = board_workspace_id(ctx, &b.id);
    let member = workspace_id.is_empty()
        || ctx
            .db
            .workspace_member()
            .id()
            .find(key(&workspace_id, &identity.to_hex().to_string()))
            .is_some();
    if b.owner_id == identity && member {
        if import_pending(ctx, &b.id) {
            return "editor".into();
        }
        return "owner".into();
    }
    if import_pending(ctx, &b.id) {
        return String::new();
    }
    ctx.db
        .grant()
        .id()
        .find(key(&b.id, &identity.to_hex().to_string()))
        .filter(|_| b.owner_id != identity)
        .filter(|g| g.expires_at == 0 || g.expires_at > now(ctx))
        .filter(|g| member || !g.invite_id.is_empty())
        .map(|g| g.role)
        .unwrap_or_else(|| {
            if !b.archived
                && ctx
                    .db
                    .organization_member()
                    .identity()
                    .find(identity)
                    .is_some()
            {
                "viewer".into()
            } else {
                String::new()
            }
        })
}
fn access(ctx: &ReducerContext, id: &str, min: u8, write: bool) -> Result<Board, String> {
    let b = ctx
        .db
        .board()
        .id()
        .find(id.to_string())
        .ok_or("Board unavailable")?;
    if role_rank(&role(ctx, &b)) < min {
        return Err("Permission denied".into());
    }
    if write && b.archived {
        return Err("Board is in trash".into());
    }
    Ok(b)
}
fn touch(ctx: &ReducerContext, mut b: Board, kind: &str) -> Result<(), String> {
    b.revision += 1;
    b.updated_at = now(ctx);
    let aid = format!("{}:{}", b.id, b.revision);
    ctx.db.activity().insert(Activity {
        id: aid,
        board_id: b.id.clone(),
        actor_id: ctx.sender(),
        actor_name: name(ctx),
        kind: kind.into(),
        created_at: now(ctx),
    });
    let id = b.id.clone();
    ctx.db.board().id().update(b);
    retain_board(ctx, &id);
    check_content_budget(ctx)?;
    Ok(())
}
fn view_role(ctx: &ViewContext, b: &Board) -> String {
    if ctx
        .db
        .enrollment()
        .identity()
        .find(ctx.sender())
        .map(|m| m.role == "blocked")
        .unwrap_or(false)
    {
        return String::new();
    }
    let workspace_id = ctx
        .db
        .board_workspace()
        .board_id()
        .find(b.id.clone())
        .map(|b| b.workspace_id)
        .unwrap_or_default();
    let member = workspace_id.is_empty() || view_workspace_member(ctx, &workspace_id);
    if b.owner_id == ctx.sender() && member {
        if import_pending_view(ctx, &b.id) {
            return "editor".into();
        }
        return "owner".into();
    }
    if import_pending_view(ctx, &b.id) {
        return String::new();
    }
    ctx.db
        .grant()
        .id()
        .find(key(&b.id, &ctx.sender().to_hex().to_string()))
        .filter(|_| b.owner_id != ctx.sender())
        .filter(|g| {
            g.expires_at == 0
                || g.expires_at
                    > ctx
                        .db
                        .clock()
                        .id()
                        .find(0)
                        .map(|c| c.now)
                        .unwrap_or(i64::MAX)
        })
        .filter(|g| member || !g.invite_id.is_empty())
        .map(|g| g.role)
        .unwrap_or_else(|| {
            if !b.archived && view_organization_access(ctx) {
                "viewer".into()
            } else {
                String::new()
            }
        })
}
fn visible(ctx: &ViewContext, id: &str) -> bool {
    ctx.db
        .board()
        .id()
        .find(id.to_string())
        .map(|b| role_rank(&view_role(ctx, &b)) > 0)
        .unwrap_or(false)
}
fn owner_view(ctx: &ViewContext, id: &str) -> bool {
    ctx.db
        .board()
        .id()
        .find(id.to_string())
        .map(|b| view_role(ctx, &b) == "owner")
        .unwrap_or(false)
}
fn workshop_for(ctx: &ReducerContext, id: &str) -> Workshop {
    ctx.db.workshop().board_id().find(id.to_string()).unwrap()
}

#[spacetimedb::reducer(init)]
fn init(ctx: &ReducerContext) {
    ctx.db.operator().insert(Operator {
        id: 0,
        identity: ctx.sender(),
    });
    ctx.db.clock().insert(Clock {
        id: 0,
        now: now(ctx),
    });
    ctx.db.tick_schedule().insert(TickSchedule {
        scheduled_id: 0,
        scheduled_at: std::time::Duration::from_secs(1).into(),
    });
}
#[spacetimedb::reducer]
pub fn tick(ctx: &ReducerContext, _arg: TickSchedule) -> Result<(), String> {
    if ctx.sender() != ctx.database_identity() {
        return Err("Scheduler only".into());
    }
    let t = now(ctx);
    collect_staging(ctx);
    collect_archives(ctx);
    ctx.db.clock().id().update(Clock { id: 0, now: t });
    for p in ctx
        .db
        .presence()
        .iter()
        .filter(|p| p.updated_at < t - 30_000)
    {
        ctx.db.presence().id().delete(p.id);
    }
    for l in ctx.db.lease().iter().filter(|l| l.expires_at <= t) {
        ctx.db.lease().id().delete(l.id);
    }
    for l in ctx.db.edit_lease().iter().filter(|l| l.expires_at <= t) {
        ctx.db.edit_lease().id().delete(l.id);
    }
    for r in ctx.db.receipt().iter().filter(|r| r.created_at < t - DAY) {
        ctx.db.receipt().id().delete(r.id);
    }
    for upload in ctx
        .db
        .asset_upload()
        .iter()
        .filter(|u| u.expires_at <= t)
        .take(250)
    {
        ctx.db.asset_upload().id().delete(upload.id);
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn configure_auth(
    ctx: &ReducerContext,
    issuer: String,
    audience: String,
) -> Result<(), String> {
    if ctx.db.operator().id().find(0).map(|o| o.identity) != Some(ctx.sender()) {
        return Err("Database publisher only".into());
    }
    bounded(&issuer, 512)?;
    bounded(&audience, 512)?;
    let c = AuthConfig {
        id: 0,
        issuer,
        audience,
    };
    if ctx.db.auth_config().id().find(0).is_some() {
        ctx.db.auth_config().id().update(c);
    } else {
        ctx.db.auth_config().insert(c);
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn set_profile(ctx: &ReducerContext, name: String) -> Result<(), String> {
    trusted_participant(ctx)?;
    check_account_creation(ctx)?;
    bounded(&name, 100)?;
    if name.trim().is_empty() {
        return Err("Name required".into());
    }
    let p = Profile {
        identity: ctx.sender(),
        name,
    };
    if ctx.db.profile().identity().find(ctx.sender()).is_some() {
        ctx.db.profile().identity().update(p);
    } else {
        ctx.db.profile().insert(p);
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn create_board(ctx: &ReducerContext, board_id: String, title: String) -> Result<(), String> {
    admitted(ctx)?;
    check_board_creation(ctx)?;
    id_valid(&board_id)?;
    bounded(&title, 200)?;
    if ctx.db.board().id().find(&board_id).is_some() {
        return Err("Board ID exists".into());
    }
    ctx.db.board().insert(Board {
        id: board_id.clone(),
        title,
        folder: String::new(),
        owner_id: ctx.sender(),
        updated_at: now(ctx),
        revision: 0,
        archived: false,
    });
    ctx.db.workshop().insert(Workshop {
        board_id,
        timer_ends_at: 0,
        timer_running: false,
        voting_open: false,
        vote_budget: 3,
        private_writing: false,
        presenter_id: String::new(),
        frame_id: String::new(),
        voting_round: 0,
    });
    Ok(())
}
#[spacetimedb::reducer]
pub fn authorize_board_draft(ctx: &ReducerContext, workspace_id: String) -> Result<(), String> {
    admitted(ctx)?;
    check_board_creation(ctx)?;
    if !workspace_id.is_empty() {
        workspace_access(ctx, &workspace_id, false)?;
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn create_board_with_scene(
    ctx: &ReducerContext,
    workspace_id: String,
    board_id: String,
    title: String,
    op_id: String,
    issued_at: i64,
    patches: Vec<ElementPatch>,
) -> Result<(), String> {
    admitted(ctx)?;
    if ctx.db.board().id().find(&board_id).is_some() {
        access(ctx, &board_id, 4, false)?;
        if retry(ctx, &board_id, &op_id, issued_at)? {
            return Ok(());
        }
        return Err("Board ID exists".into());
    }
    if retry(ctx, &board_id, &op_id, issued_at)? {
        return Err("The original board is unavailable".into());
    }
    if patches.is_empty()
        || patches.len() > 64
        || patches
            .iter()
            .any(|p| p.deleted || p.expected_revision != 0)
    {
        return Err("A starter board must contain 1 to 64 new elements".into());
    }
    if workspace_id.is_empty() {
        create_board(ctx, board_id.clone(), title)?;
    } else {
        create_workspace_board(ctx, workspace_id, board_id.clone(), title)?;
    }
    apply_scene_impl(ctx, board_id, op_id, issued_at, patches, None)
}
#[spacetimedb::reducer]
pub fn update_board(
    ctx: &ReducerContext,
    board_id: String,
    title: String,
    folder: String,
) -> Result<(), String> {
    let mut b = access(ctx, &board_id, 3, true)?;
    bounded(&title, 200)?;
    bounded(&folder, 200)?;
    ensure_folder(ctx, &b, &folder)?;
    b.title = title;
    b.folder = folder;
    touch(ctx, b, "Board details updated")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn archive_board(ctx: &ReducerContext, board_id: String, archived: bool) -> Result<(), String> {
    let mut b = access(ctx, &board_id, 4, false)?;
    b.archived = archived;
    touch(
        ctx,
        b,
        if archived {
            "Board trashed"
        } else {
            "Board restored"
        },
    )?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn toggle_favorite(ctx: &ReducerContext, board_id: String) -> Result<(), String> {
    access(ctx, &board_id, 1, false)?;
    let id = key(&board_id, &actor(ctx));
    if ctx.db.favorite().id().find(&id).is_some() {
        ctx.db.favorite().id().delete(id);
    } else {
        ctx.db.favorite().insert(Favorite {
            id,
            identity: ctx.sender(),
            board_id,
        });
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn duplicate_board(
    ctx: &ReducerContext,
    board_id: String,
    new_board_id: String,
) -> Result<(), String> {
    if import_pending(ctx, &board_id) {
        return Err("Finish the import before duplicating this board".into());
    }
    let b = access(ctx, &board_id, 1, false)?;
    let elements: Vec<_> = active_elements(ctx, &board_id).into_iter().collect();
    for e in &elements {
        let value: serde_json::Value =
            serde_json::from_str(&e.json).map_err(|_| "Invalid element JSON")?;
        if value.get("type").and_then(|v| v.as_str()) == Some("image") {
            return Err(
                "Use the app to duplicate boards containing images so asset files are copied"
                    .into(),
            );
        }
    }
    let mut title = b.title;
    while title.len() > 200 - " (copy)".len() {
        title.pop();
    }
    title.push_str(" (copy)");
    create_board(ctx, new_board_id.clone(), title)?;
    for mut e in elements {
        e.board_id = new_board_id.clone();
        e.id = key(&new_board_id, &e.element_id);
        content_insert_element(ctx, e);
    }
    Ok(())
}
fn retry(
    ctx: &ReducerContext,
    board_id: &str,
    op_id: &str,
    issued_at: i64,
) -> Result<bool, String> {
    id_valid(op_id)?;
    let t = now(ctx);
    if issued_at < t - DAY || issued_at > t + 60_000 {
        return Err("Operation timestamp outside retry window".into());
    }
    let id = key(&actor(ctx), op_id);
    if let Some(r) = ctx.db.receipt().id().find(id) {
        if r.board_id != board_id {
            return Err("Operation ID reused on different board".into());
        }
        return Ok(true);
    }
    Ok(false)
}
fn record(ctx: &ReducerContext, board_id: &str, op_id: &str) {
    ctx.db.receipt().insert(Receipt {
        id: key(&actor(ctx), op_id),
        op_id: op_id.into(),
        board_id: board_id.into(),
        actor: ctx.sender(),
        created_at: now(ctx),
    });
}
fn validate_json(id: &str, json: &str) -> Result<(), String> {
    id_valid(id)?;
    bounded(json, 131072)?;
    let v: serde_json::Value = serde_json::from_str(json).map_err(|_| "Invalid element JSON")?;
    if !v.is_object() || v.get("id").and_then(|x| x.as_str()) != Some(id) {
        return Err("Element JSON ID mismatch".into());
    }
    Ok(())
}
fn revision_matches(current: Option<&Element>, expected: u64) -> bool {
    current.map(|e| e.revision).unwrap_or(0) == expected
}
fn validate_refs(value: &serde_json::Value, live: &HashSet<String>) -> Result<(), String> {
    if let Some(bound) = value.get("boundElements").and_then(|v| v.as_array()) {
        for reference in bound {
            let id = reference
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or("Invalid bound element reference")?;
            if !live.contains(id) {
                return Err("Dangling boundElements reference".into());
            }
        }
    }
    for f in ["frameId", "containerId"] {
        if let Some(s) = value.get(f).and_then(|x| x.as_str()) {
            if !live.contains(s) {
                return Err(format!("Dangling {f}"));
            }
        }
    }
    for f in ["startBinding", "endBinding"] {
        if let Some(s) = value
            .get(f)
            .and_then(|x| x.get("elementId"))
            .and_then(|x| x.as_str())
        {
            if !live.contains(s) {
                return Err(format!("Dangling {f}"));
            }
        }
    }
    Ok(())
}
fn clear_refs(value: &mut serde_json::Value, deleted: &HashSet<String>) -> bool {
    let mut changed = false;
    for f in ["frameId", "containerId"] {
        if value
            .get(f)
            .and_then(|v| v.as_str())
            .map(|s| deleted.contains(s))
            .unwrap_or(false)
        {
            value[f] = serde_json::Value::Null;
            changed = true;
        }
    }
    for f in ["startBinding", "endBinding"] {
        if value
            .get(f)
            .and_then(|x| x.get("elementId"))
            .and_then(|x| x.as_str())
            .map(|s| deleted.contains(s))
            .unwrap_or(false)
        {
            value[f] = serde_json::Value::Null;
            changed = true;
        }
    }
    if let Some(arr) = value
        .get_mut("boundElements")
        .and_then(|x| x.as_array_mut())
    {
        let len = arr.len();
        arr.retain(|x| {
            !x.get("id")
                .and_then(|x| x.as_str())
                .map(|s| deleted.contains(s))
                .unwrap_or(false)
        });
        changed |= len != arr.len();
    }
    changed
}
fn commit_patches(
    ctx: &ReducerContext,
    b: &Board,
    patches: Vec<ElementPatch>,
    session_id: Option<&str>,
    field_masks: Option<&std::collections::HashMap<String, u8>>,
) -> Result<(Vec<Element>, Vec<Element>, Vec<FieldHistoryChange>), String> {
    if patches.is_empty() || patches.len() > 5000 {
        return Err("Submit 1..5000 element patches".into());
    }
    let existing: Vec<_> = active_elements(ctx, &b.id).into_iter().collect();
    let mut unique = HashSet::new();
    let mut before = vec![];
    let mut after = vec![];
    let mut live: HashSet<_> = existing
        .iter()
        .filter(|e| !e.deleted)
        .map(|e| e.element_id.clone())
        .collect();
    let removed: HashSet<_> = patches
        .iter()
        .filter(|p| p.deleted)
        .map(|p| p.id.clone())
        .collect();
    for p in &patches {
        if !unique.insert(p.id.clone()) {
            return Err("Duplicate element in batch".into());
        }
        validate_json(&p.id, &p.json)?;
        let old = ctx
            .db
            .element()
            .id()
            .find(active_element_key(ctx, &b.id, &p.id));
        check_field_leases(
            ctx,
            &b.id,
            &p.id,
            field_masks
                .and_then(|masks| masks.get(&p.id).copied())
                .unwrap_or(ALL),
            session_id,
        )?;
        if !revision_matches(old.as_ref(), p.expected_revision) {
            return Err(format!(
                "Conflict: element {} changed; reload before retry",
                p.id
            ));
        }
        if let Some(l) = ctx.db.lease().id().find(key(&b.id, &p.id)) {
            if l.identity != ctx.sender() && l.expires_at > now(ctx) {
                return Err("Element is being edited by another participant".into());
            }
        }
        if p.deleted {
            live.remove(&p.id);
        } else {
            live.insert(p.id.clone());
        }
        let prior = old.unwrap_or(Element {
            id: active_element_key(ctx, &b.id, &p.id),
            element_id: p.id.clone(),
            board_id: b.id.clone(),
            json: p.json.clone(),
            revision: 0,
            deleted: true,
        });
        before.push(prior.clone());
        after.push(Element {
            id: prior.id,
            element_id: p.id.clone(),
            board_id: b.id.clone(),
            json: p.json.clone(),
            revision: p.expected_revision + 1,
            deleted: p.deleted,
        });
    }
    let limits = resource_limits(ctx);
    if live.len() > limits.live_elements as usize {
        return Err(format!(
            "Board object quota reached ({})",
            limits.live_elements
        ));
    }
    if existing.len()
        + patches
            .iter()
            .filter(|p| !existing.iter().any(|e| e.element_id == p.id))
            .count()
        > limits.retained_elements as usize
    {
        return Err(format!(
            "Board retained-object quota reached ({})",
            limits.retained_elements
        ));
    }
    for e in &mut after {
        let mut v: serde_json::Value = serde_json::from_str(&e.json).unwrap();
        clear_refs(&mut v, &removed);
        v["isDeleted"] = serde_json::Value::Bool(e.deleted);
        e.json = v.to_string();
        if !e.deleted {
            validate_refs(&v, &live)?;
            if v.get("type").and_then(|v| v.as_str()) == Some("image") {
                let asset_id = v
                    .get("fileId")
                    .and_then(|v| v.as_str())
                    .ok_or("Image has no asset")?;
                let asset = ctx
                    .db
                    .asset()
                    .id()
                    .find(asset_id.to_string())
                    .ok_or("Upload image before saving")?;
                if asset.board_id != b.id {
                    return Err("Image belongs to another board".into());
                }
            }
        }
    }
    for old in existing
        .iter()
        .filter(|e| !e.deleted && !unique.contains(&e.element_id))
    {
        let mut v: serde_json::Value =
            serde_json::from_str(&old.json).map_err(|_| "Stored element JSON invalid")?;
        if clear_refs(&mut v, &removed) {
            check_field_leases(ctx, &b.id, &old.element_id, STRUCTURE, session_id)?;
            if ctx
                .db
                .lease()
                .id()
                .find(key(&b.id, &old.element_id))
                .map(|lease| lease.identity != ctx.sender() && lease.expires_at > now(ctx))
                .unwrap_or(false)
            {
                return Err("A linked object is being edited by another participant".into());
            }
            before.push(old.clone());
            let mut e = old.clone();
            e.json = v.to_string();
            e.revision += 1;
            after.push(e);
        }
    }
    let total_bytes: usize = existing
        .iter()
        .filter(|e| !after.iter().any(|a| a.id == e.id))
        .map(|e| e.json.len())
        .sum::<usize>()
        + after.iter().map(|e| e.json.len()).sum::<usize>();
    if total_bytes > limits.scene_bytes as usize {
        return Err(format!(
            "Board scene quota reached ({} bytes); split it into smaller boards",
            limits.scene_bytes
        ));
    }
    let mut field_changes = Vec::new();
    for e in &after {
        let prior = before
            .iter()
            .find(|prior| prior.id == e.id)
            .ok_or("Missing element before state")?;
        let old_fields = element_revisions(ctx, prior);
        let next_fields = write_element_fields(ctx, prior, e)?;
        let groups = element_groups(prior, e)?;
        field_changes.push(FieldHistoryChange {
            id: e.id.clone(),
            groups: if groups == 0 { ALL } else { groups },
            before: old_fields,
            after: next_fields,
        });
        if ctx.db.element().id().find(&e.id).is_some() {
            content_update_element(ctx, e.clone());
        } else {
            content_insert_element(ctx, e.clone());
        }
    }
    for mut c in ctx
        .db
        .comment()
        .board_id()
        .filter(&b.id)
        .filter(|c| removed.contains(&c.element_id))
    {
        c.element_id.clear();
        content_update_comment(ctx, c);
    }
    Ok((before, after, field_changes))
}
fn element_groups(before: &Element, after: &Element) -> Result<u8, String> {
    if before.deleted != after.deleted {
        return Ok(ALL);
    }
    Ok(changed_groups(
        &serde_json::from_str(&before.json).map_err(|_| "Invalid previous element JSON")?,
        &serde_json::from_str(&after.json).map_err(|_| "Invalid next element JSON")?,
    ))
}
fn element_revisions(ctx: &ReducerContext, element: &Element) -> FieldRevisions {
    ctx.db
        .element_fields()
        .id()
        .find(&element.id)
        .map(|fields| FieldRevisions {
            geometry: fields.geometry,
            style: fields.style,
            text: fields.text,
            structure: fields.structure,
        })
        .unwrap_or_else(|| FieldRevisions::uniform(element.revision))
}
fn write_element_fields(
    ctx: &ReducerContext,
    before: &Element,
    after: &Element,
) -> Result<FieldRevisions, String> {
    let mut revisions = element_revisions(ctx, before);
    revisions.advance(element_groups(before, after)?, after.revision);
    set_element_revisions(ctx, after, revisions);
    Ok(revisions)
}
fn set_element_revisions(ctx: &ReducerContext, after: &Element, revisions: FieldRevisions) {
    let fields = ElementFields {
        id: after.id.clone(),
        board_id: after.board_id.clone(),
        element_id: after.element_id.clone(),
        geometry: revisions.geometry,
        style: revisions.style,
        text: revisions.text,
        structure: revisions.structure,
    };
    if ctx.db.element_fields().id().find(&fields.id).is_some() {
        ctx.db.element_fields().id().update(fields);
    } else {
        ctx.db.element_fields().insert(fields);
    }
}
fn scene_history(
    ctx: &ReducerContext,
    board: &Board,
    op_id: &str,
    before: Vec<Element>,
    after: Vec<Element>,
    changes: Vec<FieldHistoryChange>,
) -> Result<(), String> {
    for history in ctx
        .db
        .history()
        .board_id()
        .filter(&board.id)
        .filter(|h| h.actor == ctx.sender() && h.undone)
    {
        archive_history(ctx, &history);
    }
    let id = key(&actor(ctx), op_id);
    content_insert_history(
        ctx,
        History {
            id: id.clone(),
            board_id: board.id.clone(),
            actor: ctx.sender(),
            sequence: board.revision + 1,
            undone: false,
            before_json: serde_json::to_string(&before).map_err(|_| "Invalid history state")?,
            after_json: serde_json::to_string(&after).map_err(|_| "Invalid history state")?,
        },
    );
    content_insert_field_history(
        ctx,
        FieldHistory {
            id,
            board_id: board.id.clone(),
            changes_json: serde_json::to_string(&changes).map_err(|_| "Invalid field history")?,
        },
    );
    Ok(())
}
#[spacetimedb::reducer]
pub fn apply_scene(
    ctx: &ReducerContext,
    board_id: String,
    op_id: String,
    issued_at: i64,
    patches: Vec<ElementPatch>,
) -> Result<(), String> {
    apply_scene_impl(ctx, board_id, op_id, issued_at, patches, None)
}
#[spacetimedb::reducer]
pub fn apply_scene_session(
    ctx: &ReducerContext,
    board_id: String,
    session_id: String,
    op_id: String,
    issued_at: i64,
    patches: Vec<ElementPatch>,
) -> Result<(), String> {
    id_valid(&session_id)?;
    apply_scene_impl(ctx, board_id, op_id, issued_at, patches, Some(&session_id))
}
fn apply_scene_impl(
    ctx: &ReducerContext,
    board_id: String,
    op_id: String,
    issued_at: i64,
    patches: Vec<ElementPatch>,
    session_id: Option<&str>,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    if retry(ctx, &board_id, &op_id, issued_at)? {
        return Ok(());
    }
    if patches.len() > 500 {
        return Err("Submit at most 500 interactive patches".into());
    }
    legacy_generation(ctx, &board_id)?;
    let (before, after, changes) = commit_patches(ctx, &b, patches, session_id, None)?;
    scene_history(ctx, &b, &op_id, before, after, changes)?;
    record(ctx, &board_id, &op_id);
    touch(ctx, b, "Scene edited")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn apply_scene_fields(
    ctx: &ReducerContext,
    board_id: String,
    session_id: String,
    op_id: String,
    issued_at: i64,
    patches: Vec<FieldPatch>,
) -> Result<(), String> {
    access(ctx, &board_id, 3, true)?;
    if retry(ctx, &board_id, &op_id, issued_at)? {
        return Ok(());
    }
    legacy_generation(ctx, &board_id)?;
    apply_scene_fields_impl(ctx, board_id, session_id, op_id, issued_at, patches)
}
fn apply_scene_fields_impl(
    ctx: &ReducerContext,
    board_id: String,
    session_id: String,
    op_id: String,
    issued_at: i64,
    patches: Vec<FieldPatch>,
) -> Result<(), String> {
    let board = access(ctx, &board_id, 3, true)?;
    if retry(ctx, &board_id, &op_id, issued_at)? {
        return Ok(());
    }
    id_valid(&session_id)?;
    if patches.is_empty() || patches.len() > 500 {
        return Err("Submit 1..500 grouped patches".into());
    }
    let mut merged = Vec::new();
    let mut field_masks = std::collections::HashMap::new();
    for patch in patches {
        field_masks.insert(patch.id.clone(), patch.groups);
        validate_json(&patch.id, &patch.json)?;
        if patch.groups == 0 || patch.groups & !ALL != 0 {
            return Err("Invalid element field groups".into());
        }
        let proposed: serde_json::Value =
            serde_json::from_str(&patch.json).map_err(|_| "Invalid grouped JSON")?;
        let old = ctx
            .db
            .element()
            .id()
            .find(active_element_key(ctx, &board_id, &patch.id));
        let json = if let Some(current) = old.as_ref() {
            let expected = FieldRevisions {
                geometry: patch.geometry,
                style: patch.style,
                text: patch.text,
                structure: patch.structure,
            };
            if !element_revisions(ctx, current).matches(&expected, patch.groups) {
                return Err(format!(
                    "Conflict: object {} changed in an edited field group",
                    patch.id
                ));
            }
            if current.deleted != patch.deleted && patch.groups != ALL {
                return Err("Deletion or resurrection requires all field groups".into());
            }
            merge_groups(
                &serde_json::from_str(&current.json).map_err(|_| "Invalid stored JSON")?,
                &proposed,
                patch.groups,
            )?
        } else {
            if patch.expected_revision != 0
                || patch.groups != ALL
                || patch.geometry != 0
                || patch.style != 0
                || patch.text != 0
                || patch.structure != 0
                || patch.deleted
            {
                return Err("New objects require zero revisions and all field groups".into());
            }
            proposed
        };
        merged.push(ElementPatch {
            id: patch.id,
            json: json.to_string(),
            expected_revision: old.as_ref().map(|element| element.revision).unwrap_or(0),
            deleted: patch.deleted,
        });
    }
    let (before, after, changes) =
        commit_patches(ctx, &board, merged, Some(&session_id), Some(&field_masks))?;
    scene_history(ctx, &board, &op_id, before, after, changes)?;
    record(ctx, &board_id, &op_id);
    touch(ctx, board, "Scene fields edited")?;
    Ok(())
}

#[spacetimedb::reducer]
pub fn import_scene(
    ctx: &ReducerContext,
    board_id: String,
    op_id: String,
    issued_at: i64,
    elements_json: String,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    if retry(ctx, &board_id, &op_id, issued_at)? {
        return Ok(());
    }
    legacy_generation(ctx, &board_id)?;
    if active_elements(ctx, &board_id).into_iter().next().is_some() {
        return Err("Import requires an empty board".into());
    }
    bounded(&elements_json, 8 * 1024 * 1024)?;
    let values: Vec<serde_json::Value> =
        serde_json::from_str(&elements_json).map_err(|_| "Invalid scene JSON")?;
    if values.len() > 5000 {
        return Err("Import has more than 5000 elements".into());
    }
    let mut patches = Vec::new();
    for value in values {
        let id = value
            .get("id")
            .and_then(|v| v.as_str())
            .ok_or("Missing element ID")?
            .to_string();
        patches.push(ElementPatch {
            id,
            json: value.to_string(),
            expected_revision: 0,
            deleted: value
                .get("isDeleted")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
        });
    }
    if !patches.is_empty() {
        commit_patches(ctx, &b, patches, None, None)?;
    }
    record(ctx, &board_id, &op_id);
    touch(ctx, b, "Scene imported")?;
    Ok(())
}

fn inverse(
    ctx: &ReducerContext,
    board_id: String,
    op_id: String,
    issued_at: i64,
    redoing: bool,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    if retry(ctx, &board_id, &op_id, issued_at)? {
        return Ok(());
    }
    let mut h = ctx
        .db
        .history()
        .board_id()
        .filter(&board_id)
        .filter(|h| {
            !archived(ctx, "history", &h.id)
                && h.actor == ctx.sender()
                && h.undone == redoing
                && h.sequence > generation_history_floor(ctx, &board_id)
        })
        .max_by_key(|h| h.sequence)
        .ok_or("No available history")?;
    let old: Vec<Element> = serde_json::from_str(if redoing {
        &h.before_json
    } else {
        &h.after_json
    })
    .map_err(|_| "Invalid history")?;
    let desired: Vec<Element> = serde_json::from_str(if redoing {
        &h.after_json
    } else {
        &h.before_json
    })
    .map_err(|_| "Invalid history")?;
    let mut field_history: Option<Vec<FieldHistoryChange>> = ctx
        .db
        .field_history()
        .id()
        .find(&h.id)
        .map(|fields| {
            serde_json::from_str(&fields.changes_json).map_err(|_| "Invalid field history")
        })
        .transpose()?;
    let mut applied = vec![];
    let mut prior_states = vec![];
    for (expected, target) in old.iter().zip(desired.iter()) {
        let current = ctx
            .db
            .element()
            .id()
            .find(&expected.id)
            .ok_or("History target missing")?;
        let change = field_history
            .as_ref()
            .and_then(|changes| changes.iter().find(|change| change.id == current.id));
        let conflict = if let Some(change) = change {
            !element_revisions(ctx, &current).matches(
                if redoing {
                    &change.before
                } else {
                    &change.after
                },
                change.groups,
            )
        } else {
            current.revision != expected.revision
        };
        if conflict {
            return Err("Undo conflict: another edit changed an affected element".into());
        }
        check_field_leases(
            ctx,
            &board_id,
            &expected.element_id,
            change.map(|change| change.groups).unwrap_or(ALL),
            None,
        )?;
        if let Some(l) = ctx
            .db
            .lease()
            .id()
            .find(key(&board_id, &expected.element_id))
        {
            if l.identity != ctx.sender() && l.expires_at > now(ctx) {
                return Err("Element has another editor lease".into());
            }
        }
        let mut next = if let Some(change) = change {
            let mut json = merge_groups(
                &serde_json::from_str(&current.json).map_err(|_| "Invalid current history JSON")?,
                &serde_json::from_str(&target.json).map_err(|_| "Invalid target history JSON")?,
                change.groups,
            )?;
            let mut next = current.clone();
            if change.groups & canvas_scene_core::STRUCTURE != 0 {
                next.deleted = target.deleted;
            }
            json["isDeleted"] = next.deleted.into();
            next.json = json.to_string();
            next
        } else {
            target.clone()
        };
        next.revision = current.revision + 1;
        prior_states.push(current);
        applied.push(next);
    }
    // Validate all inverse references against the entire resulting scene before changing anything.
    let mut live: HashSet<String> = active_elements(ctx, &board_id)
        .into_iter()
        .filter(|e| !e.deleted)
        .map(|e| e.element_id)
        .collect();
    for e in &applied {
        if e.deleted {
            live.remove(&e.element_id);
        } else {
            live.insert(e.element_id.clone());
        }
    }
    for e in applied.iter().filter(|e| !e.deleted) {
        validate_refs(
            &serde_json::from_str(&e.json).map_err(|_| "Invalid history JSON")?,
            &live,
        )?;
    }
    for e in active_elements(ctx, &board_id)
        .into_iter()
        .filter(|e| !e.deleted && !applied.iter().any(|a| a.id == e.id))
    {
        validate_refs(
            &serde_json::from_str(&e.json).map_err(|_| "Invalid current JSON")?,
            &live,
        )
        .map_err(|_| "Undo conflict: newer objects reference the affected object")?;
    }
    let resulting_bytes: usize = active_elements(ctx, &board_id)
        .into_iter()
        .filter(|e| !applied.iter().any(|a| a.id == e.id))
        .map(|e| e.json.len())
        .sum::<usize>()
        + applied.iter().map(|e| e.json.len()).sum::<usize>();
    let limits = resource_limits(ctx);
    if live.len() > limits.live_elements as usize || resulting_bytes > limits.scene_bytes as usize {
        return Err("Undo would exceed the board resource limits".into());
    }
    for e in &applied {
        write_element_fields(
            ctx,
            prior_states
                .iter()
                .find(|prior| prior.id == e.id)
                .ok_or("Missing inverse before state")?,
            e,
        )?;
        content_update_element(ctx, e.clone());
    }
    let next: Vec<_> = ctx
        .db
        .history()
        .board_id()
        .filter(&board_id)
        .filter(|x| {
            x.id != h.id
                && x.actor == ctx.sender()
                && x.undone == redoing
                && !archived(ctx, "history", &x.id)
        })
        .collect();
    for mut adjacent in next {
        let mut expected: Vec<Element> = serde_json::from_str(if redoing {
            &adjacent.before_json
        } else {
            &adjacent.after_json
        })
        .map_err(|_| "Invalid adjacent history")?;
        if let (Some(changes), Some(mut adjacent_fields)) = (
            &field_history,
            ctx.db.field_history().id().find(&adjacent.id),
        ) {
            let mut fields: Vec<FieldHistoryChange> =
                serde_json::from_str(&adjacent_fields.changes_json)
                    .map_err(|_| "Invalid adjacent field history")?;
            for field in &mut fields {
                if let (Some(change), Some(result), Some(expected_element)) = (
                    changes.iter().find(|change| change.id == field.id),
                    applied.iter().find(|e| e.id == field.id),
                    expected.iter().find(|e| e.id == field.id),
                ) {
                    let original_target = if redoing {
                        &change.after
                    } else {
                        &change.before
                    };
                    let actual = element_revisions(ctx, result);
                    let expected_json = serde_json::from_str(&expected_element.json)
                        .map_err(|_| "Invalid adjacent field JSON")?;
                    let result_json = serde_json::from_str(&result.json)
                        .map_err(|_| "Invalid inverse result JSON")?;
                    if redoing {
                        field.before.rebase_matching(
                            original_target,
                            &actual,
                            &expected_json,
                            &result_json,
                        );
                    } else {
                        field.after.rebase_matching(
                            original_target,
                            &actual,
                            &expected_json,
                            &result_json,
                        );
                    }
                }
            }
            adjacent_fields.changes_json =
                serde_json::to_string(&fields).map_err(|_| "Invalid rebased field history")?;
            content_update_field_history(ctx, adjacent_fields);
        }
        for target in &mut expected {
            if let Some(e) = applied.iter().find(|e| e.id == target.id) {
                let old_target = desired.iter().find(|d| d.id == target.id).unwrap();
                if target.revision == old_target.revision
                    && target.json == e.json
                    && target.deleted == e.deleted
                {
                    target.revision = e.revision;
                }
            }
        }
        if redoing {
            adjacent.before_json = serde_json::to_string(&expected).unwrap();
        } else {
            adjacent.after_json = serde_json::to_string(&expected).unwrap();
        }
        content_update_history(ctx, adjacent);
    }
    if redoing {
        h.after_json = serde_json::to_string(&applied).unwrap();
    } else {
        h.before_json = serde_json::to_string(&applied).unwrap();
    }
    if let Some(changes) = field_history.as_mut() {
        for change in changes.iter_mut() {
            if let Some(result) = applied.iter().find(|e| e.id == change.id) {
                if redoing {
                    change.after = element_revisions(ctx, result);
                } else {
                    change.before = element_revisions(ctx, result);
                }
            }
        }
        let mut fields = ctx
            .db
            .field_history()
            .id()
            .find(&h.id)
            .ok_or("Missing field history")?;
        fields.changes_json =
            serde_json::to_string(changes).map_err(|_| "Invalid inverse field history")?;
        content_update_field_history(ctx, fields);
    }
    h.undone = !redoing;
    h.sequence = b.revision + 1;
    content_update_history(ctx, h);
    record(ctx, &board_id, &op_id);
    touch(ctx, b, if redoing { "Redo" } else { "Undo" })?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn undo(
    ctx: &ReducerContext,
    board_id: String,
    op_id: String,
    issued_at: i64,
) -> Result<(), String> {
    inverse(ctx, board_id, op_id, issued_at, false)
}
#[spacetimedb::reducer]
pub fn redo(
    ctx: &ReducerContext,
    board_id: String,
    op_id: String,
    issued_at: i64,
) -> Result<(), String> {
    inverse(ctx, board_id, op_id, issued_at, true)
}
#[spacetimedb::reducer]
pub fn acquire_lease(
    ctx: &ReducerContext,
    board_id: String,
    element_id: String,
) -> Result<(), String> {
    access(ctx, &board_id, 3, true)?;
    id_valid(&element_id)?;
    check_edit_lease(ctx, &board_id, &element_id, None)?;
    let id = key(&board_id, &element_id);
    if let Some(l) = ctx.db.lease().id().find(&id) {
        if l.identity != ctx.sender() && l.expires_at > now(ctx) {
            return Err("Another participant is editing this element".into());
        }
        ctx.db.lease().id().delete(&id);
    }
    ctx.db.lease().insert(Lease {
        id,
        board_id,
        element_id,
        identity: ctx.sender(),
        expires_at: now(ctx) + 15_000,
    });
    Ok(())
}
#[spacetimedb::reducer]
pub fn release_lease(
    ctx: &ReducerContext,
    board_id: String,
    element_id: String,
) -> Result<(), String> {
    let id = key(&board_id, &element_id);
    if let Some(l) = ctx.db.lease().id().find(&id) {
        if l.identity == ctx.sender() {
            ctx.db.lease().id().delete(id);
        }
    }
    Ok(())
}
fn check_edit_lease(
    ctx: &ReducerContext,
    board_id: &str,
    element_id: &str,
    session_id: Option<&str>,
) -> Result<(), String> {
    check_field_leases(ctx, board_id, element_id, ALL, session_id)
}
fn field_lease_key(board_id: &str, element_id: &str, group: u8) -> String {
    format!("fields:{}:{group}", key(board_id, element_id))
}
fn field_lease_scope(lease: &EditLease) -> u8 {
    [GEOMETRY, TEXT, STRUCTURE]
        .into_iter()
        .find(|group| lease.id == field_lease_key(&lease.board_id, &lease.element_id, *group))
        .unwrap_or(ALL)
}
fn check_field_leases(
    ctx: &ReducerContext,
    board_id: &str,
    element_id: &str,
    groups: u8,
    session_id: Option<&str>,
) -> Result<(), String> {
    let keys = std::iter::once(key(board_id, element_id)).chain(
        [GEOMETRY, TEXT, STRUCTURE]
            .into_iter()
            .filter(|group| groups & STRUCTURE != 0 || *group == STRUCTURE || groups & group != 0)
            .map(|group| field_lease_key(board_id, element_id, group)),
    );
    for id in keys {
        if let Some(lease) = ctx.db.edit_lease().id().find(id) {
            if lease.expires_at > now(ctx)
                && (lease.identity != ctx.sender() || session_id != Some(lease.session_id.as_str()))
            {
                return Err(format!(
                    "{} is editing an affected field in another session",
                    lease.name
                ));
            }
        }
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn acquire_field_leases(
    ctx: &ReducerContext,
    board_id: String,
    session_id: String,
    targets: Vec<FieldLeaseTarget>,
) -> Result<(), String> {
    access(ctx, &board_id, 3, true)?;
    id_valid(&session_id)?;
    if targets.is_empty() || targets.len() > 500 {
        return Err("Acquire 1..500 field lease targets".into());
    }
    for target in &targets {
        id_valid(&target.element_id)?;
        if target.groups == 0 || target.groups & !ALL != 0 {
            return Err("Invalid field lease groups".into());
        }
        ctx.db
            .element()
            .id()
            .find(active_element_key(ctx, &board_id, &target.element_id))
            .filter(|e| !e.deleted)
            .ok_or("Field lease target unavailable")?;
        check_field_leases(
            ctx,
            &board_id,
            &target.element_id,
            target.groups,
            Some(&session_id),
        )?;
        if ctx
            .db
            .lease()
            .id()
            .find(key(&board_id, &target.element_id))
            .map(|l| l.identity != ctx.sender() && l.expires_at > now(ctx))
            .unwrap_or(false)
        {
            return Err("Another participant holds an object lease".into());
        }
    }
    for target in targets {
        for group in [GEOMETRY, TEXT, STRUCTURE]
            .into_iter()
            .filter(|group| target.groups & group != 0)
        {
            let lease = EditLease {
                id: field_lease_key(&board_id, &target.element_id, group),
                board_id: board_id.clone(),
                element_id: target.element_id.clone(),
                identity: ctx.sender(),
                session_id: session_id.clone(),
                name: name(ctx),
                expires_at: now(ctx) + 15_000,
            };
            if ctx.db.edit_lease().id().find(&lease.id).is_some() {
                ctx.db.edit_lease().id().update(lease);
            } else {
                ctx.db.edit_lease().insert(lease);
            }
        }
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn release_field_leases(
    ctx: &ReducerContext,
    board_id: String,
    session_id: String,
    targets: Vec<FieldLeaseTarget>,
) -> Result<(), String> {
    id_valid(&session_id)?;
    if targets.len() > 500 {
        return Err("Release at most 500 field lease targets".into());
    }
    for target in targets {
        id_valid(&target.element_id)?;
        if target.groups == 0 || target.groups & !ALL != 0 {
            return Err("Invalid field lease groups".into());
        }
        for group in [GEOMETRY, TEXT, STRUCTURE]
            .into_iter()
            .filter(|group| target.groups & group != 0)
        {
            let id = field_lease_key(&board_id, &target.element_id, group);
            if ctx
                .db
                .edit_lease()
                .id()
                .find(&id)
                .map(|lease| lease.identity == ctx.sender() && lease.session_id == session_id)
                .unwrap_or(false)
            {
                ctx.db.edit_lease().id().delete(id);
            }
        }
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn acquire_edit_leases(
    ctx: &ReducerContext,
    board_id: String,
    session_id: String,
    element_ids: Vec<String>,
) -> Result<(), String> {
    access(ctx, &board_id, 3, true)?;
    id_valid(&session_id)?;
    if element_ids.is_empty() || element_ids.len() > 500 {
        return Err("Acquire 1..500 editing leases".into());
    }
    let mut unique = HashSet::new();
    // Validate the complete set before acquiring any object; reducer rollback is atomic.
    for element_id in &element_ids {
        id_valid(element_id)?;
        if !unique.insert(element_id) {
            return Err("Duplicate editing lease target".into());
        }
        ctx.db
            .element()
            .id()
            .find(active_element_key(ctx, &board_id, element_id))
            .filter(|e| !e.deleted)
            .ok_or("Editing lease target unavailable")?;
        check_edit_lease(ctx, &board_id, element_id, Some(&session_id))?;
        if ctx
            .db
            .lease()
            .id()
            .find(key(&board_id, element_id))
            .map(|l| l.identity != ctx.sender() && l.expires_at > now(ctx))
            .unwrap_or(false)
        {
            return Err("Another participant is editing this object".into());
        }
    }
    for element_id in element_ids {
        let lease = EditLease {
            id: key(&board_id, &element_id),
            board_id: board_id.clone(),
            element_id,
            identity: ctx.sender(),
            session_id: session_id.clone(),
            name: name(ctx),
            expires_at: now(ctx) + 15_000,
        };
        if ctx.db.edit_lease().id().find(&lease.id).is_some() {
            ctx.db.edit_lease().id().update(lease);
        } else {
            ctx.db.edit_lease().insert(lease);
        }
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn release_edit_leases(
    ctx: &ReducerContext,
    board_id: String,
    session_id: String,
    element_ids: Vec<String>,
) -> Result<(), String> {
    id_valid(&session_id)?;
    if element_ids.len() > 500 {
        return Err("Release at most 500 editing leases".into());
    }
    for element_id in element_ids {
        let id = key(&board_id, &element_id);
        if ctx
            .db
            .edit_lease()
            .id()
            .find(&id)
            .map(|l| l.identity == ctx.sender() && l.session_id == session_id)
            .unwrap_or(false)
        {
            ctx.db.edit_lease().id().delete(id);
        }
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn update_presence(
    ctx: &ReducerContext,
    board_id: String,
    x: f64,
    y: f64,
    selected_ids: Vec<String>,
) -> Result<(), String> {
    access(ctx, &board_id, 1, false)?;
    if !x.is_finite() || !y.is_finite() || selected_ids.len() > 100 {
        return Err("Invalid presence".into());
    }
    for id in &selected_ids {
        id_valid(id)?;
    }
    let id = key(&board_id, &actor(ctx));
    let p = Presence {
        id: id.clone(),
        identity: ctx.sender(),
        board_id,
        name: name(ctx),
        x,
        y,
        selected_ids,
        updated_at: now(ctx),
    };
    if ctx.db.presence().id().find(&id).is_some() {
        ctx.db.presence().id().update(p);
    } else {
        ctx.db.presence().insert(p);
    }
    Ok(())
}
#[spacetimedb::reducer(client_disconnected)]
fn disconnected(_ctx: &ReducerContext) {
    // Presence and leases belong to an identity, which can have several tabs and
    // short-lived HTTP calls. One connection closing must not erase another
    // connection's editing lease. The scheduled TTL cleanup handles disconnects.
}
#[spacetimedb::reducer]
pub fn add_comment(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    body: String,
    x: f64,
    y: f64,
    element_id: String,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 2, true)?;
    id_valid(&id)?;
    bounded(&body, 8000)?;
    if !x.is_finite() || !y.is_finite() {
        return Err("Invalid coordinates".into());
    }
    if !element_id.is_empty() {
        ctx.db
            .element()
            .id()
            .find(active_element_key(ctx, &board_id, &element_id))
            .filter(|e| !e.deleted)
            .ok_or("Anchor unavailable")?;
    }
    if ctx.db.comment().id().find(&id).is_some() {
        return Err("Comment ID exists".into());
    }
    check_comment_creation(ctx, &board_id, body.len())?;
    content_insert_comment(
        ctx,
        Comment {
            id,
            board_id,
            author_id: ctx.sender(),
            author_name: name(ctx),
            body,
            x,
            y,
            element_id,
            resolved: false,
            created_at: now(ctx),
        },
    );
    touch(ctx, b, "Comment added")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn reply_to_comment(
    ctx: &ReducerContext,
    thread_id: String,
    id: String,
    body: String,
) -> Result<(), String> {
    let thread = ctx
        .db
        .comment()
        .id()
        .find(&thread_id)
        .ok_or("Comment unavailable")?;
    let b = access(ctx, &thread.board_id, 2, true)?;
    id_valid(&id)?;
    bounded(&body, 8000)?;
    if body.trim().is_empty() {
        return Err("Reply cannot be empty".into());
    }
    // Check current access before retries; a revoked author cannot probe a receipt.
    // A same-ID retry remains successful if the thread was resolved in the meantime.
    if let Some(existing) = ctx.db.comment_reply().id().find(&id) {
        if existing.thread_id == thread_id
            && existing.author_id == ctx.sender()
            && existing.body == body
        {
            return Ok(());
        }
        return Err("Reply ID exists".into());
    }
    if thread.resolved {
        return Err("Reopen the thread before replying".into());
    }
    if ctx
        .db
        .comment_reply()
        .thread_id()
        .filter(&thread_id)
        .take(200)
        .count()
        >= 200
        || ctx
            .db
            .comment_reply()
            .board_id()
            .filter(&thread.board_id)
            .take(5000)
            .count()
            >= 5000
    {
        return Err("Comment reply limit reached (200 per thread, 5000 per board)".into());
    }
    check_comment_creation(ctx, &thread.board_id, body.len())?;
    content_insert_comment_reply(
        ctx,
        CommentReply {
            id,
            board_id: thread.board_id,
            thread_id,
            author_id: ctx.sender(),
            author_name: name(ctx),
            body,
            created_at: now(ctx),
        },
    );
    touch(ctx, b, "Comment reply added")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn resolve_comment(ctx: &ReducerContext, id: String, resolved: bool) -> Result<(), String> {
    let mut c = ctx
        .db
        .comment()
        .id()
        .find(id)
        .ok_or("Comment unavailable")?;
    let b = access(ctx, &c.board_id, 2, true)?;
    c.resolved = resolved;
    content_update_comment(ctx, c);
    touch(ctx, b, "Comment resolution changed")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn grant_member(
    ctx: &ReducerContext,
    board_id: String,
    identity: Identity,
    role: String,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 4, true)?;
    share_role(&role)?;
    let workspace_id = board_workspace_id(ctx, &board_id);
    if !workspace_id.is_empty()
        && ctx
            .db
            .workspace_member()
            .id()
            .find(key(&workspace_id, &identity.to_hex().to_string()))
            .is_none()
    {
        return Err("Select a workspace member or use a guest invitation".into());
    }
    if is_blocked(ctx, identity) {
        return Err("Account disabled by the operator".into());
    }
    if identity == b.owner_id {
        return Err("Owner role is immutable".into());
    }
    if role_rank(&role) < 3 {
        remove_transient_member_state(ctx, &board_id, identity);
    }
    let id = key(&board_id, &identity.to_hex().to_string());
    let g = Grant {
        id: id.clone(),
        board_id,
        identity,
        name: ctx
            .db
            .profile()
            .identity()
            .find(identity)
            .map(|p| p.name)
            .unwrap_or_default(),
        role,
        expires_at: 0,
        invite_id: String::new(),
    };
    if ctx.db.grant().id().find(&id).is_some() {
        ctx.db.grant().id().update(g);
    } else {
        ctx.db.grant().insert(g);
    }
    touch(ctx, b, "Member access changed")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn revoke_member(
    ctx: &ReducerContext,
    board_id: String,
    identity: Identity,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 4, false)?;
    ctx.db
        .grant()
        .id()
        .delete(key(&board_id, &identity.to_hex().to_string()));
    remove_transient_member_state(ctx, &board_id, identity);
    touch(ctx, b, "Member access revoked")?;
    Ok(())
}
fn remove_transient_member_state(ctx: &ReducerContext, board_id: &String, identity: Identity) {
    for lease in ctx
        .db
        .edit_lease()
        .board_id()
        .filter(board_id)
        .filter(|l| l.identity == identity)
    {
        ctx.db.edit_lease().id().delete(lease.id);
    }
    for l in ctx
        .db
        .lease()
        .board_id()
        .filter(board_id)
        .filter(|l| l.identity == identity)
    {
        ctx.db.lease().id().delete(l.id);
    }
    ctx.db
        .presence()
        .id()
        .delete(key(board_id, &identity.to_hex().to_string()));
    content_delete_draft(ctx, key(board_id, &identity.to_hex().to_string()));
}
fn token_hash(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}
#[spacetimedb::reducer]
pub fn create_invite(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    token: String,
    role: String,
    hours: u32,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 4, true)?;
    id_valid(&id)?;
    share_role(&role)?;
    if token.len() < 43 || token.len() > 512 || hours == 0 || hours > 720 {
        return Err("Invite requires a random >=32-byte token and 1..720 hours".into());
    }
    if ctx.db.invitation().id().find(&id).is_some() {
        return Err("Invite ID exists".into());
    }
    let hash = token_hash(&token);
    if ctx.db.invitation().iter().any(|i| i.token_hash == hash) {
        return Err("Invite token reused".into());
    }
    ctx.db.invitation().insert(Invitation {
        id,
        board_id,
        token_hash: hash,
        role,
        expires_at: now(ctx) + hours as i64 * 3_600_000,
        revoked: false,
    });
    touch(ctx, b, "Invitation created")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn revoke_invite(ctx: &ReducerContext, id: String) -> Result<(), String> {
    let mut i = ctx
        .db
        .invitation()
        .id()
        .find(&id)
        .ok_or("Invite unavailable")?;
    let b = access(ctx, &i.board_id, 4, false)?;
    i.revoked = true;
    ctx.db.invitation().id().update(i);
    for g in ctx.db.grant().iter().filter(|g| g.invite_id == id) {
        remove_transient_member_state(ctx, &g.board_id, g.identity);
        ctx.db.grant().id().delete(g.id);
    }
    touch(ctx, b, "Invitation revoked")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn redeem_invite(ctx: &ReducerContext, token: String) -> Result<(), String> {
    trusted_participant(ctx)?;
    bounded(&token, 512)?;
    let hash = token_hash(&token);
    let i = ctx
        .db
        .invitation()
        .iter()
        .find(|i| i.token_hash == hash && !i.revoked && i.expires_at > now(ctx))
        .ok_or("Invite expired, revoked, or invalid")?;
    let b = ctx
        .db
        .board()
        .id()
        .find(&i.board_id)
        .filter(|b| !b.archived)
        .ok_or("Board unavailable")?;
    if b.owner_id == ctx.sender() {
        return Ok(());
    }
    let id = key(&i.board_id, &actor(ctx));
    if let Some(g) = ctx.db.grant().id().find(&id) {
        if g.expires_at == 0
            || (g.expires_at > now(ctx) && role_rank(&g.role) >= role_rank(&i.role))
        {
            return Ok(());
        }
        ctx.db.grant().id().delete(&id);
    }
    ctx.db.grant().insert(Grant {
        id,
        board_id: i.board_id,
        identity: ctx.sender(),
        name: name(ctx),
        role: i.role,
        expires_at: i.expires_at,
        invite_id: i.id,
    });
    touch(ctx, b, "Invitation redeemed")?;
    Ok(())
}
fn snapshot_insert(
    ctx: &ReducerContext,
    b: &Board,
    id: String,
    label: String,
) -> Result<(), String> {
    id_valid(&id)?;
    bounded(&label, 200)?;
    if ctx.db.snapshot().id().find(&id).is_some() {
        return Err("Snapshot ID exists".into());
    }
    let elements: Vec<_> = active_elements(ctx, &b.id).into_iter().collect();
    if elements.len() > 10000 {
        return Err("Checkpoint exceeds retained element limit".into());
    }
    content_insert_snapshot(
        ctx,
        Snapshot {
            id,
            board_id: b.id.clone(),
            label,
            created_at: now(ctx),
            author_name: name(ctx),
            elements_json: serde_json::to_string(&elements)
                .map_err(|_| "Snapshot encoding failed")?,
        },
    );
    Ok(())
}
#[spacetimedb::reducer]
pub fn save_snapshot(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    label: String,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    snapshot_insert(ctx, &b, id, label)?;
    touch(ctx, b, "Checkpoint saved")?;
    Ok(())
}
/// Renames a checkpoint; anyone who can edit the board can rename it.
#[spacetimedb::reducer]
pub fn rename_snapshot(ctx: &ReducerContext, id: String, label: String) -> Result<(), String> {
    let s = ctx
        .db
        .snapshot()
        .id()
        .find(&id)
        .ok_or("Checkpoint unavailable")?;
    access(ctx, &s.board_id, 3, true)?;
    let label = label.trim().to_string();
    if label.is_empty() {
        return Err("Give the checkpoint a name".into());
    }
    bounded(&label, 200)?;
    content_update_snapshot(ctx, Snapshot { label, ..s });
    Ok(())
}
#[spacetimedb::reducer]
pub fn restore_snapshot(
    ctx: &ReducerContext,
    id: String,
    op_id: String,
    issued_at: i64,
) -> Result<(), String> {
    let s = ctx
        .db
        .snapshot()
        .id()
        .find(id)
        .ok_or("Checkpoint unavailable")?;
    let b = access(ctx, &s.board_id, 3, true)?;
    if retry(ctx, &b.id, &op_id, issued_at)? {
        return Ok(());
    }
    if ctx
        .db
        .lease()
        .board_id()
        .filter(&b.id)
        .any(|l| l.identity != ctx.sender() && l.expires_at > now(ctx))
        || ctx
            .db
            .edit_lease()
            .board_id()
            .filter(&b.id)
            .any(|l| l.expires_at > now(ctx))
    {
        return Err(
            "Checkpoint restore requires other active editors to finish their leases".into(),
        );
    }
    let desired: Vec<Element> =
        serde_json::from_str(&s.elements_json).map_err(|_| "Invalid snapshot")?;
    let mut seen = HashSet::new();
    let mut replacement = Vec::new();
    for mut e in desired {
        if e.board_id != b.id || !seen.insert(e.element_id.clone()) {
            return Err("Invalid snapshot element identity".into());
        }
        e.id = active_element_key(ctx, &b.id, &e.element_id);
        e.revision = ctx
            .db
            .element()
            .id()
            .find(&e.id)
            .map(|old| old.revision)
            .unwrap_or(0)
            + 1;
        replacement.push(e);
    }
    for mut e in active_elements(ctx, &b.id)
        .into_iter()
        .filter(|e| !seen.contains(&e.element_id))
    {
        e.deleted = true;
        e.revision += 1;
        let mut v: serde_json::Value =
            serde_json::from_str(&e.json).map_err(|_| "Invalid element JSON")?;
        v["isDeleted"] = true.into();
        e.json = v.to_string();
        replacement.push(e);
    }
    let live: HashSet<_> = replacement
        .iter()
        .filter(|e| !e.deleted)
        .map(|e| e.element_id.clone())
        .collect();
    let limits = resource_limits(ctx);
    if live.len() > limits.live_elements as usize
        || replacement.len() > limits.retained_elements as usize
        || replacement.iter().map(|e| e.json.len()).sum::<usize>() > limits.scene_bytes as usize
    {
        return Err("Restored scene would exceed board resource limits".into());
    }
    for e in replacement.iter().filter(|e| !e.deleted) {
        validate_json(&e.element_id, &e.json)?;
        let v: serde_json::Value =
            serde_json::from_str(&e.json).map_err(|_| "Invalid snapshot JSON")?;
        validate_refs(&v, &live)?;
        if v.get("type").and_then(|v| v.as_str()) == Some("image") {
            let asset_id = v
                .get("fileId")
                .and_then(|v| v.as_str())
                .ok_or("Snapshot image missing asset")?;
            if ctx
                .db
                .asset()
                .id()
                .find(asset_id.to_string())
                .map(|a| a.board_id)
                != Some(b.id.clone())
            {
                return Err("Snapshot image asset unavailable".into());
            }
        }
    }
    snapshot_insert(
        ctx,
        &b,
        format!("pre-{}-{}", b.revision, now(ctx)),
        "Before checkpoint restore".into(),
    )?;
    for e in replacement {
        set_element_revisions(ctx, &e, FieldRevisions::uniform(e.revision));
        if ctx.db.element().id().find(&e.id).is_some() {
            content_update_element(ctx, e);
        } else {
            content_insert_element(ctx, e);
        }
    }
    for mut c in ctx
        .db
        .comment()
        .board_id()
        .filter(&b.id)
        .filter(|c| !c.element_id.is_empty() && !live.contains(&c.element_id))
    {
        c.element_id.clear();
        content_update_comment(ctx, c);
    }
    for h in ctx.db.history().board_id().filter(&b.id) {
        archive_history(ctx, &h);
    }
    for l in ctx.db.lease().board_id().filter(&b.id) {
        ctx.db.lease().id().delete(l.id);
    }
    record(ctx, &b.id, &op_id);
    touch(ctx, b, "Checkpoint restored")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn set_timer(ctx: &ReducerContext, board_id: String, seconds: u32) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    if seconds > 86400 {
        return Err("Timer maximum is 24 hours".into());
    }
    let mut w = workshop_for(ctx, &board_id);
    w.timer_ends_at = now(ctx) + seconds as i64 * 1000;
    w.timer_running = seconds > 0;
    ctx.db.workshop().board_id().update(w);
    touch(ctx, b, "Timer changed")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn start_voting(ctx: &ReducerContext, board_id: String, budget: u32) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    if budget == 0 || budget > 100 {
        return Err("Vote budget must be 1..100".into());
    }
    let mut w = workshop_for(ctx, &board_id);
    w.voting_round += 1;
    w.voting_open = true;
    w.vote_budget = budget;
    for v in ctx.db.vote().board_id().filter(&board_id) {
        ctx.db.vote().id().delete(v.id);
    }
    ctx.db.workshop().board_id().update(w);
    touch(ctx, b, "Voting started")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn end_voting(ctx: &ReducerContext, board_id: String) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    let mut w = workshop_for(ctx, &board_id);
    w.voting_open = false;
    ctx.db.workshop().board_id().update(w);
    touch(ctx, b, "Voting ended")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn cast_vote(
    ctx: &ReducerContext,
    board_id: String,
    element_id: String,
    id: String,
) -> Result<(), String> {
    access(ctx, &board_id, 2, true)?;
    id_valid(&id)?;
    if let Some(v) = ctx.db.vote().id().find(&id) {
        if v.voter_id == ctx.sender() && v.board_id == board_id && v.element_id == element_id {
            return Ok(());
        }
        return Err("Vote ID collision".into());
    }
    let w = workshop_for(ctx, &board_id);
    if !w.voting_open {
        return Err("Voting is closed".into());
    }
    ctx.db
        .element()
        .id()
        .find(active_element_key(ctx, &board_id, &element_id))
        .filter(|e| !e.deleted)
        .ok_or("Vote target unavailable")?;
    if ctx
        .db
        .vote()
        .board_id()
        .filter(&board_id)
        .filter(|v| v.voter_id == ctx.sender() && v.round == w.voting_round)
        .count()
        >= w.vote_budget as usize
    {
        return Err("Vote budget exhausted".into());
    }
    ctx.db.vote().insert(Vote {
        id,
        board_id,
        voter_id: ctx.sender(),
        element_id,
        round: w.voting_round,
    });
    Ok(())
}
#[spacetimedb::reducer]
pub fn set_private_writing(
    ctx: &ReducerContext,
    board_id: String,
    enabled: bool,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    let mut w = workshop_for(ctx, &board_id);
    w.private_writing = enabled;
    ctx.db.workshop().board_id().update(w);
    touch(ctx, b, "Private writing changed")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn save_draft(ctx: &ReducerContext, board_id: String, body: String) -> Result<(), String> {
    access(ctx, &board_id, 2, true)?;
    bounded(&body, 8000)?;
    if !workshop_for(ctx, &board_id).private_writing {
        return Err("Private writing is closed".into());
    }
    let id = key(&board_id, &actor(ctx));
    let d = Draft {
        id: id.clone(),
        board_id,
        author_id: ctx.sender(),
        body,
    };
    if ctx.db.draft().id().find(&id).is_some() {
        content_update_draft(ctx, d);
    } else {
        content_insert_draft(ctx, d);
    }
    check_content_budget(ctx)?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn reveal_drafts(ctx: &ReducerContext, board_id: String) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    let drafts: Vec<_> = ctx.db.draft().board_id().filter(&board_id).collect();
    let mut bottom: Option<f64> = None;
    let mut left: Option<f64> = None;
    for element in active_elements(ctx, &board_id)
        .into_iter()
        .filter(|e| !e.deleted)
    {
        let Ok(json) = serde_json::from_str::<serde_json::Value>(&element.json) else {
            continue;
        };
        if let (Some(x), Some(y)) = (json["x"].as_f64(), json["y"].as_f64()) {
            let width = json["width"].as_f64().unwrap_or_default().abs();
            let height = json["height"].as_f64().unwrap_or_default().abs();
            let radius = width.hypot(height) / 2.0;
            let edge = y + height / 2.0 + radius;
            let start = x + width / 2.0 - radius;
            if edge.is_finite() && start.is_finite() {
                bottom = Some(bottom.map_or(edge, |current| current.max(edge)));
                left = Some(left.map_or(start, |current| current.min(start)));
            }
        }
    }
    let (x, y) = (
        left.unwrap_or_default(),
        bottom.map_or(0.0, |edge| edge + 64.0),
    );
    let mut patches = Vec::new();
    for (n, d) in drafts.iter().enumerate() {
        // An expired or revoked participant's private text is never published later.
        if role_rank(&role_for(ctx, &b, d.author_id)) < 2 {
            continue;
        }
        let eid = format!("draft-{}-{}-{}", b.revision, n, now(ctx));
        let json=serde_json::json!({"id":eid,"type":"text","x":x + (n%5) as f64 * 260.0,"y":y + (n/5) as f64 * 180.0,"width":230,"height":120,"angle":0,"strokeColor":"#1e1e1e","backgroundColor":"transparent","fillStyle":"solid","strokeWidth":1,"strokeStyle":"solid","roughness":0,"opacity":100,"groupIds":[],"frameId":null,"index":null,"roundness":null,"seed":n+1,"version":1,"versionNonce":n+1,"isDeleted":false,"boundElements":null,"updated":now(ctx),"link":null,"locked":false,"text":d.body,"originalText":d.body,"fontSize":20,"fontFamily":1,"textAlign":"left","verticalAlign":"top","containerId":null,"autoResize":true,"lineHeight":1.25}).to_string();
        patches.push(ElementPatch {
            id: eid,
            json,
            expected_revision: 0,
            deleted: false,
        });
    }
    if !patches.is_empty() {
        commit_patches(ctx, &b, patches, None, None)?;
    }
    for d in drafts {
        content_delete_draft(ctx, d.id);
    }
    let mut w = workshop_for(ctx, &board_id);
    w.private_writing = false;
    ctx.db.workshop().board_id().update(w);
    touch(ctx, b, "Private drafts revealed")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn present_frame(
    ctx: &ReducerContext,
    board_id: String,
    frame_id: String,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    if !frame_id.is_empty() {
        let e = ctx
            .db
            .element()
            .id()
            .find(active_element_key(ctx, &board_id, &frame_id))
            .filter(|e| !e.deleted)
            .ok_or("Frame unavailable")?;
        let v: serde_json::Value =
            serde_json::from_str(&e.json).map_err(|_| "Invalid frame JSON")?;
        if v.get("type").and_then(|x| x.as_str()) != Some("frame") {
            return Err("Presentation target must be a frame".into());
        }
    }
    let mut w = workshop_for(ctx, &board_id);
    w.presenter_id = if frame_id.is_empty() {
        String::new()
    } else {
        actor(ctx)
    };
    w.frame_id = frame_id;
    ctx.db.workshop().board_id().update(w);
    touch(ctx, b, "Presentation changed")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn add_action_item(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    body: String,
    assignee: String,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 2, true)?;
    id_valid(&id)?;
    bounded(&body, 8000)?;
    bounded(&assignee, 200)?;
    if ctx.db.action_item().id().find(&id).is_some() {
        return Err("Action item ID exists".into());
    }
    content_insert_action_item(
        ctx,
        ActionItem {
            id,
            board_id,
            body,
            assignee,
            done: false,
        },
    );
    touch(ctx, b, "Action item added")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn toggle_action_item(ctx: &ReducerContext, id: String, done: bool) -> Result<(), String> {
    let mut a = ctx
        .db
        .action_item()
        .id()
        .find(id)
        .ok_or("Action item unavailable")?;
    let b = access(ctx, &a.board_id, 2, true)?;
    a.done = done;
    content_update_action_item(ctx, a);
    touch(ctx, b, "Action item updated")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn register_asset(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    mime_type: String,
    size: u64,
    sha256: String,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    id_valid(&id)?;
    if !matches!(
        mime_type.as_str(),
        "image/png" | "image/jpeg" | "image/gif" | "image/webp"
    ) || size > 20 * 1024 * 1024
        || sha256.len() != 64
        || !sha256.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err("Invalid asset metadata".into());
    }
    if let Some(a) = ctx.db.asset().id().find(&id) {
        if a.board_id == board_id && a.sha256 == sha256 && a.size == size {
            return Ok(());
        }
        return Err("Asset ID collision".into());
    }
    let upload = ctx
        .db
        .asset_upload()
        .id()
        .find(&id)
        .ok_or("Begin an upload before registering it")?;
    if ctx.db.upload_cleanup().id().find(&id).is_some()
        || upload.actor != ctx.sender()
        || upload.board_id != board_id
        || upload.mime_type != mime_type
        || upload.size != size
        || upload.sha256 != sha256
        || upload.expires_at <= now(ctx)
    {
        return Err("Upload reservation expired or does not match".into());
    }
    ctx.db.asset_upload().id().delete(&id);
    ctx.db.asset_origin().insert(AssetOrigin {
        id: id.clone(),
        identity: ctx.sender(),
    });
    ctx.db.asset().insert(Asset {
        id,
        board_id,
        mime_type,
        size,
        sha256,
    });
    touch(ctx, b, "Image uploaded")?;
    Ok(())
}
fn accessible_boards(ctx: &ViewContext) -> Vec<Board> {
    if view_organization_access(ctx) {
        let boards = ctx.db.board().archived();
        return boards
            .filter(false)
            .chain(
                boards
                    .filter(true)
                    .filter(|board| !view_role(ctx, board).is_empty()),
            )
            .collect();
    }
    let mut boards: Vec<Board> = ctx.db.board().owner_id().filter(ctx.sender()).collect();
    for grant in ctx.db.grant().identity().filter(ctx.sender()).filter(|g| {
        g.expires_at == 0
            || g.expires_at
                > ctx
                    .db
                    .clock()
                    .id()
                    .find(0)
                    .map(|c| c.now)
                    .unwrap_or(i64::MAX)
    }) {
        if let Some(board) = ctx.db.board().id().find(grant.board_id) {
            if board.owner_id != ctx.sender() {
                boards.push(board);
            }
        }
    }
    boards
        .into_iter()
        .filter(|b| !view_role(ctx, b).is_empty())
        .collect()
}
#[spacetimedb::view(accessor=my_profile,public)]
pub fn my_profile(ctx: &ViewContext) -> Option<Profile> {
    ctx.db.profile().identity().find(ctx.sender())
}
#[spacetimedb::view(accessor=my_boards,public)]
pub fn my_boards(ctx: &ViewContext) -> Vec<BoardView> {
    accessible_boards(ctx)
        .into_iter()
        .filter_map(|b| {
            let role = view_role(ctx, &b);
            if role.is_empty() {
                return None;
            }
            let favorite = ctx
                .db
                .favorite()
                .id()
                .find(key(&b.id, &ctx.sender().to_hex().to_string()))
                .is_some();
            Some(BoardView {
                generation_id: ctx
                    .db
                    .active_generation()
                    .board_id()
                    .find(b.id.clone())
                    .map(|g| g.generation_id)
                    .unwrap_or_default(),
                workspace_id: ctx
                    .db
                    .board_workspace()
                    .board_id()
                    .find(b.id.clone())
                    .map(|b| b.workspace_id)
                    .unwrap_or_default(),
                id: b.id,
                title: b.title,
                folder: b.folder,
                owner_id: b.owner_id,
                role,
                updated_at: b.updated_at,
                revision: b.revision,
                archived: b.archived,
                favorite,
            })
        })
        .collect()
}
#[spacetimedb::view(accessor=board_elements,public)]
pub fn board_elements(ctx: &ViewContext) -> Vec<Element> {
    accessible_boards(ctx)
        .iter()
        .filter(|board| role_rank(&view_role(ctx, board)) > 0)
        .flat_map(|board| view_elements(ctx, &board.id))
        .collect()
}
#[spacetimedb::view(accessor=board_element_fields,public)]
pub fn board_element_fields(ctx: &ViewContext) -> Vec<ElementFields> {
    accessible_boards(ctx)
        .iter()
        .filter(|board| role_rank(&view_role(ctx, board)) > 0)
        .flat_map(|board| view_elements(ctx, &board.id))
        .map(|element| {
            ctx.db
                .element_fields()
                .id()
                .find(&element.id)
                .unwrap_or_else(|| ElementFields {
                    id: element.id,
                    board_id: element.board_id,
                    element_id: element.element_id,
                    geometry: element.revision,
                    style: element.revision,
                    text: element.revision,
                    structure: element.revision,
                })
        })
        .collect()
}
#[spacetimedb::view(accessor=board_comments,public)]
pub fn board_comments(ctx: &ViewContext) -> Vec<Comment> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.comment().board_id().filter(&b.id))
        .filter(|r| visible(ctx, &r.board_id))
        .collect()
}
#[spacetimedb::view(accessor=board_comment_replies,public)]
pub fn board_comment_replies(ctx: &ViewContext) -> Vec<CommentReply> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.comment_reply().board_id().filter(&b.id))
        .filter(|r| visible(ctx, &r.board_id))
        .collect()
}
#[spacetimedb::view(accessor=server_clock,public)]
pub fn server_clock(ctx: &ViewContext) -> Option<Clock> {
    // Only server time is exposed, without access to the private clock table.
    ctx.db.clock().id().find(0)
}
#[spacetimedb::view(accessor=board_activity,public)]
pub fn board_activity(ctx: &ViewContext) -> Vec<Activity> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.activity().board_id().filter(&b.id))
        .filter(|r| visible(ctx, &r.board_id))
        .collect()
}
#[spacetimedb::view(accessor=board_grants,public)]
pub fn board_grants(ctx: &ViewContext) -> Vec<Grant> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.grant().board_id().filter(&b.id))
        .filter(|r| owner_view(ctx, &r.board_id))
        .collect()
}
#[spacetimedb::view(accessor=board_invitations,public)]
pub fn board_invitations(ctx: &ViewContext) -> Vec<InvitationView> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.invitation().board_id().filter(&b.id))
        .filter(|r| owner_view(ctx, &r.board_id))
        .map(|r| InvitationView {
            id: r.id,
            board_id: r.board_id,
            role: r.role,
            expires_at: r.expires_at,
            revoked: r.revoked,
        })
        .collect()
}
#[spacetimedb::view(accessor=board_presence,public)]
pub fn board_presence(ctx: &ViewContext) -> Vec<Presence> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.presence().board_id().filter(&b.id))
        .filter(|r| visible(ctx, &r.board_id))
        .collect()
}
#[spacetimedb::view(accessor=board_workshops,public)]
pub fn board_workshops(ctx: &ViewContext) -> Vec<Workshop> {
    accessible_boards(ctx)
        .into_iter()
        .filter_map(|b| ctx.db.workshop().board_id().find(b.id))
        .filter(|r| visible(ctx, &r.board_id))
        .collect()
}
#[spacetimedb::view(accessor=board_votes,public)]
pub fn board_votes(ctx: &ViewContext) -> Vec<Vote> {
    let mut votes = Vec::new();
    for board in accessible_boards(ctx) {
        let Some(workshop) = ctx
            .db
            .workshop()
            .board_id()
            .find(&board.id)
            .filter(|w| w.voting_open)
        else {
            continue;
        };
        votes.extend(
            ctx.db.vote().board_id().filter(&board.id).filter(|vote| {
                vote.round == workshop.voting_round && vote.voter_id == ctx.sender()
            }),
        );
    }
    votes
}
#[derive(SpacetimeType)]
pub struct VoteResult {
    pub id: String,
    pub board_id: String,
    pub element_id: String,
    pub count: u32,
}
#[spacetimedb::view(accessor=board_vote_results,public)]
pub fn board_vote_results(ctx: &ViewContext) -> Vec<VoteResult> {
    let mut results = Vec::new();
    for board in accessible_boards(ctx) {
        let Some(workshop) = ctx.db.workshop().board_id().find(&board.id) else {
            continue;
        };
        if workshop.voting_open {
            continue;
        }
        let mut totals = std::collections::BTreeMap::<String, u32>::new();
        for vote in ctx
            .db
            .vote()
            .board_id()
            .filter(&board.id)
            .filter(|v| v.round == workshop.voting_round)
        {
            *totals.entry(vote.element_id).or_default() += 1;
        }
        results.extend(totals.into_iter().map(|(element_id, count)| VoteResult {
            id: key(&board.id, &element_id),
            board_id: board.id.clone(),
            element_id,
            count,
        }));
    }
    results
}
#[spacetimedb::view(accessor=board_action_items,public)]
pub fn board_action_items(ctx: &ViewContext) -> Vec<ActionItem> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.action_item().board_id().filter(&b.id))
        .filter(|r| visible(ctx, &r.board_id))
        .collect()
}
#[spacetimedb::view(accessor=board_snapshots,public)]
pub fn board_snapshots(ctx: &ViewContext) -> Vec<SnapshotView> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.snapshot().board_id().filter(&b.id))
        .filter(|r| visible(ctx, &r.board_id))
        .map(|r| {
            let archive = ctx
                .db
                .archive_record()
                .id()
                .find(archive_id("snapshot", &r.id))
                .filter(|a| a.state != "pending");
            SnapshotView {
                archive_id: archive.as_ref().map(|a| a.id.clone()).unwrap_or_default(),
                sha256: archive.map(|a| a.sha256).unwrap_or_default(),
                id: r.id,
                board_id: r.board_id,
                label: r.label,
                created_at: r.created_at,
                author_name: r.author_name,
            }
        })
        .collect()
}
#[spacetimedb::view(accessor=my_drafts,public)]
pub fn my_drafts(ctx: &ViewContext) -> Vec<Draft> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.draft().board_id().filter(&b.id))
        .filter(|r| r.author_id == ctx.sender() && visible(ctx, &r.board_id))
        .collect()
}
#[spacetimedb::view(accessor=my_receipts,public)]
pub fn my_receipts(ctx: &ViewContext) -> Vec<Receipt> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.receipt().board_id().filter(&b.id))
        .filter(|r| r.actor == ctx.sender() && visible(ctx, &r.board_id))
        .collect()
}
#[spacetimedb::view(accessor=my_history,public)]
pub fn my_history(ctx: &ViewContext) -> Vec<HistoryView> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.history().board_id().filter(&b.id))
        .filter(|r| {
            ctx.db
                .archive_record()
                .id()
                .find(archive_id("history", &r.id))
                .is_none()
                && r.actor == ctx.sender()
                && visible(ctx, &r.board_id)
                && r.sequence
                    > ctx
                        .db
                        .active_generation()
                        .board_id()
                        .find(&r.board_id)
                        .map(|g| g.history_after)
                        .unwrap_or(0)
        })
        .map(|r| HistoryView {
            id: r.id,
            board_id: r.board_id,
            actor: r.actor,
            sequence: r.sequence,
            undone: r.undone,
        })
        .collect()
}
#[spacetimedb::view(accessor=board_assets,public)]
pub fn board_assets(ctx: &ViewContext) -> Vec<Asset> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.asset().board_id().filter(&b.id))
        .filter(|r| visible(ctx, &r.board_id))
        .collect()
}
#[spacetimedb::view(accessor=board_leases,public)]
pub fn board_leases(ctx: &ViewContext) -> Vec<Lease> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.lease().board_id().filter(&b.id))
        .filter(|r| visible(ctx, &r.board_id))
        .collect()
}
#[spacetimedb::view(accessor=board_edit_leases,public)]
pub fn board_edit_leases(ctx: &ViewContext) -> Vec<EditLease> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|b| ctx.db.edit_lease().board_id().filter(&b.id))
        .filter(|l| visible(ctx, &l.board_id))
        .collect()
}
#[spacetimedb::view(accessor=board_field_leases,public)]
pub fn board_field_leases(ctx: &ViewContext) -> Vec<FieldLeaseView> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|board| ctx.db.edit_lease().board_id().filter(&board.id))
        .filter(|lease| visible(ctx, &lease.board_id))
        .map(|lease| {
            let groups = field_lease_scope(&lease);
            FieldLeaseView {
                id: lease.id,
                board_id: lease.board_id,
                element_id: lease.element_id,
                identity: lease.identity,
                session_id: lease.session_id,
                name: lease.name,
                expires_at: lease.expires_at,
                groups,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn colliding_composite_ids_are_distinct() {
        assert_ne!(key("a:b", "c"), key("a", "b:c"));
    }
    #[test]
    fn stale_revision_cannot_resurrect_tombstone() {
        let e = Element {
            id: "x".into(),
            element_id: "e".into(),
            board_id: "b".into(),
            json: "{}".into(),
            revision: 7,
            deleted: true,
        };
        assert!(!revision_matches(Some(&e), 0));
        assert!(revision_matches(Some(&e), 7));
    }
    #[test]
    fn references_require_live_same_board_target() {
        let v = serde_json::json!({"startBinding":{"elementId":"secret"}});
        assert!(validate_refs(&v, &HashSet::new()).is_err());
    }
    #[test]
    fn deletion_removes_connector_and_text_references() {
        let mut v = serde_json::json!({"startBinding":{"elementId":"e"},"containerId":"e","boundElements":[{"id":"e"},{"id":"ok"}]});
        let deleted = HashSet::from(["e".into()]);
        assert!(clear_refs(&mut v, &deleted));
        assert!(v["startBinding"].is_null());
        assert!(v["containerId"].is_null());
        assert_eq!(v["boundElements"].as_array().unwrap().len(), 1);
    }
    #[test]
    fn json_id_spoofing_rejected() {
        assert!(validate_json("e", r#"{"id":"other"}"#).is_err());
        assert!(validate_json("e", r#"{"id":"e","type":"text"}"#).is_ok());
    }
    #[test]
    fn tokens_are_sha256_not_retained_plaintext() {
        let h = token_hash("random-invite-secret");
        assert_eq!(h.len(), 64);
        assert_ne!(h, "random-invite-secret");
        assert_eq!(h, token_hash("random-invite-secret"));
    }
    #[test]
    fn role_order_separates_comment_from_edit() {
        assert!(role_rank("commenter") < 3);
        assert!(role_rank("editor") >= 3);
        assert_eq!(role_rank("bogus"), 0);
        assert!(share_role("owner").is_err());
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod transaction_tests {
    use super::*;
    use spacetimedb::test_utils::{TestAuth, TestContext};
    fn auth(sub: &str) -> TestAuth {
        TestAuth::from_jwt_payload(
            serde_json::json!({"iss":"localhost","sub":sub,"aud":["spacetimedb"]}).to_string(),
            spacetimedb::ConnectionId::ZERO,
        )
        .unwrap()
    }
    fn setup() -> TestContext {
        let t = TestContext::new().unwrap();
        t.with_reducer_tx(TestAuth::internal(), |c| {
            init(c);
            configure_auth(c, "localhost".into(), "spacetimedb".into())
        })
        .unwrap();
        t.with_reducer_tx(auth("owner"), |c| {
            create_board(c, "b".into(), "Board".into())
        })
        .unwrap();
        t
    }
    fn patch(id: &str, rev: u64, text: &str) -> ElementPatch {
        ElementPatch {
            id: id.into(),
            json: serde_json::json!({"id":id,"type":"text","text":text}).to_string(),
            expected_revision: rev,
            deleted: false,
        }
    }
    #[test]
    fn private_board_blocks_guessed_ids() {
        let t = setup();
        let outsider = t.view_context(auth("outsider"));
        assert!(my_boards(&outsider).is_empty());
        assert!(board_elements(&outsider).is_empty());
        assert!(t
            .with_reducer_tx(auth("outsider"), |c| apply_scene(
                c,
                "b".into(),
                "op".into(),
                0,
                vec![patch("e", 0, "secret")]
            ))
            .is_err());
    }
    #[test]
    fn scene_retry_and_batch_conflict_are_atomic() {
        let t = setup();
        t.with_reducer_tx(auth("owner"), |c| {
            apply_scene(c, "b".into(), "one".into(), 0, vec![patch("e", 0, "first")])
        })
        .unwrap();
        t.with_reducer_tx(auth("owner"), |c| {
            apply_scene(c, "b".into(), "one".into(), 0, vec![patch("e", 0, "first")])
        })
        .unwrap();
        assert_eq!(t.db.element().count(), 1);
        assert_eq!(t.db.receipt().count(), 1);
        assert!(t
            .with_reducer_tx(auth("owner"), |c| apply_scene(
                c,
                "b".into(),
                "two".into(),
                0,
                vec![patch("new", 0, "new"), patch("e", 0, "stale")]
            ))
            .is_err());
        assert_eq!(t.db.element().count(), 1);
        assert_eq!(t.db.receipt().count(), 1);
    }
    #[test]
    fn undo_preserves_concurrent_edit_and_revocation_changes_view() {
        let t = setup();
        let editor = Identity::from_claims("localhost", "editor");
        t.with_reducer_tx(auth("owner"), |c| {
            grant_member(c, "b".into(), editor, "editor".into())
        })
        .unwrap();
        t.with_reducer_tx(auth("owner"), |c| {
            apply_scene(c, "b".into(), "one".into(), 0, vec![patch("e", 0, "first")])
        })
        .unwrap();
        t.with_reducer_tx(auth("editor"), |c| {
            apply_scene(
                c,
                "b".into(),
                "two".into(),
                0,
                vec![patch("e", 1, "theirs")],
            )
        })
        .unwrap();
        assert!(t
            .with_reducer_tx(auth("owner"), |c| undo(c, "b".into(), "undo".into(), 0))
            .is_err());
        let v = t.view_context(auth("editor"));
        assert_eq!(board_elements(&v).len(), 1);
        t.with_reducer_tx(auth("owner"), |c| revoke_member(c, "b".into(), editor))
            .unwrap();
        assert!(board_elements(&v).is_empty());
        assert!(t
            .with_reducer_tx(auth("editor"), |c| apply_scene(
                c,
                "b".into(),
                "three".into(),
                0,
                vec![patch("e", 2, "revoked")]
            ))
            .is_err());
    }
    #[test]
    fn own_undo_redo_and_private_drafts() {
        let t = setup();
        t.with_reducer_tx(auth("owner"), |c| {
            apply_scene(c, "b".into(), "one".into(), 0, vec![patch("e", 0, "first")])
        })
        .unwrap();
        t.with_reducer_tx(auth("owner"), |c| undo(c, "b".into(), "u".into(), 0))
            .unwrap();
        assert!(t.db.element().id().find(key("b", "e")).unwrap().deleted);
        t.with_reducer_tx(auth("owner"), |c| redo(c, "b".into(), "r".into(), 0))
            .unwrap();
        assert!(!t.db.element().id().find(key("b", "e")).unwrap().deleted);
        let editor = Identity::from_claims("localhost", "editor");
        t.with_reducer_tx(auth("owner"), |c| {
            grant_member(c, "b".into(), editor, "editor".into())
        })
        .unwrap();
        t.with_reducer_tx(auth("owner"), |c| set_private_writing(c, "b".into(), true))
            .unwrap();
        t.with_reducer_tx(auth("editor"), |c| {
            save_draft(c, "b".into(), "private".into())
        })
        .unwrap();
        assert!(my_drafts(&t.view_context(auth("owner"))).is_empty());
        assert_eq!(my_drafts(&t.view_context(auth("editor"))).len(), 1);
        t.with_reducer_tx(auth("owner"), |c| reveal_drafts(c, "b".into()))
            .unwrap();
        assert_eq!(t.db.draft().count(), 0);
        assert_eq!(t.db.element().count(), 2);
    }
    #[test]
    fn invites_expire_and_vote_budget_is_transactional() {
        let t = setup();
        let token = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ123456789";
        t.with_reducer_tx(auth("owner"), |c| {
            create_invite(
                c,
                "b".into(),
                "i".into(),
                token.into(),
                "commenter".into(),
                1,
            )
        })
        .unwrap();
        t.with_reducer_tx(auth("guest"), |c| redeem_invite(c, token.into()))
            .unwrap();
        t.with_reducer_tx(auth("owner"), |c| {
            apply_scene(c, "b".into(), "one".into(), 0, vec![patch("e", 0, "first")])
        })
        .unwrap();
        t.with_reducer_tx(auth("owner"), |c| start_voting(c, "b".into(), 1))
            .unwrap();
        t.with_reducer_tx(auth("guest"), |c| {
            cast_vote(c, "b".into(), "e".into(), "v1".into())
        })
        .unwrap();
        assert!(t
            .with_reducer_tx(auth("guest"), |c| cast_vote(
                c,
                "b".into(),
                "e".into(),
                "v2".into()
            ))
            .is_err());
        assert_eq!(t.db.vote().count(), 1);
        t.clock
            .set(spacetimedb::Timestamp::from_micros_since_unix_epoch(
                3_600_001_000,
            ));
        t.with_reducer_tx(TestAuth::internal(), |c| {
            tick(
                c,
                TickSchedule {
                    scheduled_id: 1,
                    scheduled_at: std::time::Duration::from_secs(1).into(),
                },
            )
        })
        .unwrap();
        assert!(my_boards(&t.view_context(auth("guest"))).is_empty());
    }
    #[test]
    fn snapshot_restores_atomically_and_preserves_previous_state() {
        let t = setup();
        t.with_reducer_tx(auth("owner"), |c| {
            apply_scene(c, "b".into(), "one".into(), 0, vec![patch("e", 0, "first")])
        })
        .unwrap();
        t.with_reducer_tx(auth("owner"), |c| {
            save_snapshot(c, "b".into(), "snap".into(), "Checkpoint".into())
        })
        .unwrap();
        t.with_reducer_tx(auth("owner"), |c| {
            apply_scene(
                c,
                "b".into(),
                "two".into(),
                0,
                vec![patch("e", 1, "second")],
            )
        })
        .unwrap();
        t.with_reducer_tx(auth("owner"), |c| {
            restore_snapshot(c, "snap".into(), "restore".into(), 0)
        })
        .unwrap();
        assert!(t
            .db
            .element()
            .id()
            .find(key("b", "e"))
            .unwrap()
            .json
            .contains("first"));
        assert_eq!(t.db.snapshot().count(), 2);
        assert_eq!(t.db.history().count(), 0);
    }
}
