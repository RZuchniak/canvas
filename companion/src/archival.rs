use super::*;
const MAX_ARCHIVE_BYTES: usize = 64 * 1024 * 1024;

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn archive_id_valid(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit())
}
async fn verified_file(path: &std::path::Path, hash: &str, size: u64) -> Result<Vec<u8>, String> {
    let metadata = fs::symlink_metadata(path)
        .await
        .map_err(|e| format!("Archive metadata: {e}"))?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() != size
        || size > MAX_ARCHIVE_BYTES as u64
    {
        return Err("Archive type or size mismatch".into());
    }
    let bytes = fs::read(path)
        .await
        .map_err(|e| format!("Archive read: {e}"))?;
    if bytes.len() as u64 != size || digest(&bytes) != hash {
        return Err("Archive checksum mismatch".into());
    }
    Ok(bytes)
}
async fn persist_archive(
    directory: &std::path::Path,
    id: &str,
    hash: &str,
    size: u64,
    payload: &[u8],
) -> Result<(), String> {
    if !archive_id_valid(id)
        || !archive_id_valid(hash)
        || payload.len() as u64 != size
        || payload.len() > MAX_ARCHIVE_BYTES
        || digest(payload) != hash
    {
        return Err("Archive job failed integrity validation".into());
    }
    fs::create_dir_all(directory)
        .await
        .map_err(|e| format!("Create archive directory: {e}"))?;
    let final_path = directory.join(format!("{id}.json"));
    match fs::symlink_metadata(&final_path).await {
        Ok(_) => {
            verified_file(&final_path, hash, size).await?;
            return Ok(());
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Archive metadata: {e}")),
    }
    let temporary = directory.join(format!("{}.part", uuid::Uuid::new_v4()));
    let result = async {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temporary)
            .await
            .map_err(|e| format!("Create archive: {e}"))?;
        file.write_all(payload)
            .await
            .map_err(|e| format!("Write archive: {e}"))?;
        file.sync_all()
            .await
            .map_err(|e| format!("Sync archive: {e}"))?;
        drop(file);
        fs::rename(&temporary, &final_path)
            .await
            .map_err(|e| format!("Commit archive: {e}"))?;
        #[cfg(unix)]
        fs::File::open(directory)
            .await
            .map_err(|e| format!("Open archive directory: {e}"))?
            .sync_all()
            .await
            .map_err(|e| format!("Sync archive directory: {e}"))?;
        verified_file(&final_path, hash, size).await?;
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_file(&temporary).await;
    }
    result
}
pub async fn worker_step(state: &AppState, token: &str) -> Result<bool, String> {
    let response = state
        .client
        .post(format!("{}/sql", state.database_url()))
        .bearer_auth(token)
        .body("SELECT id,board_id,sha256,size,payload_json FROM archive_jobs")
        .send()
        .await
        .map_err(|e| format!("Archive query: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("Archive query status {}", response.status()));
    }
    let result: Value = response
        .json()
        .await
        .map_err(|_| "Invalid archive query response")?;
    let rows = result
        .get(0)
        .and_then(|r| r.get("rows"))
        .and_then(Value::as_array)
        .ok_or("Invalid archive job rows")?;
    if rows.is_empty() {
        return Ok(false);
    }
    if rows.len() != 1 {
        return Err("Archive worker expected one bounded job".into());
    }
    let row = &rows[0];
    let id = row[0].as_str().ok_or("Invalid archive ID")?;
    let hash = row[2].as_str().ok_or("Invalid archive checksum")?;
    let size = row[3].as_u64().ok_or("Invalid archive byte count")?;
    let payload = row[4].as_str().ok_or("Invalid archive content")?;
    persist_archive(&state.archives, id, hash, size, payload.as_bytes()).await?;
    let response = state
        .client
        .post(format!("{}/call/acknowledge_archive", state.database_url()))
        .bearer_auth(token)
        .json(&json!([id, hash, size]))
        .send()
        .await
        .map_err(|e| format!("Archive acknowledgement: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Archive acknowledgement status {}",
            response.status()
        ));
    }
    Ok(true)
}
pub async fn run_worker(state: AppState) {
    let token_path = env::var("CANVAS_ARCHIVE_TOKEN_FILE")
        .expect("CANVAS_ARCHIVE_TOKEN_FILE required for archive worker");
    let credential: Value = serde_json::from_slice(
        &fs::read(token_path)
            .await
            .expect("Read archive worker credential"),
    )
    .expect("Invalid worker credential JSON");
    let token = credential
        .get("token")
        .and_then(Value::as_str)
        .expect("Archive worker token missing");
    let mut shutting_down = std::pin::pin!(shutdown());
    let mut last_health = std::time::Instant::now() - Duration::from_secs(11);
    let mut last_cleanup = std::time::Instant::now() - Duration::from_secs(61);
    let mut cleanup_cursor = String::new();
    fs::create_dir_all(&state.archives)
        .await
        .expect("Create archive directory");
    loop {
        tokio::select! { _ = &mut shutting_down => break, _ = tokio::time::sleep(Duration::from_millis(500)) => {} }
        if let Err(message) = worker_step(&state, token).await {
            tracing::warn!("{message}");
            tokio::select! { _ = &mut shutting_down => break, _ = tokio::time::sleep(Duration::from_secs(5)) => {} }
        } else if last_health.elapsed() >= Duration::from_secs(10) {
            let authorized = state
                .client
                .post(format!("{}/call/storage_worker_ping", state.database_url()))
                .bearer_auth(token)
                .json(&json!([]))
                .send()
                .await
                .map(|r| r.status().is_success())
                .unwrap_or(false);
            if !authorized {
                tracing::warn!(
                    "Storage worker identity was not authorized; check provisioned credentials"
                );
                continue;
            }
            if let Err(e) = fs::write(state.archives.join(".worker-health"), b"ok").await {
                tracing::warn!("Archive worker health write: {e}");
            } else {
                last_health = std::time::Instant::now();
            }
        }
        if last_cleanup.elapsed() >= Duration::from_secs(60) {
            if let Err(message) = uploads::collect_uploads(&state, token, &mut cleanup_cursor).await
            {
                tracing::warn!("{message}");
            }
            last_cleanup = std::time::Instant::now();
        }
    }
}
pub async fn download_archive(
    State(state): State<Arc<AppState>>,
    Path((board, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    if !archive_id_valid(&id) {
        return Err(error(StatusCode::BAD_REQUEST, "Invalid archive identifier"));
    }
    let token = state.authorize(&headers, &board, false).await?;
    let response = state
        .client
        .post(format!("{}/sql", state.database_url()))
        .bearer_auth(token)
        .body(format!(
            "SELECT sha256,size FROM board_archives WHERE board_id='{board}' AND id='{id}'"
        ))
        .send()
        .await
        .map_err(|_| {
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Archive metadata unavailable",
            )
        })?;
    if !response.status().is_success() {
        return Err(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Archive metadata unavailable",
        ));
    }
    let result: Value = response
        .json()
        .await
        .map_err(|_| error(StatusCode::SERVICE_UNAVAILABLE, "Invalid archive response"))?;
    let rows = result
        .get(0)
        .and_then(|r| r.get("rows"))
        .and_then(Value::as_array)
        .filter(|r| r.len() == 1)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Archive unavailable"))?;
    let hash = rows[0][0]
        .as_str()
        .ok_or_else(|| error(StatusCode::SERVICE_UNAVAILABLE, "Invalid archive checksum"))?;
    let size = rows[0][1]
        .as_u64()
        .ok_or_else(|| error(StatusCode::SERVICE_UNAVAILABLE, "Invalid archive size"))?;
    let bytes = verified_file(&state.archives.join(format!("{id}.json")), hash, size)
        .await
        .map_err(|_| {
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Archive missing or corrupt; restore from backup",
            )
        })?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "private, no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn archive_is_durable_idempotent_and_rejects_corruption() {
        let directory = tempfile::tempdir().unwrap();
        let payload = br#"{"format":1,"elements":[]}"#;
        let hash = digest(payload);
        let id = "a".repeat(64);
        persist_archive(directory.path(), &id, &hash, payload.len() as u64, payload)
            .await
            .unwrap();
        persist_archive(directory.path(), &id, &hash, payload.len() as u64, payload)
            .await
            .unwrap();
        assert!(persist_archive(
            directory.path(),
            "../escape",
            &hash,
            payload.len() as u64,
            payload
        )
        .await
        .is_err());
        assert!(persist_archive(
            directory.path(),
            &id,
            &"b".repeat(64),
            payload.len() as u64,
            payload
        )
        .await
        .is_err());
        fs::write(
            directory.path().join(format!("{id}.json")),
            vec![b'x'; payload.len()],
        )
        .await
        .unwrap();
        assert!(
            persist_archive(directory.path(), &id, &hash, payload.len() as u64, payload)
                .await
                .is_err()
        );
    }
    #[tokio::test]
    async fn failed_disk_write_cannot_be_acknowledged() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("not-a-directory");
        fs::write(&path, b"occupied").await.unwrap();
        let payload = b"{}";
        assert!(
            persist_archive(&path, &"a".repeat(64), &digest(payload), 2, payload)
                .await
                .is_err()
        );
        assert!(verified_file(&path, &digest(payload), 2).await.is_err());
    }
}
