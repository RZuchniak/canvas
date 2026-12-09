use super::*;
pub async fn collect_uploads(
    state: &AppState,
    token: &str,
    cursor: &mut String,
) -> Result<(), String> {
    let root = match fs::canonicalize(&state.assets).await {
        Ok(path) => path,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("Upload cleanup root: {e}")),
    };
    let mut boards = fs::read_dir(&root)
        .await
        .map_err(|e| format!("Upload cleanup scan: {e}"))?;
    let mut candidates = Vec::new();
    while let Some(board) = boards
        .next_entry()
        .await
        .map_err(|e| format!("Upload cleanup board: {e}"))?
    {
        let Some(board_id) = board.file_name().to_str().map(String::from) else {
            continue;
        };
        if !safe_id(&board_id)
            || !board
                .file_type()
                .await
                .map_err(|e| format!("Upload cleanup type: {e}"))?
                .is_dir()
        {
            continue;
        }
        let mut files = fs::read_dir(board.path())
            .await
            .map_err(|e| format!("Upload cleanup directory: {e}"))?;
        while let Some(file) = files
            .next_entry()
            .await
            .map_err(|e| format!("Upload cleanup file: {e}"))?
        {
            let Some(filename) = file.file_name().to_str().map(String::from) else {
                continue;
            };
            let id = filename
                .strip_suffix(".part")
                .unwrap_or(&filename)
                .to_string();
            if uuid::Uuid::parse_str(&id).is_err()
                || !file
                    .file_type()
                    .await
                    .map_err(|e| format!("Upload cleanup type: {e}"))?
                    .is_file()
            {
                continue;
            }
            let info = file
                .metadata()
                .await
                .map_err(|e| format!("Upload cleanup metadata: {e}"))?;
            let old = info
                .modified()
                .ok()
                .and_then(|t| t.elapsed().ok())
                .map(|age| age >= Duration::from_secs(86400))
                .unwrap_or(false);
            let key = format!("{board_id}/{filename}");
            if old && key > *cursor {
                candidates.push((key, board_id.clone(), id, file.path()));
            }
        }
    }
    candidates.sort_by(|a, b| a.0.cmp(&b.0));
    let more = candidates.len() > 250;
    for (key, board, id, path) in candidates.into_iter().take(250) {
        let response = state
            .client
            .post(format!(
                "{}/call/claim_upload_cleanup",
                state.database_url()
            ))
            .bearer_auth(token)
            .json(&json!([board, id]))
            .send()
            .await
            .map_err(|e| format!("Upload cleanup claim: {e}"))?;
        if response.status().is_success() {
            let resolved = fs::canonicalize(&path)
                .await
                .map_err(|e| format!("Upload cleanup target: {e}"))?;
            if !resolved.starts_with(&root)
                || !fs::symlink_metadata(&path)
                    .await
                    .map_err(|e| format!("Upload cleanup target: {e}"))?
                    .is_file()
            {
                return Err("Upload cleanup target escaped storage root".into());
            }
            fs::remove_file(&path)
                .await
                .map_err(|e| format!("Remove abandoned upload: {e}"))?;
        } else {
            let status = response.status();
            let message = response
                .text()
                .await
                .map_err(|_| "Upload cleanup rejection could not be read")?;
            if status.as_u16() != 530
                || ![
                    "Registered assets must be retained",
                    "Upload is still in progress",
                    "Cleanup ID belongs to another board",
                ]
                .iter()
                .any(|reason| message.contains(reason))
            {
                return Err(format!("Upload cleanup claim status {status}: {message}"));
            }
        }
        *cursor = key;
    }
    if !more {
        cursor.clear();
    }
    Ok(())
}
