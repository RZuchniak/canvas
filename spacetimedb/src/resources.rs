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
// Initialize before the first tracked mutation so upgrades count legacy content
// exactly once. This private row and all payload deltas commit or roll back together.
#[spacetimedb::table(accessor=content_usage)]
pub struct ContentUsage {
    #[primary_key]
    pub id: u8,
    pub bytes: u64,
}
fn content_usage(ctx: &ReducerContext) -> ContentUsage {
    ctx.db.content_usage().id().find(0).unwrap_or_else(|| {
        ctx.db.content_usage().insert(ContentUsage {
            id: 0,
            bytes: database_content_bytes(ctx),
        })
    })
}
fn account_content_change(ctx: &ReducerContext, before: u64, after: u64) {
    let mut usage = content_usage(ctx);
    usage.bytes = usage
        .bytes
        .checked_sub(before)
        .and_then(|bytes| bytes.checked_add(after))
        .expect("Content accounting overflow or underflow");
    ctx.db.content_usage().id().update(usage);
}
// All writes to the nine payload tables, even metadata-only updates, use these
// wrappers. The singleton serializes concurrent writers through transaction retry.
macro_rules! content_writers {
    ($table:ident, $row:ty, $insert:ident, $update:ident, $delete:ident, $size:expr) => {
        #[allow(dead_code)]
        fn $insert(ctx: &ReducerContext, row: $row) -> $row {
            let size: fn(&$row) -> u64 = $size;
            account_content_change(ctx, 0, size(&row));
            ctx.db.$table().insert(row)
        }
        #[allow(dead_code)]
        fn $update(ctx: &ReducerContext, row: $row) -> $row {
            let size: fn(&$row) -> u64 = $size;
            let before = ctx
                .db
                .$table()
                .id()
                .find(&row.id)
                .map(|old| size(&old))
                .expect("Updating missing content row");
            account_content_change(ctx, before, size(&row));
            ctx.db.$table().id().update(row)
        }
        #[allow(dead_code)]
        fn $delete(ctx: &ReducerContext, id: impl AsRef<str>) -> bool {
            let id = id.as_ref().to_string();
            let size: fn(&$row) -> u64 = $size;
            if let Some(old) = ctx.db.$table().id().find(&id) {
                account_content_change(ctx, size(&old), 0);
                ctx.db.$table().id().delete(id)
            } else {
                false
            }
        }
    };
}
content_writers!(
    element,
    Element,
    content_insert_element,
    content_update_element,
    content_delete_element,
    |r| r.json.len() as u64
);
content_writers!(
    history,
    History,
    content_insert_history,
    content_update_history,
    content_delete_history,
    |r| (r.before_json.len() + r.after_json.len()) as u64
);
content_writers!(
    field_history,
    FieldHistory,
    content_insert_field_history,
    content_update_field_history,
    content_delete_field_history,
    |r| r.changes_json.len() as u64
);
content_writers!(
    snapshot,
    Snapshot,
    content_insert_snapshot,
    content_update_snapshot,
    content_delete_snapshot,
    |r| r.elements_json.len() as u64
);
content_writers!(
    archive_record,
    ArchiveRecord,
    content_insert_archive_record,
    content_update_archive_record,
    content_delete_archive_record,
    |r| r.payload_json.len() as u64
);
content_writers!(
    comment,
    Comment,
    content_insert_comment,
    content_update_comment,
    content_delete_comment,
    |r| r.body.len() as u64
);
content_writers!(
    comment_reply,
    CommentReply,
    content_insert_comment_reply,
    content_update_comment_reply,
    content_delete_comment_reply,
    |r| r.body.len() as u64
);
content_writers!(
    draft,
    Draft,
    content_insert_draft,
    content_update_draft,
    content_delete_draft,
    |r| r.body.len() as u64
);
content_writers!(
    action_item,
    ActionItem,
    content_insert_action_item,
    content_update_action_item,
    content_delete_action_item,
    |r| r.body.len() as u64
);
fn check_content_budget(ctx: &ReducerContext) -> Result<(), String> {
    let limit = resource_limits(ctx).database_content_bytes;
    if limit != 0 {
        quota(content_usage(ctx).bytes, limit, "Database content bytes")?;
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
    let measured_content_bytes = database_content_bytes(ctx);
    let accounted_content_bytes = content_usage(ctx).bytes;
    let json = serde_json::json!({"format":1,"sampledAt":now(ctx),"limits":resource_limits(ctx),"usage":{"boards":ctx.db.board().count(),"profiles":ctx.db.profile().count(),"enrollments":ctx.db.enrollment().count(),"workspaces":ctx.db.workspace().count(),"elementsIncludingStagedAndRetired":ctx.db.element().count(),"databaseContentBytes":measured_content_bytes,"accountedContentBytes":accounted_content_bytes,"contentAccountingMatches":accounted_content_bytes==measured_content_bytes,"historyRows":ctx.db.history().count(),"snapshotMetadataRows":ctx.db.snapshot().count(),"assetBytes":ctx.db.asset().iter().map(|a|a.size).sum::<u64>(),"assetCount":ctx.db.asset().count(),"pendingUploadBytes":ctx.db.asset_upload().iter().filter(|u|u.expires_at>now(ctx)).map(|u|u.size).sum::<u64>(),"pendingArchiveJobs":pending.len(),"pendingArchiveBytes":pending.iter().map(|a|a.size).sum::<u64>(),"oldestPendingArchiveAt":pending.iter().map(|a|a.created_at).min(),"retiredGenerations":ctx.db.scene_generation().iter().filter(|g|g.state=="retired").count(),"stagedGenerations":ctx.db.scene_generation().iter().filter(|g|g.state=="staging").count()},"measurement":"Content bytes exclude table/index/runtime overhead and are not resident memory or disk usage. Measure host RSS and filesystem capacity separately."}).to_string();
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

#[cfg(all(test, not(target_arch = "wasm32")))]
#[path = "resource_accounting_tests.rs"]
mod resource_accounting_tests;
