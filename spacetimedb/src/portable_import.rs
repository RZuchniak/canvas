// Import destinations remain private until every component has committed. The
// marker is retained after publication so a lost final acknowledgement is safe.
#[spacetimedb::table(accessor=portable_import)]
#[derive(Clone)]
pub struct PortableImport {
    #[primary_key]
    pub board_id: String,
    pub actor: Identity,
    pub expected_elements: u32,
    pub expected_assets: u32,
    pub expected_comments: u32,
    pub expected_replies: u32,
    pub expected_actions: u32,
    pub comments: u32,
    pub replies: u32,
    pub actions: u32,
    pub published: bool,
}
#[spacetimedb::table(accessor=portable_import_record)]
pub struct PortableImportRecord {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub digest: String,
}
fn import_pending(ctx: &ReducerContext, board: &str) -> bool {
    ctx.db
        .portable_import()
        .board_id()
        .find(board.to_string())
        .map(|i| !i.published)
        .unwrap_or(false)
}
fn import_pending_view(ctx: &ViewContext, board: &str) -> bool {
    ctx.db
        .portable_import()
        .board_id()
        .find(board.to_string())
        .map(|i| !i.published)
        .unwrap_or(false)
}
fn writable_import(ctx: &ReducerContext, board: &str) -> Result<PortableImport, String> {
    access(ctx, board, 3, true)?;
    ctx.db
        .portable_import()
        .board_id()
        .find(board.to_string())
        .filter(|i| i.actor == ctx.sender())
        .ok_or("Import unavailable".into())
}
#[spacetimedb::reducer]
pub fn begin_portable_import(
    ctx: &ReducerContext,
    board_id: String,
    workspace_id: String,
    title: String,
    expected_elements: u32,
    expected_assets: u32,
    expected_comments: u32,
    expected_replies: u32,
    expected_actions: u32,
) -> Result<(), String> {
    if expected_elements > 5000
        || expected_assets > 1000
        || expected_comments > 5000
        || expected_replies > 5000
        || expected_actions > 5000
    {
        return Err("Import manifest exceeds supported limits".into());
    }
    if !workspace_id.is_empty() {
        workspace_access(ctx, &workspace_id, false)?;
    }
    if let Some(existing) = ctx.db.portable_import().board_id().find(&board_id) {
        let board = access(ctx, &board_id, 3, true)?;
        return if existing.actor == ctx.sender()
            && board.owner_id == ctx.sender()
            && board.title == title
            && board_workspace_id(ctx, &board_id) == workspace_id
            && existing.expected_elements == expected_elements
            && existing.expected_assets == expected_assets
            && existing.expected_comments == expected_comments
            && existing.expected_replies == expected_replies
            && existing.expected_actions == expected_actions
        {
            Ok(())
        } else {
            Err("Import ID already used".into())
        };
    }
    create_board(ctx, board_id.clone(), title)?;
    if !workspace_id.is_empty() {
        ctx.db.board_workspace().insert(BoardWorkspace {
            board_id: board_id.clone(),
            workspace_id,
        });
    }
    ctx.db.portable_import().insert(PortableImport {
        board_id,
        actor: ctx.sender(),
        expected_elements,
        expected_assets,
        expected_comments,
        expected_replies,
        expected_actions,
        comments: 0,
        replies: 0,
        actions: 0,
        published: false,
    });
    Ok(())
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ImportComment {
    body: String,
    x: f64,
    y: f64,
    element_id: String,
    resolved: bool,
    replies: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ImportAction {
    body: String,
    assignee: String,
    done: bool,
}
#[spacetimedb::reducer]
pub fn stage_portable_import_record(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    kind: String,
    json: String,
) -> Result<(), String> {
    let mut import = writable_import(ctx, &board_id)?;
    id_valid(&id)?;
    // One whole discussion (200 replies) is the largest atomic metadata batch.
    bounded(&json, 2 * 1024 * 1024)?;
    let digest = format!("{:x}", Sha256::digest(format!("{kind}:{json}").as_bytes()));
    let record_id = key(&board_id, &id);
    if let Some(record) = ctx.db.portable_import_record().id().find(&record_id) {
        return if record.digest == digest {
            Ok(())
        } else {
            Err("Import record ID reused".into())
        };
    }
    if import.published {
        return Err("Import is already published".into());
    }
    if kind == "comment" {
        let comment: ImportComment =
            serde_json::from_str(&json).map_err(|_| "Invalid import comment")?;
        if comment.replies.len() > 200
            || import.comments >= import.expected_comments
            || import.replies + comment.replies.len() as u32 > import.expected_replies
        {
            return Err("Import discussion manifest exceeded".into());
        }
        add_comment(
            ctx,
            board_id.clone(),
            id.clone(),
            comment.body,
            comment.x,
            comment.y,
            comment.element_id,
        )?;
        let reply_count = comment.replies.len() as u32;
        for (index, body) in comment.replies.into_iter().enumerate() {
            // Stable ordering and IDs make the complete discussion retry atomic.
            let reply_id = format!("{:x}-{:03}", Sha256::digest(record_id.as_bytes()), index);
            reply_to_comment(ctx, id.clone(), reply_id, body)?;
        }
        if comment.resolved {
            resolve_comment(ctx, id.clone(), true)?;
        }
        import.comments += 1;
        import.replies += reply_count;
    } else if kind == "action" {
        if import.actions >= import.expected_actions {
            return Err("Import action manifest exceeded".into());
        }
        let action: ImportAction =
            serde_json::from_str(&json).map_err(|_| "Invalid import action")?;
        add_action_item(
            ctx,
            board_id.clone(),
            id.clone(),
            action.body,
            action.assignee,
        )?;
        if action.done {
            toggle_action_item(ctx, id.clone(), true)?;
        }
        import.actions += 1;
    } else {
        return Err("Invalid import record kind".into());
    }
    ctx.db
        .portable_import_record()
        .insert(PortableImportRecord {
            id: record_id,
            board_id,
            digest,
        });
    ctx.db.portable_import().board_id().update(import);
    Ok(())
}
#[spacetimedb::reducer]
pub fn finalize_portable_import(ctx: &ReducerContext, board_id: String) -> Result<(), String> {
    let mut import = ctx
        .db
        .portable_import()
        .board_id()
        .find(&board_id)
        .ok_or("Import unavailable")?;
    // Recheck current authority even for a lost-acknowledgement retry.
    let b = access(ctx, &board_id, 3, true)?;
    if import.actor != ctx.sender() || b.owner_id != ctx.sender() {
        return Err("Import permission denied".into());
    }
    if import.published {
        return Ok(());
    }
    if active_generation_id(ctx, &board_id).is_empty()
        || active_elements(ctx, &board_id)
            .iter()
            .filter(|e| !e.deleted)
            .count()
            != import.expected_elements as usize
        || ctx.db.asset().board_id().filter(&board_id).count() != import.expected_assets as usize
        || import.comments != import.expected_comments
        || import.replies != import.expected_replies
        || import.actions != import.expected_actions
        || ctx.db.comment().board_id().filter(&board_id).count()
            != import.expected_comments as usize
        || ctx.db.comment_reply().board_id().filter(&board_id).count()
            != import.expected_replies as usize
        || ctx.db.action_item().board_id().filter(&board_id).count()
            != import.expected_actions as usize
    {
        return Err("Import is incomplete; destination remains private".into());
    }
    import.published = true;
    ctx.db.portable_import().board_id().update(import);
    touch(ctx, b, "Portable import published")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn cancel_portable_import(ctx: &ReducerContext, board_id: String) -> Result<(), String> {
    let import = ctx
        .db
        .portable_import()
        .board_id()
        .find(&board_id)
        .ok_or("Import unavailable")?;
    let mut b = access(ctx, &board_id, 3, false)?;
    if import.actor != ctx.sender() || import.published {
        return Err("Only an unfinished own import can be cancelled".into());
    }
    if !b.archived {
        b.archived = true;
        touch(
            ctx,
            b,
            "Unfinished import cancelled; destination remains private",
        )?;
    }
    Ok(())
}
