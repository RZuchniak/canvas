#[spacetimedb::table(accessor=archive_worker)]
pub struct ArchiveWorker {
    #[primary_key]
    pub id: u8,
    pub identity: Identity,
}
#[spacetimedb::table(accessor=archive_record)]
pub struct ArchiveRecord {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    pub kind: String,
    pub source_id: String,
    pub sha256: String,
    pub size: u64,
    #[index(btree)]
    pub state: String,
    pub created_at: i64,
    pub not_before: i64,
    pub watermark: u64,
    pub payload_json: String,
}
#[derive(SpacetimeType)]
pub struct ArchiveJob {
    pub id: String,
    pub board_id: String,
    pub sha256: String,
    pub size: u64,
    pub payload_json: String,
}
#[derive(SpacetimeType)]
pub struct ArchiveView {
    pub id: String,
    pub board_id: String,
    pub kind: String,
    pub source_id: String,
    pub sha256: String,
    pub size: u64,
    pub created_at: i64,
    pub watermark: u64,
}
fn archive_id(kind: &str, source: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("{kind}:{}:{source}", source.len()).as_bytes())
    )
}
fn archived(ctx: &ReducerContext, kind: &str, source: &str) -> bool {
    ctx.db
        .archive_record()
        .id()
        .find(archive_id(kind, source))
        .is_some()
}
fn queue_archive(
    ctx: &ReducerContext,
    board_id: &str,
    kind: &str,
    source_id: &str,
    payload: serde_json::Value,
    not_before: i64,
    watermark: u64,
) {
    let id = archive_id(kind, source_id);
    if ctx.db.archive_record().id().find(&id).is_some() {
        return;
    }
    let payload_json = payload.to_string();
    ctx.db.archive_record().insert(ArchiveRecord {
        id,
        board_id: board_id.into(),
        kind: kind.into(),
        source_id: source_id.into(),
        sha256: format!("{:x}", Sha256::digest(payload_json.as_bytes())),
        size: payload_json.len() as u64,
        state: "pending".into(),
        created_at: now(ctx),
        not_before,
        watermark,
        payload_json,
    });
}
fn archive_history(ctx: &ReducerContext, h: &History) {
    if archived(ctx, "history", &h.id) {
        return;
    }
    let fields = ctx
        .db
        .field_history()
        .id()
        .find(&h.id)
        .map(|f| f.changes_json);
    let Ok(before) = serde_json::from_str::<serde_json::Value>(&h.before_json) else {
        return;
    };
    let Ok(after) = serde_json::from_str::<serde_json::Value>(&h.after_json) else {
        return;
    };
    let Ok(fields) = fields
        .map(|f| serde_json::from_str::<serde_json::Value>(&f))
        .transpose()
    else {
        return;
    };
    queue_archive(
        ctx,
        &h.board_id,
        "history",
        &h.id,
        serde_json::json!({"format":1,"kind":"history","boardId":h.board_id,"sourceId":h.id,"actor":h.actor.to_hex().to_string(),"sequence":h.sequence,"undone":h.undone,"before":before,"after":after,"fieldChanges":fields}),
        0,
        h.sequence,
    );
}
fn archive_snapshot(ctx: &ReducerContext, s: &Snapshot) {
    if archived(ctx, "snapshot", &s.id) {
        return;
    }
    let Ok(elements) = serde_json::from_str::<serde_json::Value>(&s.elements_json) else {
        return;
    };
    queue_archive(
        ctx,
        &s.board_id,
        "snapshot",
        &s.id,
        serde_json::json!({"format":1,"kind":"snapshot","boardId":s.board_id,"sourceId":s.id,"label":s.label,"createdAt":s.created_at,"authorName":s.author_name,"elements":elements}),
        0,
        0,
    );
}
fn archive_generation(ctx: &ReducerContext, g: &SceneGeneration) {
    if archived(ctx, "generation", &g.id) {
        return;
    }
    let elements: Vec<_> = ctx
        .db
        .element()
        .board_id()
        .filter(&g.board_id)
        .filter(|e| e.id == generation_key(&g.board_id, &g.generation_id, &e.element_id))
        .collect();
    queue_archive(
        ctx,
        &g.board_id,
        "generation",
        &g.id,
        serde_json::json!({"format":1,"kind":"generation","boardId":g.board_id,"sourceId":g.id,"generationId":g.generation_id,"elements":elements}),
        g.retired_at + DAY,
        g.base_revision,
    );
}
#[spacetimedb::reducer]
pub fn configure_archive_worker(ctx: &ReducerContext, identity: Identity) -> Result<(), String> {
    if ctx.db.operator().id().find(0).map(|o| o.identity) != Some(ctx.sender()) {
        return Err("Database publisher only".into());
    }
    let w = ArchiveWorker { id: 0, identity };
    if ctx.db.archive_worker().id().find(0).is_some() {
        ctx.db.archive_worker().id().update(w);
    } else {
        ctx.db.archive_worker().insert(w);
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn acknowledge_archive(
    ctx: &ReducerContext,
    id: String,
    sha256: String,
    size: u64,
) -> Result<(), String> {
    if ctx.db.archive_worker().id().find(0).map(|w| w.identity) != Some(ctx.sender()) {
        return Err("Archive worker only".into());
    }
    let mut record = ctx
        .db
        .archive_record()
        .id()
        .find(id)
        .ok_or("Archive unavailable")?;
    if record.sha256 != sha256 || record.size != size {
        return Err("Archive checksum or byte count mismatch".into());
    }
    if record.state != "pending" {
        return Ok(());
    }
    // Only the narrowly provisioned disk worker can attest fsync + checksum readback.
    record.state = "durable".into();
    record.payload_json.clear();
    ctx.db.archive_record().id().update(record);
    Ok(())
}
#[spacetimedb::reducer]
pub fn storage_worker_ping(ctx: &ReducerContext) -> Result<(), String> {
    if ctx.db.archive_worker().id().find(0).map(|w| w.identity) != Some(ctx.sender()) {
        return Err("Storage worker only".into());
    }
    Ok(())
}
fn collect_archives(ctx: &ReducerContext) {
    // Queue at most one retired generation per tick. Activation never blocks on disk.
    if let Some(g) = ctx
        .db
        .scene_generation()
        .iter()
        .find(|g| g.state == "retired" && !archived(ctx, "generation", &g.id))
    {
        archive_generation(ctx, &g);
    }
    let records: Vec<_> = ctx
        .db
        .archive_record()
        .state()
        .filter(&"durable".to_string())
        .filter(|record| record.not_before <= now(ctx))
        .collect();
    for mut record in records {
        if record.not_before > now(ctx) {
            continue;
        }
        match record.kind.as_str() {
            "history" => {
                ctx.db.field_history().id().delete(&record.source_id);
                ctx.db.history().id().delete(&record.source_id);
            }
            "snapshot" => {
                let pinned = ctx
                    .db
                    .scene_generation()
                    .board_id()
                    .filter(&record.board_id)
                    .any(|g| {
                        g.state == "staging"
                            && g.source_snapshot_id == record.source_id
                            && g.created_at >= now(ctx) - DAY
                    });
                if pinned {
                    continue;
                }
                if let Some(mut s) = ctx.db.snapshot().id().find(&record.source_id) {
                    s.elements_json.clear();
                    ctx.db.snapshot().id().update(s);
                }
            }
            "generation" => {
                if let Some(mut g) = ctx.db.scene_generation().id().find(&record.source_id) {
                    if active_generation_id(ctx, &g.board_id) == g.generation_id {
                        continue;
                    }
                    let elements: Vec<_> = ctx
                        .db
                        .element()
                        .board_id()
                        .filter(&g.board_id)
                        .filter(|e| {
                            e.id == generation_key(&g.board_id, &g.generation_id, &e.element_id)
                        })
                        .take(250)
                        .collect();
                    let complete = elements.len() < 250;
                    for e in elements {
                        ctx.db.element_fields().id().delete(&e.id);
                        ctx.db.element().id().delete(e.id);
                    }
                    if !complete {
                        continue;
                    }
                    g.state = "cold".into();
                    g.bytes = 0;
                    ctx.db.scene_generation().id().update(g);
                }
            }
            _ => continue,
        }
        record.state = "pruned".into();
        ctx.db.archive_record().id().update(record);
        // One bounded deletion batch per scheduler transaction.
        break;
    }
}
#[spacetimedb::view(accessor=archive_jobs, public)]
pub fn archive_jobs(ctx: &ViewContext) -> Vec<ArchiveJob> {
    if ctx.db.archive_worker().id().find(0).map(|w| w.identity) != Some(ctx.sender()) {
        return vec![];
    }
    ctx.db
        .archive_record()
        .state()
        .filter(&"pending".to_string())
        .min_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)))
        .map(|r| {
            vec![ArchiveJob {
                id: r.id,
                board_id: r.board_id,
                sha256: r.sha256,
                size: r.size,
                payload_json: r.payload_json,
            }]
        })
        .unwrap_or_default()
}
#[spacetimedb::view(accessor=board_archives, public)]
pub fn board_archives(ctx: &ViewContext) -> Vec<ArchiveView> {
    let mut rows = vec![];
    for b in accessible_boards(ctx) {
        rows.extend(
            ctx.db
                .archive_record()
                .board_id()
                .filter(&b.id)
                .filter(|r| r.state != "pending")
                .map(|r| ArchiveView {
                    id: r.id,
                    board_id: r.board_id,
                    kind: r.kind,
                    source_id: r.source_id,
                    sha256: r.sha256,
                    size: r.size,
                    created_at: r.created_at,
                    watermark: r.watermark,
                }),
        );
    }
    rows
}
