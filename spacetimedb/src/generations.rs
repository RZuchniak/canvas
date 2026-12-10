#[spacetimedb::table(accessor=active_generation)]
pub struct ActiveGeneration {
    #[primary_key]
    pub board_id: String,
    pub generation_id: String,
    pub history_after: u64,
}
#[spacetimedb::table(accessor=scene_generation)]
#[derive(Clone)]
pub struct SceneGeneration {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub generation_id: String,
    pub actor: Identity,
    pub base_revision: u64,
    pub revision_floor: u64,
    pub expected_count: u32,
    pub received_count: u32,
    pub bytes: u64,
    pub state: String,
    pub created_at: i64,
    pub retired_at: i64,
    pub label: String,
    pub source_snapshot_id: String,
}
#[derive(SpacetimeType)]
pub struct GenerationElement {
    pub id: String,
    pub json: String,
}
#[derive(SpacetimeType)]
pub struct GenerationView {
    pub id: String,
    pub board_id: String,
    pub generation_id: String,
    pub base_revision: u64,
    pub expected_count: u32,
    pub received_count: u32,
    pub bytes: u64,
    pub state: String,
    pub created_at: i64,
    pub label: String,
    pub source_snapshot_id: String,
}
fn generation_key(board: &str, generation: &str, element: &str) -> String {
    if generation.is_empty() {
        key(board, element)
    } else {
        format!("g:{}:{element}", key(board, generation))
    }
}
fn active_generation_id(ctx: &ReducerContext, board: &str) -> String {
    ctx.db
        .active_generation()
        .board_id()
        .find(board.to_string())
        .map(|g| g.generation_id)
        .unwrap_or_default()
}
fn active_element_key(ctx: &ReducerContext, board: &str, element: &str) -> String {
    generation_key(board, &active_generation_id(ctx, board), element)
}
fn active_elements(ctx: &ReducerContext, board: &String) -> Vec<Element> {
    let generation = active_generation_id(ctx, board);
    ctx.db
        .element()
        .board_id()
        .filter(board)
        .filter(|e| e.id == generation_key(board, &generation, &e.element_id))
        .collect()
}
fn view_elements(ctx: &ViewContext, board: &String) -> Vec<Element> {
    let generation = ctx
        .db
        .active_generation()
        .board_id()
        .find(board)
        .map(|g| g.generation_id)
        .unwrap_or_default();
    ctx.db
        .element()
        .board_id()
        .filter(board)
        .filter(|e| e.id == generation_key(board, &generation, &e.element_id))
        .collect()
}
fn legacy_generation(ctx: &ReducerContext, board: &str) -> Result<(), String> {
    if !active_generation_id(ctx, board).is_empty() {
        return Err(
            "Board generation changed; reload and use generation-aware scene commands".into(),
        );
    }
    Ok(())
}
fn generation_history_floor(ctx: &ReducerContext, board: &str) -> u64 {
    ctx.db
        .active_generation()
        .board_id()
        .find(board.to_string())
        .map(|g| g.history_after)
        .unwrap_or(0)
}
fn no_active_editors(ctx: &ReducerContext, board: &String) -> Result<(), String> {
    if ctx
        .db
        .lease()
        .board_id()
        .filter(board)
        .any(|l| l.expires_at > now(ctx))
        || ctx
            .db
            .edit_lease()
            .board_id()
            .filter(board)
            .any(|l| l.expires_at > now(ctx))
    {
        return Err("Finish active editing leases before switching board generations".into());
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn begin_scene_generation(
    ctx: &ReducerContext,
    board_id: String,
    generation_id: String,
    expected_revision: u64,
    expected_count: u32,
    label: String,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    id_valid(&generation_id)?;
    bounded(&label, 200)?;
    let limits = resource_limits(ctx);
    if expected_count > limits.live_elements {
        return Err("A generation supports at most 5000 elements".into());
    }
    let id = key(&board_id, &generation_id);
    if let Some(g) = ctx.db.scene_generation().id().find(&id) {
        return if g.actor == ctx.sender()
            && g.base_revision == expected_revision
            && g.expected_count == expected_count
            && g.label == label
            && g.state == "staging"
        {
            Ok(())
        } else {
            Err("Generation ID already used".into())
        };
    }
    if expected_revision != b.revision {
        return Err("Board changed before staging; reload".into());
    }
    quota(
        ctx.db
            .scene_generation()
            .board_id()
            .filter(&board_id)
            .filter(|g| matches!(g.state.as_str(), "staging" | "active" | "retired"))
            .count() as u64
            + 1,
        limits.generations_per_board,
        "Board retained generation",
    )?;
    if ctx
        .db
        .scene_generation()
        .board_id()
        .filter(&board_id)
        .filter(|g| g.state == "staging")
        .count()
        >= 2
    {
        return Err("Finish or cancel an existing staged generation first".into());
    }
    let retained_floor = ctx
        .db
        .scene_generation()
        .board_id()
        .filter(&board_id)
        .map(|g| g.revision_floor)
        .max()
        .unwrap_or(0);
    let revision_floor = active_elements(ctx, &board_id)
        .iter()
        .map(|e| e.revision)
        .max()
        .unwrap_or(0)
        .max(b.revision)
        .max(retained_floor)
        + 1;
    ctx.db.scene_generation().insert(SceneGeneration {
        id,
        board_id,
        generation_id,
        actor: ctx.sender(),
        base_revision: expected_revision,
        revision_floor,
        expected_count,
        received_count: 0,
        bytes: 0,
        state: "staging".into(),
        created_at: now(ctx),
        retired_at: 0,
        label,
        source_snapshot_id: String::new(),
    });
    Ok(())
}
#[spacetimedb::reducer]
pub fn stage_scene_elements(
    ctx: &ReducerContext,
    board_id: String,
    generation_id: String,
    elements: Vec<GenerationElement>,
) -> Result<(), String> {
    access(ctx, &board_id, 3, true)?;
    let mut g = ctx
        .db
        .scene_generation()
        .id()
        .find(key(&board_id, &generation_id))
        .ok_or("Generation unavailable")?;
    if g.actor != ctx.sender() || g.state != "staging" || g.created_at < now(ctx) - DAY {
        return Err("Generation unavailable or expired".into());
    }
    if elements.is_empty()
        || elements.len() > 250
        || elements.iter().map(|e| e.json.len()).sum::<usize>() > 512 * 1024
    {
        return Err("Stage 1..250 elements and at most 512 KiB per batch".into());
    }
    let mut ids = HashSet::new();
    for e in elements {
        id_valid(&e.id)?;
        validate_json(&e.id, &e.json)?;
        if !ids.insert(e.id.clone()) {
            return Err("Duplicate element in staging batch".into());
        }
        let value: serde_json::Value =
            serde_json::from_str(&e.json).map_err(|_| "Invalid staged element")?;
        let json = value.to_string();
        let physical = generation_key(&board_id, &generation_id, &e.id);
        if let Some(prior) = ctx.db.element().id().find(&physical) {
            if prior.json != json {
                return Err(
                    "A staged element cannot be changed; cancel and start a new generation".into(),
                );
            }
            continue;
        }
        g.received_count += 1;
        g.bytes += json.len() as u64;
        if g.received_count > g.expected_count || g.bytes > resource_limits(ctx).scene_bytes {
            return Err("Staged generation exceeds its count or 8 MiB limit".into());
        }
        content_insert_element(ctx, Element {
            id: physical,
            element_id: e.id,
            board_id: board_id.clone(),
            deleted: value
                .get("isDeleted")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
            json,
            revision: g.revision_floor,
        });
    }
    ctx.db.scene_generation().id().update(g);
    check_content_budget(ctx)?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn activate_scene_generation(
    ctx: &ReducerContext,
    board_id: String,
    generation_id: String,
    op_id: String,
    issued_at: i64,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, true)?;
    if retry(ctx, &board_id, &op_id, issued_at)? {
        return Ok(());
    }
    let mut g = ctx
        .db
        .scene_generation()
        .id()
        .find(key(&board_id, &generation_id))
        .ok_or("Generation unavailable")?;
    if g.actor != ctx.sender()
        || g.state != "staging"
        || g.created_at < now(ctx) - DAY
        || g.received_count != g.expected_count
    {
        return Err("Staged generation is incomplete, expired or unavailable".into());
    }
    if b.revision != g.base_revision {
        return Err("Board changed while staging; cancel and reload before retrying".into());
    }
    no_active_editors(ctx, &board_id)?;
    let replacement: Vec<_> = ctx
        .db
        .element()
        .board_id()
        .filter(&board_id)
        .filter(|e| e.id == generation_key(&board_id, &generation_id, &e.element_id))
        .collect();
    if replacement.len() != g.expected_count as usize {
        return Err("Staged generation manifest count mismatch".into());
    }
    let live: HashSet<_> = replacement
        .iter()
        .filter(|e| !e.deleted)
        .map(|e| e.element_id.clone())
        .collect();
    let limits = resource_limits(ctx);
    if live.len() > limits.live_elements as usize
        || replacement.len() > limits.retained_elements as usize
        || g.bytes > limits.scene_bytes
    {
        return Err("Staged scene exceeds the current operator resource policy".into());
    }
    for e in &replacement {
        let value: serde_json::Value =
            serde_json::from_str(&e.json).map_err(|_| "Invalid staged JSON")?;
        if !e.deleted {
            validate_refs(&value, &live)?;
            if value.get("type").and_then(|v| v.as_str()) == Some("image")
                && value
                    .get("fileId")
                    .and_then(|v| v.as_str())
                    .and_then(|id| ctx.db.asset().id().find(id.to_string()))
                    .map(|a| a.board_id)
                    != Some(board_id.clone())
            {
                return Err("Staged image asset unavailable or belongs to another board".into());
            }
        }
    }
    // Existing records are already immutable inside the staged generation. The switch
    // changes one pointer; readers never subscribe to partially uploaded batches.
    snapshot_insert(
        ctx,
        &b,
        format!("pre-stage-{}-{}", b.revision, now(ctx)),
        "Before generation activation".into(),
    )?;
    let old_generation = active_generation_id(ctx, &board_id);
    if let Some(mut old) = ctx
        .db
        .scene_generation()
        .id()
        .find(key(&board_id, &old_generation))
    {
        old.state = "retired".into();
        old.retired_at = now(ctx);
        ctx.db.scene_generation().id().update(old);
    } else if old_generation.is_empty() {
        let previous = active_elements(ctx, &board_id);
        ctx.db.scene_generation().insert(SceneGeneration {
            id: key(&board_id, ""),
            board_id: board_id.clone(),
            generation_id: String::new(),
            actor: b.owner_id,
            base_revision: b.revision,
            revision_floor: 0,
            expected_count: previous.len() as u32,
            received_count: previous.len() as u32,
            bytes: previous.iter().map(|e| e.json.len() as u64).sum(),
            state: "retired".into(),
            created_at: now(ctx),
            retired_at: now(ctx),
            label: "Previous board generation".into(),
            source_snapshot_id: String::new(),
        });
    }
    // A new generation starts strictly above every active revision, so old field
    // baselines also fail closed even when a client retains an unsent text draft.
    let active = ActiveGeneration {
        board_id: board_id.clone(),
        generation_id: generation_id.clone(),
        history_after: b.revision + 1,
    };
    if ctx
        .db
        .active_generation()
        .board_id()
        .find(&board_id)
        .is_some()
    {
        ctx.db.active_generation().board_id().update(active);
    } else {
        ctx.db.active_generation().insert(active);
    }
    for mut c in ctx
        .db
        .comment()
        .board_id()
        .filter(&board_id)
        .filter(|c| !c.element_id.is_empty() && !live.contains(&c.element_id))
    {
        c.element_id.clear();
        content_update_comment(ctx, c);
    }
    g.state = "active".into();
    ctx.db.scene_generation().id().update(g);
    record(ctx, &board_id, &op_id);
    touch(ctx, b, "Staged scene activated")?;
    Ok(())
}
#[spacetimedb::reducer]
pub fn cancel_scene_generation(
    ctx: &ReducerContext,
    board_id: String,
    generation_id: String,
) -> Result<(), String> {
    let b = access(ctx, &board_id, 3, false)?;
    let mut g = ctx
        .db
        .scene_generation()
        .id()
        .find(key(&board_id, &generation_id))
        .ok_or("Generation unavailable")?;
    if (g.actor != ctx.sender() && b.owner_id != ctx.sender()) || g.state != "staging" {
        return Err("Only an unfinished generation can be cancelled".into());
    }
    g.state = "aborted".into();
    g.retired_at = now(ctx);
    ctx.db.scene_generation().id().update(g);
    Ok(())
}
#[spacetimedb::reducer]
pub fn apply_scene_generation(
    ctx: &ReducerContext,
    board_id: String,
    generation_id: String,
    session_id: String,
    op_id: String,
    issued_at: i64,
    patches: Vec<FieldPatch>,
) -> Result<(), String> {
    access(ctx, &board_id, 3, true)?;
    // Receipts are authoritative even if a later generation has superseded this command.
    if retry(ctx, &board_id, &op_id, issued_at)? {
        return Ok(());
    }
    if active_generation_id(ctx, &board_id) != generation_id {
        return Err("Board generation changed; preserve your draft and reload".into());
    }
    apply_scene_fields_impl(ctx, board_id, session_id, op_id, issued_at, patches)
}
#[spacetimedb::reducer]
pub fn begin_snapshot_generation(
    ctx: &ReducerContext,
    id: String,
    generation_id: String,
) -> Result<(), String> {
    let snapshot = ctx
        .db
        .snapshot()
        .id()
        .find(&id)
        .ok_or("Checkpoint unavailable")?;
    let b = access(ctx, &snapshot.board_id, 3, true)?;
    let values: Vec<Element> = serde_json::from_str(&snapshot.elements_json)
        .map_err(|_| "Checkpoint content unavailable")?;
    let live: Vec<_> = values.into_iter().filter(|e| !e.deleted).collect();
    let mut label = format!("Restore: {}", snapshot.label);
    while label.len() > 200 {
        label.pop();
    }
    begin_scene_generation(
        ctx,
        b.id.clone(),
        generation_id.clone(),
        b.revision,
        live.len() as u32,
        label,
    )?;
    let mut generation = ctx
        .db
        .scene_generation()
        .id()
        .find(key(&b.id, &generation_id))
        .ok_or("Generation unavailable")?;
    if !generation.source_snapshot_id.is_empty() && generation.source_snapshot_id != id {
        return Err("Restore source cannot change".into());
    }
    generation.source_snapshot_id = id;
    ctx.db.scene_generation().id().update(generation);
    Ok(())
}
#[spacetimedb::reducer]
pub fn stage_snapshot_batch(
    ctx: &ReducerContext,
    id: String,
    generation_id: String,
    offset: u32,
    count: u32,
) -> Result<(), String> {
    if count == 0 || count > 250 {
        return Err("Restore 1..250 checkpoint elements per batch".into());
    }
    let snapshot = ctx
        .db
        .snapshot()
        .id()
        .find(&id)
        .ok_or("Checkpoint unavailable")?;
    access(ctx, &snapshot.board_id, 3, true)?;
    let generation = ctx
        .db
        .scene_generation()
        .id()
        .find(key(&snapshot.board_id, &generation_id))
        .ok_or("Generation unavailable")?;
    if generation.source_snapshot_id != id {
        return Err("Checkpoint does not match this restore".into());
    }
    let values: Vec<Element> = serde_json::from_str(&snapshot.elements_json)
        .map_err(|_| "Checkpoint content unavailable")?;
    let mut bytes = 0usize;
    let elements: Vec<_> = values
        .into_iter()
        .filter(|e| !e.deleted)
        .skip(offset as usize)
        .take(count as usize)
        .take_while(|e| {
            bytes += e.json.len();
            bytes <= 500 * 1024
        })
        .map(|e| GenerationElement {
            id: e.element_id,
            json: e.json,
        })
        .collect();
    stage_scene_elements(ctx, snapshot.board_id, generation_id, elements)
}
#[spacetimedb::view(accessor=my_scene_generations, public)]
pub fn my_scene_generations(ctx: &ViewContext) -> Vec<GenerationView> {
    let mut rows = vec![];
    for b in accessible_boards(ctx) {
        rows.extend(
            ctx.db
                .scene_generation()
                .board_id()
                .filter(&b.id)
                .filter(|g| g.actor == ctx.sender() || b.owner_id == ctx.sender())
                .map(|g| GenerationView {
                    id: g.id,
                    board_id: g.board_id,
                    generation_id: g.generation_id,
                    base_revision: g.base_revision,
                    expected_count: g.expected_count,
                    received_count: g.received_count,
                    bytes: g.bytes,
                    state: g.state,
                    created_at: g.created_at,
                    label: g.label,
                    source_snapshot_id: g.source_snapshot_id,
                }),
        );
    }
    rows
}

fn collect_staging(ctx: &ReducerContext) {
    // Cancelled/unpublished data has no reader or recovery reference. Keep the ID
    // tombstone through the retry window; clean bytes in bounded transactions.
    let candidate = ctx.db.scene_generation().iter().find(|g| {
        g.state == "aborted"
            || ((g.state == "staging" || g.state == "cancelled") && g.created_at < now(ctx) - DAY)
    });
    if let Some(mut g) = candidate {
        if g.state != "aborted" {
            g.state = "aborted".into();
            g.retired_at = now(ctx);
        }
        let elements: Vec<_> = ctx
            .db
            .element()
            .board_id()
            .filter(&g.board_id)
            .filter(|e| e.id == generation_key(&g.board_id, &g.generation_id, &e.element_id))
            .take(250)
            .collect();
        let done = elements.len() < 250;
        for e in elements {
            ctx.db.element_fields().id().delete(&e.id);
            content_delete_element(ctx, e.id);
        }
        if done && g.created_at < now(ctx) - DAY {
            ctx.db.scene_generation().id().delete(g.id);
        } else {
            if done {
                g.state = "cancelled".into();
            }
            ctx.db.scene_generation().id().update(g);
        }
    }
}
