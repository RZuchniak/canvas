#[spacetimedb::table(accessor=asset_upload)]
pub struct AssetUpload {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub board_id: String,
    #[index(btree)]
    pub actor: Identity,
    pub mime_type: String,
    pub size: u64,
    pub sha256: String,
    pub expires_at: i64,
}
#[spacetimedb::table(accessor=upload_cleanup)]
pub struct UploadCleanup {
    #[primary_key]
    pub id: String,
    pub board_id: String,
    pub claimed_at: i64,
}
#[spacetimedb::table(accessor=asset_origin)]
pub struct AssetOrigin {
    #[primary_key]
    pub id: String,
    #[index(btree)]
    pub identity: Identity,
}
fn asset_metadata_valid(mime: &str, size: u64, digest: &str) -> Result<(), String> {
    if !matches!(
        mime,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp"
    ) || size == 0
        || size > 20 * 1024 * 1024
        || digest.len() != 64
        || !digest.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err("Invalid asset metadata".into());
    }
    Ok(())
}
#[spacetimedb::reducer]
pub fn begin_asset_upload(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
    mime_type: String,
    size: u64,
    sha256: String,
) -> Result<(), String> {
    access(ctx, &board_id, 3, true)?;
    id_valid(&id)?;
    asset_metadata_valid(&mime_type, size, &sha256)?;
    if ctx.db.upload_cleanup().id().find(&id).is_some() || ctx.db.asset().id().find(&id).is_some() {
        return Err("Upload ID already used".into());
    }
    if let Some(upload) = ctx.db.asset_upload().id().find(&id) {
        return if upload.board_id == board_id
            && upload.actor == ctx.sender()
            && upload.mime_type == mime_type
            && upload.size == size
            && upload.sha256 == sha256
            && upload.expires_at > now(ctx)
        {
            Ok(())
        } else {
            Err("Upload reservation unavailable".into())
        };
    }
    if ctx
        .db
        .asset_upload()
        .actor()
        .filter(ctx.sender())
        .filter(|u| u.expires_at > now(ctx))
        .count()
        >= 16
    {
        return Err("Finish existing uploads before starting more".into());
    }
    check_asset_reservation(ctx, &board_id, size)?;
    ctx.db.asset_upload().insert(AssetUpload {
        id,
        board_id,
        actor: ctx.sender(),
        mime_type,
        size,
        sha256,
        expires_at: now(ctx) + 15 * 60_000,
    });
    Ok(())
}
#[spacetimedb::reducer]
pub fn claim_upload_cleanup(
    ctx: &ReducerContext,
    board_id: String,
    id: String,
) -> Result<(), String> {
    if ctx.db.archive_worker().id().find(0).map(|w| w.identity) != Some(ctx.sender()) {
        return Err("Storage worker only".into());
    }
    id_valid(&id)?;
    id_valid(&board_id)?;
    if ctx.db.asset().id().find(&id).is_some() {
        return Err("Registered assets must be retained for boards, history and archives".into());
    }
    if let Some(upload) = ctx.db.asset_upload().id().find(&id) {
        if upload.expires_at > now(ctx) {
            return Err("Upload is still in progress".into());
        }
    }
    if let Some(tombstone) = ctx.db.upload_cleanup().id().find(&id) {
        return if tombstone.board_id == board_id {
            Ok(())
        } else {
            Err("Cleanup ID belongs to another board".into())
        };
    }
    // Tombstoning and metadata checks share a transaction. A late upload commit
    // can never race a filesystem deletion after this claim has succeeded.
    ctx.db.asset_upload().id().delete(&id);
    ctx.db.upload_cleanup().insert(UploadCleanup {
        id,
        board_id,
        claimed_at: now(ctx),
    });
    Ok(())
}
