// Included in the module root so generated table accessors share the same scope.
#[spacetimedb::table(accessor=admission)]
pub struct Admission {
    #[primary_key]
    pub id: u8,
    pub invite_only: bool,
}
#[spacetimedb::table(accessor=enrollment)]
pub struct Enrollment {
    #[primary_key]
    pub identity: Identity,
    pub role: String,
}
/// A one-time link that makes whoever opens it an instance administrator.
/// Only the hash is stored; the operator creates it with the publisher key.
#[spacetimedb::table(accessor=admin_claim)]
pub struct AdminClaim {
    #[primary_key]
    pub token_hash: String,
    pub expires_at: i64,
}
#[derive(SpacetimeType)]
pub struct AdmissionView {
    pub invite_only: bool,
    pub admitted: bool,
    pub admin: bool,
    pub blocked: bool,
}
#[spacetimedb::table(accessor=workspace)]
#[derive(Clone)]
pub struct Workspace {
    #[primary_key]
    pub id: String,
    pub name: String,
    pub owner_id: Identity,
    pub created_at: i64,
}
#[spacetimedb::table(accessor=workspace_member)]
pub struct WorkspaceMember {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub workspace_id: String,
    #[index(btree)]
    pub identity: Identity,
    pub role: String,
}
#[derive(SpacetimeType)]
pub struct MemberView {
    pub id: String,
    pub workspace_id: String,
    pub identity: Identity,
    pub name: String,
    pub role: String,
}
#[spacetimedb::table(accessor=workspace_invite)]
pub struct WorkspaceInvite {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub workspace_id: String,
    pub token_hash: String,
    pub name: String,
    pub target: Vec<Identity>,
    pub role: String,
    pub expires_at: i64,
    pub revoked: bool,
    pub redeemed_by: Vec<Identity>,
}
#[derive(SpacetimeType)]
pub struct WorkspaceInviteView {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub target: Vec<Identity>,
    pub role: String,
    pub expires_at: i64,
    pub revoked: bool,
    pub redeemed: bool,
}
#[spacetimedb::table(accessor=board_workspace)]
pub struct BoardWorkspace {
    #[primary_key]
    pub board_id: String,
    #[index(btree)]
    pub workspace_id: String,
}
#[spacetimedb::table(accessor=folder)]
pub struct WorkspaceFolder {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub workspace_id: String,
    #[index(btree)]
    pub owner_id: Identity,
    pub name: String,
}
fn is_blocked(ctx: &ReducerContext, identity: Identity) -> bool {
    ctx.db
        .enrollment()
        .identity()
        .find(identity)
        .map(|m| m.role == "blocked")
        .unwrap_or(false)
}
fn admitted(ctx: &ReducerContext) -> Result<(), String> {
    trusted(ctx)?;
    if is_blocked(ctx, ctx.sender()) {
        return Err("Account disabled by the operator".into());
    }
    if ctx
        .db
        .admission()
        .id()
        .find(0)
        .map(|a| a.invite_only)
        .unwrap_or(false)
        && ctx.db.enrollment().identity().find(ctx.sender()).is_none()
    {
        return Err("An instance or workspace invitation is required".into());
    }
    Ok(())
}
fn workspace_role(ctx: &ReducerContext, id: &str) -> String {
    if is_blocked(ctx, ctx.sender()) {
        return String::new();
    }
    ctx.db
        .workspace_member()
        .id()
        .find(key(id, &actor(ctx)))
        .map(|m| m.role)
        .unwrap_or_default()
}
fn workspace_access(ctx: &ReducerContext, id: &str, admin: bool) -> Result<Workspace, String> {
    let role = workspace_role(ctx, id);
    if role.is_empty() || (admin && role != "admin") {
        return Err("Workspace permission denied".into());
    }
    ctx.db
        .workspace()
        .id()
        .find(id.to_string())
        .ok_or("Workspace unavailable".into())
}
fn view_workspace_member(ctx: &ViewContext, id: &str) -> bool {
    !ctx.db
        .enrollment()
        .identity()
        .find(ctx.sender())
        .map(|m| m.role == "blocked")
        .unwrap_or(false)
        && ctx
            .db
            .workspace_member()
            .id()
            .find(key(id, &ctx.sender().to_hex().to_string()))
            .is_some()
}
fn board_workspace_id(ctx: &ReducerContext, id: &str) -> String {
    ctx.db
        .board_workspace()
        .board_id()
        .find(id.to_string())
        .map(|b| b.workspace_id)
        .unwrap_or_default()
}
#[spacetimedb::reducer]
pub fn configure_admission(ctx: &ReducerContext, invite_only: bool) -> Result<(), String> {
    if ctx.db.operator().id().find(0).map(|o| o.identity) != Some(ctx.sender()) {
        return Err("Database publisher only".into());
    }
    let row = Admission { id: 0, invite_only };
    if ctx.db.admission().id().find(0).is_some() {
        ctx.db.admission().id().update(row);
    } else {
        ctx.db.admission().insert(row);
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn set_instance_account(
    ctx: &ReducerContext,
    identity: Identity,
    role: String,
) -> Result<(), String> {
    if ctx.db.operator().id().find(0).map(|o| o.identity) != Some(ctx.sender()) {
        return Err("Database publisher only".into());
    }
    if !matches!(role.as_str(), "admin" | "member" | "blocked") {
        return Err("Invalid account role".into());
    }
    let row = Enrollment { identity, role };
    if ctx.db.enrollment().identity().find(identity).is_some() {
        ctx.db.enrollment().identity().update(row);
    } else {
        ctx.db.enrollment().insert(row);
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn create_admin_claim(
    ctx: &ReducerContext,
    token: String,
    expires_at: i64,
) -> Result<(), String> {
    if ctx.db.operator().id().find(0).map(|o| o.identity) != Some(ctx.sender()) {
        return Err("Database publisher only".into());
    }
    if token.len() < 32 || token.len() > 256 {
        return Err("Use a random claim token of 32..256 bytes".into());
    }
    if expires_at <= now(ctx) || expires_at > now(ctx) + 7 * DAY {
        return Err("A claim link must expire within 7 days".into());
    }
    // Only the newest link works, so an old one cannot linger.
    for old in ctx.db.admin_claim().iter() {
        ctx.db.admin_claim().token_hash().delete(old.token_hash);
    }
    ctx.db.admin_claim().insert(AdminClaim {
        token_hash: token_hash(&token),
        expires_at,
    });
    Ok(())
}
#[spacetimedb::reducer]
pub fn claim_admin(ctx: &ReducerContext, token: String) -> Result<(), String> {
    trusted(ctx)?;
    bounded(&token, 256)?;
    let claim = ctx
        .db
        .admin_claim()
        .token_hash()
        .find(token_hash(&token))
        .ok_or("This administrator link was already used or is not valid")?;
    if claim.expires_at <= now(ctx) {
        ctx.db.admin_claim().token_hash().delete(claim.token_hash);
        return Err("This administrator link has expired".into());
    }
    let row = Enrollment {
        identity: ctx.sender(),
        role: "admin".into(),
    };
    if ctx.db.enrollment().identity().find(ctx.sender()).is_some() {
        ctx.db.enrollment().identity().update(row);
    } else {
        ctx.db.enrollment().insert(row);
    }
    ctx.db.admin_claim().token_hash().delete(claim.token_hash);
    Ok(())
}
#[spacetimedb::reducer]
pub fn create_workspace(
    ctx: &ReducerContext,
    workspace_id: String,
    name: String,
) -> Result<(), String> {
    admitted(ctx)?;
    check_workspace_creation(ctx)?;
    id_valid(&workspace_id)?;
    bounded(&name, 100)?;
    if name.trim().is_empty() {
        return Err("Workspace name required".into());
    }
    if ctx.db.workspace().id().find(&workspace_id).is_some() {
        return Err("Workspace ID exists".into());
    }
    ctx.db.workspace().insert(Workspace {
        id: workspace_id.clone(),
        name,
        owner_id: ctx.sender(),
        created_at: now(ctx),
    });
    ctx.db.workspace_member().insert(WorkspaceMember {
        id: key(&workspace_id, &actor(ctx)),
        workspace_id,
        identity: ctx.sender(),
        role: "admin".into(),
    });
    Ok(())
}
#[spacetimedb::reducer]
pub fn rename_workspace(
    ctx: &ReducerContext,
    workspace_id: String,
    name: String,
) -> Result<(), String> {
    let mut w = workspace_access(ctx, &workspace_id, true)?;
    bounded(&name, 100)?;
    if name.trim().is_empty() {
        return Err("Workspace name required".into());
    }
    w.name = name;
    ctx.db.workspace().id().update(w);
    Ok(())
}
#[spacetimedb::reducer]
pub fn set_workspace_member(
    ctx: &ReducerContext,
    workspace_id: String,
    identity: Identity,
    role: String,
) -> Result<(), String> {
    let w = workspace_access(ctx, &workspace_id, true)?;
    if identity == w.owner_id {
        return Err("Workspace founder remains an administrator; use operator account recovery if necessary".into());
    }
    if !matches!(role.as_str(), "admin" | "member" | "removed") {
        return Err("Invalid workspace role".into());
    }
    let id = key(&workspace_id, &identity.to_hex().to_string());
    let mut member = ctx
        .db
        .workspace_member()
        .id()
        .find(&id)
        .ok_or("Member unavailable")?;
    if role == "removed" {
        ctx.db.workspace_member().id().delete(id);
        for link in ctx
            .db
            .board_workspace()
            .workspace_id()
            .filter(&workspace_id)
        {
            remove_transient_member_state(ctx, &link.board_id, identity);
            // Do not revive old member grants if this identity later rejoins.
            let grant_id = key(&link.board_id, &identity.to_hex().to_string());
            if ctx
                .db
                .grant()
                .id()
                .find(&grant_id)
                .map(|g| g.invite_id.is_empty())
                .unwrap_or(false)
            {
                ctx.db.grant().id().delete(grant_id);
            }
        }
    } else {
        member.role = role;
        ctx.db.workspace_member().id().update(member);
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn create_workspace_invite(
    ctx: &ReducerContext,
    workspace_id: String,
    id: String,
    token: String,
    name: String,
    target: Vec<Identity>,
    role: String,
    expires_at: i64,
) -> Result<(), String> {
    workspace_access(ctx, &workspace_id, true)?;
    id_valid(&id)?;
    if token.len() < 32 || token.len() > 256 {
        return Err("Use a random invitation token of 32..256 bytes".into());
    }
    bounded(&name, 100)?;
    if name.trim().is_empty()
        || target.len() > 1
        || !matches!(role.as_str(), "admin" | "member")
        || expires_at <= now(ctx)
        || expires_at > now(ctx) + 30 * DAY
    {
        return Err("Invalid workspace invitation".into());
    }
    if ctx.db.workspace_invite().id().find(&id).is_some() {
        return Err("Invitation ID exists".into());
    }
    ctx.db.workspace_invite().insert(WorkspaceInvite {
        id,
        workspace_id,
        token_hash: token_hash(&token),
        name,
        target,
        role,
        expires_at,
        revoked: false,
        redeemed_by: vec![],
    });
    Ok(())
}
#[spacetimedb::reducer]
pub fn revoke_workspace_invite(ctx: &ReducerContext, id: String) -> Result<(), String> {
    let mut i = ctx
        .db
        .workspace_invite()
        .id()
        .find(id)
        .ok_or("Invitation unavailable")?;
    workspace_access(ctx, &i.workspace_id, true)?;
    i.revoked = true;
    ctx.db.workspace_invite().id().update(i);
    Ok(())
}
#[spacetimedb::reducer]
pub fn redeem_workspace_invite(ctx: &ReducerContext, token: String) -> Result<(), String> {
    trusted(ctx)?;
    bounded(&token, 256)?;
    if is_blocked(ctx, ctx.sender()) {
        return Err("Account disabled by the operator".into());
    }
    let hash = token_hash(&token);
    let mut i = ctx
        .db
        .workspace_invite()
        .iter()
        .find(|i| i.token_hash == hash)
        .ok_or("Invitation unavailable")?;
    if i.revoked
        || i.expires_at <= now(ctx)
        || (!i.target.is_empty() && i.target[0] != ctx.sender())
    {
        return Err("Invitation expired, revoked or for another account".into());
    }
    if !i.redeemed_by.is_empty() {
        return if i.redeemed_by[0] == ctx.sender() {
            Ok(())
        } else {
            Err("Invitation already redeemed".into())
        };
    }
    if ctx
        .db
        .workspace_member()
        .id()
        .find(key(&i.workspace_id, &actor(ctx)))
        .is_none()
    {
        check_workspace_join(ctx, &i.workspace_id)?;
    }
    if ctx.db.enrollment().identity().find(ctx.sender()).is_none() {
        ctx.db.enrollment().insert(Enrollment {
            identity: ctx.sender(),
            role: "member".into(),
        });
    }
    let id = key(&i.workspace_id, &actor(ctx));
    // An invitation cannot downgrade an existing administrator.
    if ctx.db.workspace_member().id().find(&id).is_none() {
        ctx.db.workspace_member().insert(WorkspaceMember {
            id,
            workspace_id: i.workspace_id.clone(),
            identity: ctx.sender(),
            role: i.role.clone(),
        });
    }
    i.redeemed_by = vec![ctx.sender()];
    ctx.db.workspace_invite().id().update(i);
    Ok(())
}
#[spacetimedb::reducer]
pub fn create_workspace_board(
    ctx: &ReducerContext,
    workspace_id: String,
    board_id: String,
    title: String,
) -> Result<(), String> {
    workspace_access(ctx, &workspace_id, false)?;
    create_board(ctx, board_id.clone(), title)?;
    ctx.db.board_workspace().insert(BoardWorkspace {
        board_id,
        workspace_id,
    });
    Ok(())
}
#[spacetimedb::reducer]
pub fn move_board_workspace(
    ctx: &ReducerContext,
    board_id: String,
    workspace_id: String,
) -> Result<(), String> {
    let mut b = access(ctx, &board_id, 4, false)?;
    if !workspace_id.is_empty() {
        workspace_access(ctx, &workspace_id, false)?;
    }
    // Existing shares must be reviewed instead of becoming unexpected cross-workspace access.
    for g in ctx.db.grant().board_id().filter(&board_id) {
        remove_transient_member_state(ctx, &board_id, g.identity);
        ctx.db.grant().id().delete(g.id);
    }
    for mut i in ctx.db.invitation().board_id().filter(&board_id) {
        i.revoked = true;
        ctx.db.invitation().id().update(i);
    }
    ctx.db.board_workspace().board_id().delete(&board_id);
    if !workspace_id.is_empty() {
        ctx.db.board_workspace().insert(BoardWorkspace {
            board_id,
            workspace_id,
        });
    }
    b.folder.clear();
    touch(ctx, b, "workspace changed; sharing reset")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn recover_workspace_board(
    ctx: &ReducerContext,
    board_id: String,
    new_owner: Identity,
) -> Result<(), String> {
    if import_pending(ctx, &board_id) {
        return Err("Unfinished imports cannot be recovered or published by another member".into());
    }
    let workspace_id = board_workspace_id(ctx, &board_id);
    workspace_access(ctx, &workspace_id, true)?;
    if ctx
        .db
        .workspace_member()
        .id()
        .find(key(&workspace_id, &new_owner.to_hex().to_string()))
        .is_none()
        || is_blocked(ctx, new_owner)
    {
        return Err("New owner must be an active workspace member".into());
    }
    let mut b = ctx
        .db
        .board()
        .id()
        .find(board_id)
        .ok_or("Board unavailable")?;
    if ctx
        .db
        .workspace_member()
        .id()
        .find(key(&workspace_id, &b.owner_id.to_hex().to_string()))
        .is_some()
        && !is_blocked(ctx, b.owner_id)
    {
        return Err("Board owner is still an active member".into());
    }
    b.owner_id = new_owner;
    touch(ctx, b, "ownership recovered by workspace administrator")?;
    Ok(())
}
fn folder_access(ctx: &ReducerContext, f: &WorkspaceFolder) -> Result<(), String> {
    if f.workspace_id.is_empty() {
        if f.owner_id != ctx.sender() {
            return Err("Folder permission denied".into());
        }
        admitted(ctx)
    } else {
        workspace_access(ctx, &f.workspace_id, true).map(|_| ())
    }
}
fn ensure_folder(ctx: &ReducerContext, b: &Board, name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Ok(());
    }
    let workspace_id = board_workspace_id(ctx, &b.id);
    if !workspace_id.is_empty() {
        workspace_access(ctx, &workspace_id, false)?;
    }
    if !ctx
        .db
        .folder()
        .workspace_id()
        .filter(&workspace_id)
        .any(|f| f.name == name && (!workspace_id.is_empty() || f.owner_id == ctx.sender()))
    {
        ctx.db.folder().insert(WorkspaceFolder {
            id: key(
                &format!(
                    "folder:{}:{}",
                    workspace_id,
                    if workspace_id.is_empty() {
                        actor(ctx)
                    } else {
                        String::new()
                    }
                ),
                name,
            ),
            workspace_id,
            owner_id: ctx.sender(),
            name: name.into(),
        });
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn create_folder(
    ctx: &ReducerContext,
    id: String,
    workspace_id: String,
    name: String,
) -> Result<(), String> {
    admitted(ctx)?;
    id_valid(&id)?;
    bounded(&name, 100)?;
    if name.trim().is_empty() {
        return Err("Folder name required".into());
    }
    if !workspace_id.is_empty() {
        workspace_access(ctx, &workspace_id, false)?;
    }
    if ctx.db.folder().id().find(&id).is_some()
        || ctx
            .db
            .folder()
            .workspace_id()
            .filter(&workspace_id)
            .any(|f| f.name == name && (!workspace_id.is_empty() || f.owner_id == ctx.sender()))
    {
        return Err("Folder already exists".into());
    }
    ctx.db.folder().insert(WorkspaceFolder {
        id,
        workspace_id,
        owner_id: ctx.sender(),
        name,
    });
    Ok(())
}
#[spacetimedb::reducer]
pub fn update_folder(
    ctx: &ReducerContext,
    id: String,
    name: String,
    remove: bool,
) -> Result<(), String> {
    let mut f = ctx.db.folder().id().find(id).ok_or("Folder unavailable")?;
    folder_access(ctx, &f)?;
    bounded(&name, 100)?;
    if !remove
        && (name.trim().is_empty()
            || ctx
                .db
                .folder()
                .workspace_id()
                .filter(&f.workspace_id)
                .any(|o| {
                    o.id != f.id
                        && o.name == name
                        && (!f.workspace_id.is_empty() || o.owner_id == f.owner_id)
                }))
    {
        return Err("Folder name required and must be unique".into());
    }
    for mut b in ctx.db.board().iter().filter(|b| {
        b.folder == f.name
            && board_workspace_id(ctx, &b.id) == f.workspace_id
            && (!f.workspace_id.is_empty() || b.owner_id == f.owner_id)
    }) {
        b.folder = if remove { String::new() } else { name.clone() };
        ctx.db.board().id().update(b);
    }
    if remove {
        ctx.db.folder().id().delete(f.id);
    } else {
        f.name = name;
        ctx.db.folder().id().update(f);
    }
    Ok(())
}
#[spacetimedb::view(accessor=my_admission, public)]
pub fn my_admission(ctx: &ViewContext) -> Option<AdmissionView> {
    let role = ctx
        .db
        .enrollment()
        .identity()
        .find(ctx.sender())
        .map(|m| m.role)
        .unwrap_or_default();
    let invite_only = ctx
        .db
        .admission()
        .id()
        .find(0)
        .map(|a| a.invite_only)
        .unwrap_or(false);
    Some(AdmissionView {
        invite_only,
        admitted: role != "blocked" && (!invite_only || !role.is_empty()),
        admin: role == "admin",
        blocked: role == "blocked",
    })
}
#[spacetimedb::view(accessor=my_workspaces, public)]
pub fn my_workspaces(ctx: &ViewContext) -> Vec<Workspace> {
    ctx.db
        .workspace_member()
        .identity()
        .filter(ctx.sender())
        .filter(|m| view_workspace_member(ctx, &m.workspace_id))
        .filter_map(|m| ctx.db.workspace().id().find(m.workspace_id))
        .collect()
}
#[spacetimedb::view(accessor=workspace_members, public)]
pub fn workspace_members(ctx: &ViewContext) -> Vec<MemberView> {
    let mut members = vec![];
    for w in my_workspaces(ctx) {
        members.extend(
            ctx.db
                .workspace_member()
                .workspace_id()
                .filter(&w.id)
                .map(|m| MemberView {
                    id: m.id,
                    workspace_id: m.workspace_id,
                    identity: m.identity,
                    name: ctx
                        .db
                        .profile()
                        .identity()
                        .find(m.identity)
                        .map(|p| p.name)
                        .unwrap_or_else(|| "Member".into()),
                    role: m.role,
                }),
        );
    }
    members
}
#[spacetimedb::view(accessor=workspace_invitations, public)]
pub fn workspace_invitations(ctx: &ViewContext) -> Vec<WorkspaceInviteView> {
    let mut invites = vec![];
    for w in my_workspaces(ctx).into_iter().filter(|w| {
        ctx.db
            .workspace_member()
            .id()
            .find(key(&w.id, &ctx.sender().to_hex().to_string()))
            .map(|m| m.role == "admin")
            .unwrap_or(false)
    }) {
        invites.extend(
            ctx.db
                .workspace_invite()
                .workspace_id()
                .filter(&w.id)
                .map(|i| WorkspaceInviteView {
                    id: i.id,
                    workspace_id: i.workspace_id,
                    name: i.name,
                    target: i.target,
                    role: i.role,
                    expires_at: i.expires_at,
                    revoked: i.revoked,
                    redeemed: !i.redeemed_by.is_empty(),
                }),
        );
    }
    invites
}
#[spacetimedb::view(accessor=my_folders, public)]
pub fn my_folders(ctx: &ViewContext) -> Vec<WorkspaceFolder> {
    if ctx
        .db
        .enrollment()
        .identity()
        .find(ctx.sender())
        .map(|m| m.role == "blocked")
        .unwrap_or(false)
    {
        return vec![];
    }
    let mut folders: Vec<_> = ctx
        .db
        .folder()
        .owner_id()
        .filter(ctx.sender())
        .filter(|f| f.workspace_id.is_empty())
        .collect();
    for w in my_workspaces(ctx) {
        folders.extend(ctx.db.folder().workspace_id().filter(&w.id));
    }
    folders
}

#[derive(SpacetimeType)]
pub struct OrphanBoardView {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub owner_id: Identity,
}
#[spacetimedb::view(accessor=workspace_orphan_boards, public)]
pub fn workspace_orphan_boards(ctx: &ViewContext) -> Vec<OrphanBoardView> {
    let mut boards = vec![];
    for w in my_workspaces(ctx).into_iter().filter(|w| {
        ctx.db
            .workspace_member()
            .id()
            .find(key(&w.id, &ctx.sender().to_hex().to_string()))
            .map(|m| m.role == "admin")
            .unwrap_or(false)
    }) {
        for link in ctx.db.board_workspace().workspace_id().filter(&w.id) {
            if let Some(b) = ctx.db.board().id().find(link.board_id) {
                if import_pending_view(ctx, &b.id) {
                    continue;
                }
                let departed = ctx
                    .db
                    .workspace_member()
                    .id()
                    .find(key(&w.id, &b.owner_id.to_hex().to_string()))
                    .is_none();
                let blocked = ctx
                    .db
                    .enrollment()
                    .identity()
                    .find(b.owner_id)
                    .map(|m| m.role == "blocked")
                    .unwrap_or(false);
                if departed || blocked {
                    boards.push(OrphanBoardView {
                        id: b.id,
                        workspace_id: w.id.clone(),
                        title: b.title,
                        owner_id: b.owner_id,
                    });
                }
            }
        }
    }
    boards
}

#[spacetimedb::reducer]
pub fn transfer_workspace_ownership(
    ctx: &ReducerContext,
    workspace_id: String,
    identity: Identity,
) -> Result<(), String> {
    let mut w = workspace_access(ctx, &workspace_id, true)?;
    if w.owner_id != ctx.sender() && !is_blocked(ctx, w.owner_id) {
        return Err("Only the founder can transfer an active workspace".into());
    }
    let mut member = ctx
        .db
        .workspace_member()
        .id()
        .find(key(&workspace_id, &identity.to_hex().to_string()))
        .ok_or("New founder must be a member")?;
    if is_blocked(ctx, identity) {
        return Err("New founder account is disabled".into());
    }
    member.role = "admin".into();
    ctx.db.workspace_member().id().update(member);
    w.owner_id = identity;
    ctx.db.workspace().id().update(w);
    Ok(())
}
