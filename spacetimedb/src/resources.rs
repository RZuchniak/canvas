#[derive(Serialize, Deserialize, Clone)]
#[serde(default, deny_unknown_fields)]
pub struct ResourceLimits {
    pub boards: u64,
    pub boards_per_identity: u64,
    pub accounts: u64,
    pub workspaces: u64,
    pub members_per_workspace: u64,
    pub scene_bytes: u64,
    pub live_elements: u32,
    pub retained_elements: u32,
    pub comments_per_board: u64,
    pub comment_bytes_per_board: u64,
    pub assets_per_board: u64,
    pub asset_bytes_per_board: u64,
    pub asset_bytes_per_identity: u64,
    pub asset_bytes: u64,
    pub database_content_bytes: u64,
    pub generations_per_board: u64,
}
impl Default for ResourceLimits {
    fn default() -> Self {
        Self {
            boards: 0,
            boards_per_identity: 0,
            accounts: 0,
            workspaces: 0,
            members_per_workspace: 500,
            scene_bytes: 8 * 1024 * 1024,
            live_elements: 5000,
            retained_elements: 10000,
            comments_per_board: 5000,
            comment_bytes_per_board: 16 * 1024 * 1024,
            assets_per_board: 2000,
            asset_bytes_per_board: 512 * 1024 * 1024,
            asset_bytes_per_identity: 0,
            asset_bytes: 0,
            database_content_bytes: 256 * 1024 * 1024,
            generations_per_board: 20,
        }
    }
}
#[spacetimedb::table(accessor=resource_policy)]
pub struct ResourcePolicy {
    #[primary_key]
    pub id: u8,
    pub json: String,
}
#[spacetimedb::table(accessor=diagnostic)]
#[derive(Clone)]
pub struct Diagnostic {
    #[primary_key]
    pub id: u8,
    pub json: String,
    pub created_at: i64,
}
fn resource_limits(ctx: &ReducerContext) -> ResourceLimits {
    ctx.db
        .resource_policy()
        .id()
        .find(0)
        .and_then(|p| serde_json::from_str(&p.json).ok())
        .unwrap_or_default()
}
fn operator_access(ctx: &ReducerContext) -> Result<(), String> {
    if ctx.db.operator().id().find(0).map(|o| o.identity) == Some(ctx.sender())
        || ctx
            .db
            .enrollment()
            .identity()
            .find(ctx.sender())
            .map(|m| m.role == "admin")
            .unwrap_or(false)
    {
        Ok(())
    } else {
        Err("Instance administrator only".into())
    }
}
fn quota(value: u64, limit: u64, label: &str) -> Result<(), String> {
    if limit != 0 && value > limit {
        Err(format!(
            "{label} quota reached; contact the instance operator or free storage"
        ))
    } else {
        Ok(())
    }
}
#[spacetimedb::reducer]
pub fn configure_resources(ctx: &ReducerContext, json: String) -> Result<(), String> {
    operator_access(ctx)?;
    bounded(&json, 8192)?;
    let limits: ResourceLimits =
        serde_json::from_str(&json).map_err(|e| format!("Invalid resource policy: {e}"))?;
    if limits.scene_bytes == 0
        || limits.scene_bytes > 8 * 1024 * 1024
        || limits.live_elements == 0
        || limits.live_elements > 5000
        || limits.retained_elements < limits.live_elements
        || limits.retained_elements > 10000
    {
        return Err(
            "Scene limits must be within 8 MiB, 5000 live and 10000 retained objects".into(),
        );
    }
    let policy = ResourcePolicy {
        id: 0,
        json: serde_json::to_string(&limits).map_err(|_| "Resource policy serialization failed")?,
    };
    if ctx.db.resource_policy().id().find(0).is_some() {
        ctx.db.resource_policy().id().update(policy);
    } else {
        ctx.db.resource_policy().insert(policy);
    }
    // Older releases did not record upload actors. Charge those assets to their
    // board's owner once, so an upgrade cannot silently bypass identity quotas.
    for asset in ctx
        .db
        .asset()
        .iter()
        .filter(|a| ctx.db.asset_origin().id().find(&a.id).is_none())
    {
        if let Some(b) = ctx.db.board().id().find(&asset.board_id) {
            ctx.db.asset_origin().insert(AssetOrigin {
                id: asset.id,
                identity: b.owner_id,
            });
        }
    }
    refresh_diagnostics(ctx)
}
fn check_board_creation(ctx: &ReducerContext) -> Result<(), String> {
    let l = resource_limits(ctx);
    quota(ctx.db.board().count() + 1, l.boards, "Installation board")?;
    quota(
        ctx.db.board().owner_id().filter(ctx.sender()).count() as u64 + 1,
        l.boards_per_identity,
        "Account board",
    )
}
fn check_account_creation(ctx: &ReducerContext) -> Result<(), String> {
    if ctx.db.profile().identity().find(ctx.sender()).is_some()
        || ctx.db.enrollment().identity().find(ctx.sender()).is_some()
    {
        return Ok(());
    }
    let l = resource_limits(ctx);
    if l.accounts == 0 {
        return Ok(());
    }
    let mut identities: HashSet<_> = ctx.db.profile().iter().map(|p| p.identity).collect();
    identities.extend(ctx.db.enrollment().iter().map(|m| m.identity));
    identities.insert(ctx.sender());
    quota(identities.len() as u64, l.accounts, "Installation account")
}
fn check_workspace_creation(ctx: &ReducerContext) -> Result<(), String> {
    quota(
        ctx.db.workspace().count() + 1,
        resource_limits(ctx).workspaces,
        "Installation workspace",
    )
}
fn check_workspace_join(ctx: &ReducerContext, workspace: &String) -> Result<(), String> {
    check_account_creation(ctx)?;
    quota(
        ctx.db
            .workspace_member()
            .workspace_id()
            .filter(workspace)
            .count() as u64
            + 1,
        resource_limits(ctx).members_per_workspace,
        "Workspace member",
    )
}
fn check_comment_creation(
    ctx: &ReducerContext,
    board: &String,
    bytes: usize,
) -> Result<(), String> {
    let l = resource_limits(ctx);
    let comments: Vec<_> = ctx.db.comment().board_id().filter(board).collect();
    let replies: Vec<_> = ctx.db.comment_reply().board_id().filter(board).collect();
    quota(
        (comments.len() + replies.len() + 1) as u64,
        l.comments_per_board,
        "Board discussion",
    )?;
    quota(
        comments.iter().map(|c| c.body.len() as u64).sum::<u64>()
            + replies.iter().map(|r| r.body.len() as u64).sum::<u64>()
            + bytes as u64,
        l.comment_bytes_per_board,
        "Board discussion bytes",
    )
}
fn check_asset_reservation(ctx: &ReducerContext, board: &String, size: u64) -> Result<(), String> {
    let l = resource_limits(ctx);
    let board_assets: Vec<_> = ctx.db.asset().board_id().filter(board).collect();
    let pending: Vec<_> = ctx
        .db
        .asset_upload()
        .iter()
        .filter(|u| u.expires_at > now(ctx))
        .collect();
    let board_pending: Vec<_> = pending.iter().filter(|u| u.board_id == *board).collect();
    quota(
        (board_assets.len() + board_pending.len() + 1) as u64,
        l.assets_per_board,
        "Board asset count",
    )?;
    quota(
        board_assets.iter().map(|a| a.size).sum::<u64>()
            + board_pending.iter().map(|u| u.size).sum::<u64>()
            + size,
        l.asset_bytes_per_board,
        "Board asset bytes",
    )?;
    if l.asset_bytes != 0 {
        quota(
            ctx.db.asset().iter().map(|a| a.size).sum::<u64>()
                + pending.iter().map(|u| u.size).sum::<u64>()
                + size,
            l.asset_bytes,
            "Installation asset bytes",
        )?;
    }
    if l.asset_bytes_per_identity != 0 {
        quota(
            ctx.db
                .asset_origin()
                .identity()
                .filter(ctx.sender())
                .filter_map(|o| ctx.db.asset().id().find(o.id))
                .map(|a| a.size)
                .sum::<u64>()
                + pending
                    .iter()
                    .filter(|u| u.actor == ctx.sender())
                    .map(|u| u.size)
                    .sum::<u64>()
                + size,
            l.asset_bytes_per_identity,
            "Account asset bytes",
        )?;
    }
    Ok(())
}
fn database_content_bytes(ctx: &ReducerContext) -> u64 {
    ctx.db
        .element()
        .iter()
        .map(|e| e.json.len() as u64)
        .sum::<u64>()
        + ctx
            .db
            .history()
            .iter()
            .map(|h| (h.before_json.len() + h.after_json.len()) as u64)
            .sum::<u64>()
        + ctx
            .db
            .field_history()
            .iter()
            .map(|h| h.changes_json.len() as u64)
            .sum::<u64>()
        + ctx
            .db
            .snapshot()
            .iter()
            .map(|s| s.elements_json.len() as u64)
            .sum::<u64>()
        + ctx
            .db
            .archive_record()
            .iter()
            .map(|a| a.payload_json.len() as u64)
            .sum::<u64>()
        + ctx
            .db
            .comment()
            .iter()
            .map(|c| c.body.len() as u64)
            .sum::<u64>()
        + ctx
            .db
            .comment_reply()
            .iter()
            .map(|c| c.body.len() as u64)
            .sum::<u64>()
        + ctx
            .db
            .draft()
            .iter()
            .map(|d| d.body.len() as u64)
            .sum::<u64>()
        + ctx
            .db
            .action_item()
            .iter()
            .map(|a| a.body.len() as u64)
            .sum::<u64>()
}
fn check_content_budget(ctx: &ReducerContext) -> Result<(), String> {
    let limit = resource_limits(ctx).database_content_bytes;
    if limit != 0 {
        quota(database_content_bytes(ctx), limit, "Database content bytes")?;
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn refresh_diagnostics(ctx: &ReducerContext) -> Result<(), String> {
    operator_access(ctx)?;
    let pending: Vec<_> = ctx
        .db
        .archive_record()
        .state()
        .filter(&"pending".to_string())
        .collect();
    let json = serde_json::json!({"format":1,"sampledAt":now(ctx),"limits":resource_limits(ctx),"usage":{"boards":ctx.db.board().count(),"profiles":ctx.db.profile().count(),"enrollments":ctx.db.enrollment().count(),"workspaces":ctx.db.workspace().count(),"elementsIncludingStagedAndRetired":ctx.db.element().count(),"databaseContentBytes":database_content_bytes(ctx),"historyRows":ctx.db.history().count(),"snapshotMetadataRows":ctx.db.snapshot().count(),"assetBytes":ctx.db.asset().iter().map(|a|a.size).sum::<u64>(),"assetCount":ctx.db.asset().count(),"pendingUploadBytes":ctx.db.asset_upload().iter().filter(|u|u.expires_at>now(ctx)).map(|u|u.size).sum::<u64>(),"pendingArchiveJobs":pending.len(),"pendingArchiveBytes":pending.iter().map(|a|a.size).sum::<u64>(),"oldestPendingArchiveAt":pending.iter().map(|a|a.created_at).min(),"retiredGenerations":ctx.db.scene_generation().iter().filter(|g|g.state=="retired").count(),"stagedGenerations":ctx.db.scene_generation().iter().filter(|g|g.state=="staging").count()},"measurement":"Content bytes exclude table/index/runtime overhead and are not resident memory or disk usage. Measure host RSS and filesystem capacity separately."}).to_string();
    let row = Diagnostic {
        id: 0,
        json,
        created_at: now(ctx),
    };
    if ctx.db.diagnostic().id().find(0).is_some() {
        ctx.db.diagnostic().id().update(row);
    } else {
        ctx.db.diagnostic().insert(row);
    }
    Ok(())
}
#[spacetimedb::view(accessor=operator_diagnostics, public)]
pub fn operator_diagnostics(ctx: &ViewContext) -> Option<Diagnostic> {
    if ctx.db.operator().id().find(0).map(|o| o.identity) != Some(ctx.sender())
        && !ctx
            .db
            .enrollment()
            .identity()
            .find(ctx.sender())
            .map(|m| m.role == "admin")
            .unwrap_or(false)
    {
        return None;
    }
    ctx.db.diagnostic().id().find(0)
}
