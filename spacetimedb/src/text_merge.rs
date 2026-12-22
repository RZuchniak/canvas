// Typing together: several people edit one text object and their keystrokes are merged
// by a text CRDT (yrs) instead of one person's save replacing the other's.
//
// The element JSON stays the source of truth for the board. `text_doc` only keeps the
// merge history of a text object. Whenever the stored history no longer spells the
// object's text (the text changed through an ordinary edit, an undo or a restore) the
// history is replaced by a fresh one with a higher `epoch`; updates carry the epoch they
// were made against, so edits based on a replaced history are never mixed into the new one.
const TEXT_UPDATE_MAX: usize = 64 * 1024;

#[spacetimedb::table(accessor=text_doc)]
pub struct TextDoc {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub element_id: String,
    pub epoch: u32,
    // Full yrs document state (update format v1).
    pub state: Vec<u8>,
}

#[spacetimedb::reducer]
pub fn merge_text(
    ctx: &ReducerContext,
    board_id: String,
    generation_id: String,
    session_id: String,
    op_id: String,
    issued_at: i64,
    element_id: String,
    epoch: u32,
    update: Vec<u8>,
) -> Result<(), String> {
    let board = access(ctx, &board_id, 3, true)?;
    if retry(ctx, &board_id, &op_id, issued_at)? {
        return Ok(());
    }
    id_valid(&session_id)?;
    id_valid(&element_id)?;
    if update.len() > TEXT_UPDATE_MAX {
        return Err("Text update is too large".into());
    }
    if active_generation_id(ctx, &board_id) != generation_id {
        return Err("Board generation changed; reload and try again".into());
    }
    let current = ctx
        .db
        .element()
        .id()
        .find(active_element_key(ctx, &board_id, &element_id))
        .filter(|element| !element.deleted)
        .ok_or("Text object unavailable")?;
    let mut value: serde_json::Value =
        serde_json::from_str(&current.json).map_err(|_| "Stored element JSON invalid")?;
    if value.get("type").and_then(|v| v.as_str()) != Some("text") {
        return Err("Only text objects can be typed on together".into());
    }
    let text = value
        .get("text")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let id = key(&board_id, &element_id);
    let existing = ctx.db.text_doc().id().find(&id);
    let write = |ctx: &ReducerContext, epoch: u32, state: Vec<u8>| {
        let row = TextDoc {
            id: id.clone(),
            board_id: board_id.clone(),
            element_id: element_id.clone(),
            epoch,
            state,
        };
        if existing.is_some() {
            ctx.db.text_doc().id().update(row);
        } else {
            ctx.db.text_doc().insert(row);
        }
    };
    // A first call (empty update) or a history that no longer spells the text starts a new history.
    let reusable = existing.as_ref().and_then(|row| {
        canvas_text_merge::merge(&row.state, &[])
            .ok()
            .filter(|(spelled, _)| *spelled == text)
            .map(|_| row)
    });
    let Some(row) = reusable else {
        let next = existing.as_ref().map(|row| row.epoch + 1).unwrap_or(1);
        write(ctx, next, canvas_text_merge::seed(&text, next));
        record(ctx, &board_id, &op_id);
        return Ok(());
    };
    if row.epoch != epoch {
        // Based on a replaced history: nothing is applied; the client reloads the new one.
        record(ctx, &board_id, &op_id);
        return Ok(());
    }
    let (merged, state) = canvas_text_merge::merge(&row.state, &update)?;
    if merged == text {
        if state != row.state {
            write(ctx, row.epoch, state);
        }
        record(ctx, &board_id, &op_id);
        return Ok(());
    }
    // Old history accumulates deleted text; start over once it outweighs the text itself.
    if state.len() > 4 * merged.len() + 4096 {
        let next = row.epoch + 1;
        write(ctx, next, canvas_text_merge::seed(&merged, next));
    } else {
        write(ctx, row.epoch, state);
    }
    value["text"] = serde_json::Value::String(merged.clone());
    value["originalText"] = serde_json::Value::String(merged);
    let version = value.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
    value["version"] = serde_json::json!(version + 1);
    let nonce = value
        .get("versionNonce")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    value["versionNonce"] = serde_json::json!((nonce + 1) % 2_147_483_647);
    value["updated"] = serde_json::json!(now(ctx));
    let mut masks = std::collections::HashMap::new();
    masks.insert(element_id.clone(), TEXT);
    commit_patches(
        ctx,
        &board,
        vec![ElementPatch {
            id: element_id,
            json: value.to_string(),
            expected_revision: current.revision,
            deleted: false,
        }],
        Some(&session_id),
        Some(&masks),
    )?;
    record(ctx, &board_id, &op_id);
    touch(ctx, board, "Text edited together")?;
    Ok(())
}

#[spacetimedb::view(accessor=board_text_docs,public)]
pub fn board_text_docs(ctx: &ViewContext) -> Vec<TextDoc> {
    accessible_boards(ctx)
        .iter()
        .flat_map(|board| ctx.db.text_doc().board_id().filter(&board.id))
        .filter(|doc| visible(ctx, &doc.board_id))
        .collect()
}
