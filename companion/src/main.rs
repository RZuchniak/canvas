use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{env, io::Cursor, path::PathBuf, sync::Arc, time::Duration};
use tokio::{fs, io::AsyncWriteExt};
use tower_http::services::{ServeDir, ServeFile};
mod archival;
mod security_reports;
mod uploads;

type ApiResult<T> = Result<T, ApiError>;
#[derive(Debug)]
struct ApiError(StatusCode, &'static str);
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error": self.1}))).into_response()
    }
}
fn error(code: StatusCode, message: &'static str) -> ApiError {
    ApiError(code, message)
}
fn storage_error(_: impl std::fmt::Debug) -> ApiError {
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Asset storage unavailable",
    )
}
// SpacetimeDB v2.12.0 reducer_outcome_response maps Failed to HTTP 530:
// https://github.com/clockworklabs/SpacetimeDB/blob/v2.12.0/crates/client-api/src/routes/database.rs
fn reducer_rejected(status: reqwest::StatusCode) -> bool {
    status.is_client_error() || status.as_u16() == 530
}

#[derive(Clone)]
struct AppState {
    client: reqwest::Client,
    internal_uri: String,
    database: String,
    assets: PathBuf,
    archives: PathBuf,
    security_reports: PathBuf,
    report_requests: security_reports::ReportRequests,
    config: Value,
    max_bytes: usize,
}
impl AppState {
    fn from_env() -> Self {
        let database = env::var("CANVAS_DATABASE").unwrap_or_else(|_| "canvas".into());
        assert!(safe_id(&database), "Invalid CANVAS_DATABASE");
        let public_uri =
            env::var("CANVAS_SPACETIME_URI").unwrap_or_else(|_| "http://localhost:8080".into());
        let issuer = env::var("CANVAS_OIDC_ISSUER").unwrap_or_default();
        let oidc = if issuer.is_empty() {
            Value::Null
        } else {
            json!({"issuer":issuer,"clientId":env::var("CANVAS_OIDC_CLIENT_ID").expect("CANVAS_OIDC_CLIENT_ID required"),"redirectUri":env::var("CANVAS_OIDC_REDIRECT_URI").expect("CANVAS_OIDC_REDIRECT_URI required")})
        };
        let shared_client = env::var("CANVAS_SHARED_OIDC_CLIENT_ID").unwrap_or_default();
        let frontend = env::var("CANVAS_FRONTEND_ORIGIN").unwrap_or_default();
        let shared_oidc = if issuer.is_empty() || shared_client.is_empty() || frontend.is_empty() {
            Value::Null
        } else {
            json!({"issuer":issuer,"clientId":shared_client,"redirectUri":format!("{}/", frontend.trim_end_matches('/'))})
        };
        Self {
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap(),
            internal_uri: env::var("CANVAS_SPACETIME_INTERNAL_URI")
                .unwrap_or_else(|_| "http://127.0.0.1:3000".into())
                .trim_end_matches('/')
                .into(),
            database: database.clone(),
            assets: env::var("CANVAS_ASSET_DIR")
                .unwrap_or_else(|_| "./data/assets".into())
                .into(),
            archives: env::var("CANVAS_ARCHIVE_DIR")
                .unwrap_or_else(|_| "./data/archives".into())
                .into(),
            security_reports: env::var("CANVAS_SECURITY_REPORTS_DIR")
                .unwrap_or_else(|_| "./data/security-reports".into())
                .into(),
            report_requests: security_reports::requests(),
            config: json!({"spacetimeUri":public_uri,"database":database,"oidc":oidc,"sharedOidc":shared_oidc,"securityReportUrl":"/security/report"}),
            max_bytes: env::var("CANVAS_MAX_UPLOAD_BYTES")
                .unwrap_or_else(|_| "10485760".into())
                .parse()
                .expect("Invalid upload limit"),
        }
    }
    fn database_url(&self) -> String {
        format!("{}/v1/database/{}", self.internal_uri, self.database)
    }
    async fn authorize(&self, headers: &HeaderMap, board: &str, write: bool) -> ApiResult<String> {
        validate_id(board)?;
        let token = bearer(headers)?.to_owned();
        // Project only role so parsing never depends on product-type field ordering.
        let response = self
            .client
            .post(format!("{}/sql", self.database_url()))
            .bearer_auth(&token)
            .body(format!("SELECT role FROM my_boards WHERE id = '{board}'"))
            .send()
            .await
            .map_err(|_| error(StatusCode::SERVICE_UNAVAILABLE, "Database unavailable"))?;
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(error(StatusCode::UNAUTHORIZED, "Invalid credentials"));
        }
        if !response.status().is_success() {
            return Err(error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Authorization query failed",
            ));
        }
        let result: Value = response.json().await.map_err(|_| {
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Invalid authorization response",
            )
        })?;
        if !allows(&result, write) {
            return Err(error(StatusCode::FORBIDDEN, "Board access denied"));
        }
        Ok(token)
    }
}
fn safe_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}
fn validate_id(value: &str) -> ApiResult<()> {
    if safe_id(value) {
        Ok(())
    } else {
        Err(error(StatusCode::BAD_REQUEST, "Invalid identifier"))
    }
}
fn bearer(headers: &HeaderMap) -> ApiResult<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .filter(|s| !s.is_empty() && s.len() <= 16384 && !s.contains(char::is_whitespace))
        .ok_or_else(|| error(StatusCode::UNAUTHORIZED, "Bearer token required"))
}
fn allows(result: &Value, write: bool) -> bool {
    let Some(rows) = result
        .get(0)
        .and_then(|v| v.get("rows"))
        .and_then(Value::as_array)
    else {
        return false;
    };
    if rows.len() != 1 {
        return false;
    }
    let role = rows[0].get(0).and_then(Value::as_str).unwrap_or("");
    matches!(role, "owner" | "editor") || (!write && matches!(role, "viewer" | "commenter"))
}
fn image_mime(bytes: &[u8]) -> ApiResult<&'static str> {
    let format = image::guess_format(bytes).map_err(|_| {
        error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "PNG, JPEG, GIF or WebP required",
        )
    })?;
    let mime = match format {
        image::ImageFormat::Png => "image/png",
        image::ImageFormat::Jpeg => "image/jpeg",
        image::ImageFormat::Gif => "image/gif",
        image::ImageFormat::WebP => "image/webp",
        _ => {
            return Err(error(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "Unsupported image format",
            ))
        }
    };
    let (w, h) = image::ImageReader::with_format(Cursor::new(bytes), format)
        .into_dimensions()
        .map_err(|_| error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Invalid image header"))?;
    if w == 0 || h == 0 || u64::from(w) * u64::from(h) > 40_000_000 {
        return Err(error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Image exceeds 40 megapixels",
        ));
    }
    Ok(mime)
}
async fn upload(
    State(state): State<Arc<AppState>>,
    Path(board): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> ApiResult<Json<Value>> {
    let token = state.authorize(&headers, &board, true).await?;
    if bytes.is_empty() || bytes.len() > state.max_bytes {
        return Err(error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Image size exceeds configured limit",
        ));
    }
    let mime = image_mime(&bytes)?;
    if headers
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        != mime
    {
        return Err(error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Content-Type does not match image",
        ));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let digest = format!("{:x}", Sha256::digest(&bytes));
    let reserved = state
        .client
        .post(format!("{}/call/begin_asset_upload", state.database_url()))
        .bearer_auth(&token)
        .json(&json!([board, id, mime, bytes.len(), digest]))
        .send()
        .await
        .map_err(|_| {
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Upload reservation unavailable",
            )
        })?;
    if !reserved.status().is_success() {
        return Err(error(
            StatusCode::CONFLICT,
            "Upload quota or access policy rejected this upload",
        ));
    }
    let dir = state.assets.join(&board);
    fs::create_dir_all(&dir).await.map_err(storage_error)?;
    let temporary = dir.join(format!("{id}.part"));
    let final_path = dir.join(&id);
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .await
        .map_err(storage_error)?;
    file.write_all(&bytes).await.map_err(storage_error)?;
    file.sync_all().await.map_err(storage_error)?;
    drop(file);
    fs::rename(&temporary, &final_path)
        .await
        .map_err(storage_error)?;
    #[cfg(unix)]
    fs::File::open(&dir)
        .await
        .map_err(storage_error)?
        .sync_all()
        .await
        .map_err(storage_error)?;
    // Reducer rechecks current grants. A concurrent revocation cannot commit metadata.
    let registered = state
        .client
        .post(format!("{}/call/register_asset", state.database_url()))
        .bearer_auth(&token)
        .json(&json!([board, id, mime, bytes.len(), digest]))
        .send()
        .await;
    match registered {
        Ok(r) if r.status().is_success() => {}
        Ok(r) if reducer_rejected(r.status()) => {
            let _ = fs::remove_file(&final_path).await;
            return Err(error(
                StatusCode::CONFLICT,
                "Asset registration rejected; retry upload",
            ));
        }
        // A timeout can occur after commit. Keep bytes to avoid breaking committed metadata.
        _ => {
            return Err(error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Asset registration outcome unknown; retry upload",
            ));
        }
    }
    Ok(Json(
        json!({"id":id,"mimeType":mime,"size":bytes.len(),"sha256":digest,"url":format!("/api/assets/{board}/{id}")}),
    ))
}
async fn download(
    State(state): State<Arc<AppState>>,
    Path((board, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    validate_id(&id)?;
    state.authorize(&headers, &board, false).await?;
    let path = state.assets.join(&board).join(&id);
    let info = fs::metadata(&path)
        .await
        .map_err(|_| error(StatusCode::NOT_FOUND, "Asset not found"))?;
    if info.len() > state.max_bytes as u64 {
        return Err(error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Asset exceeds configured limit",
        ));
    }
    let bytes = fs::read(path).await.map_err(storage_error)?;
    let mime = image_mime(&bytes)?;
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "private, no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; sandbox",
            ),
        ],
        bytes,
    )
        .into_response())
}
async fn health(State(state): State<Arc<AppState>>) -> ApiResult<Json<Value>> {
    let response = state
        .client
        .get(state.database_url())
        .send()
        .await
        .map_err(|_| error(StatusCode::SERVICE_UNAVAILABLE, "Database unavailable"))?;
    if !response.status().is_success() {
        return Err(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Database not published",
        ));
    }
    Ok(Json(
        json!({"status":"ok","version":env!("CARGO_PKG_VERSION")}),
    ))
}
async fn instance(State(state): State<Arc<AppState>>, headers: HeaderMap) -> ApiResult<Response> {
    let unavailable = || {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Canvas database identity unavailable",
        )
    };
    let response = state
        .client
        .get(format!("{}/identity", state.database_url()))
        .send()
        .await
        .map_err(|_| unavailable())?;
    if !response.status().is_success() {
        return Err(unavailable());
    }
    let body = response.text().await.map_err(|_| unavailable())?;
    let identity = body.trim().trim_matches('"').trim_start_matches("0x");
    if identity.len() != 64 || !identity.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(unavailable());
    }
    let frontend = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok());
    let public_origin = state.config["spacetimeUri"]
        .as_str()
        .map(|uri| uri.trim_end_matches('/'));
    let oidc = if frontend.is_none() || frontend == public_origin {
        &state.config["oidc"]
    } else {
        &state.config["sharedOidc"]
    };
    Ok((
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::VARY, "Origin"),
        ],
        Json(json!({
            "protocol": 1,
            "id": identity.to_ascii_lowercase(),
            "oidc": oidc,
        })),
    )
        .into_response())
}
fn router(state: Arc<AppState>, static_dir: PathBuf) -> Router {
    let max_bytes = state.max_bytes;
    Router::new()
        .route("/api/health", get(health))
        .route("/api/instance", get(instance))
        .route(
            "/security/report",
            get(security_reports::form)
                .post(security_reports::submit)
                .layer(DefaultBodyLimit::max(security_reports::MAX_REPORT_REQUEST)),
        )
        .route(
            "/api/operator/security-reports",
            get(security_reports::list),
        )
        .route(
            "/api/operator/security-reports/{id}",
            post(security_reports::set_status).delete(security_reports::remove),
        )
        .route(
            "/api/config",
            get(|State(s): State<Arc<AppState>>| async move { Json(s.config.clone()) }),
        )
        .route("/api/assets/{board}", post(upload))
        .route("/api/assets/{board}/{id}", get(download))
        .route(
            "/api/archives/{board}/{id}",
            get(archival::download_archive),
        )
        .fallback_service(
            ServeDir::new(&static_dir)
                .not_found_service(ServeFile::new(static_dir.join("index.html"))),
        )
        .layer(DefaultBodyLimit::max(max_bytes))
        .with_state(state)
}
#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();
    let configuration = AppState::from_env();
    if env::args().any(|arg| arg == "--archive-health") {
        let healthy = fs::metadata(configuration.archives.join(".worker-health"))
            .await
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|m| m.elapsed().ok())
            .map(|age| age < Duration::from_secs(120))
            .unwrap_or(false);
        std::process::exit(if healthy { 0 } else { 1 });
    }
    if env::args().any(|arg| arg == "--archive-worker") {
        archival::run_worker(configuration).await;
        return;
    }
    let state = Arc::new(configuration);
    fs::create_dir_all(&state.assets)
        .await
        .expect("Create asset directory");
    let app = router(
        state,
        env::var("CANVAS_STATIC_DIR")
            .unwrap_or_else(|_| "../dist".into())
            .into(),
    );
    let listener = tokio::net::TcpListener::bind(
        env::var("CANVAS_LISTEN").unwrap_or_else(|_| "127.0.0.1:8081".into()),
    )
    .await
    .unwrap();
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown())
        .await
        .unwrap();
}
async fn shutdown() {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = terminate.recv() => {} }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn path_and_sql_injection_rejected() {
        for id in ["../x", "x/y", "a' OR 1=1", "", "a\\b", "%2e%2e"] {
            assert!(!safe_id(id));
        }
        assert!(safe_id("board-01_abc"));
    }
    #[test]
    fn role_checks_fail_closed() {
        for role in ["owner", "editor", "commenter", "viewer", "admin", ""] {
            let result = json!([{"rows":[[role]]}]);
            assert_eq!(allows(&result, true), matches!(role, "owner" | "editor"));
            assert_eq!(
                allows(&result, false),
                matches!(role, "owner" | "editor" | "commenter" | "viewer")
            );
        }
        for malformed in [
            json!([]),
            json!([{"rows":[]}]),
            json!([{"rows":[["owner"],["owner"]]}]),
            json!({"role":"owner"}),
        ] {
            assert!(!allows(&malformed, false));
        }
    }
    #[test]
    fn no_svg_or_fake_images() {
        assert!(image_mime(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>").is_err());
        assert!(image_mime(b"\x89PNG\r\n\x1a\n").is_err());
    }
    #[test]
    fn credentials_required() {
        let mut headers = HeaderMap::new();
        assert!(bearer(&headers).is_err());
        headers.insert(header::AUTHORIZATION, "Bearer token".parse().unwrap());
        assert_eq!(bearer(&headers).unwrap(), "token");
        headers.insert(header::AUTHORIZATION, "Bearer a b".parse().unwrap());
        assert!(bearer(&headers).is_err());
    }
    #[tokio::test]
    async fn asset_requests_check_current_grants_and_forward_credentials() {
        use axum::{
            body::{to_bytes, Body},
            http::Request,
        };
        use tower::ServiceExt;
        let role = Arc::new(tokio::sync::RwLock::new("viewer".to_string()));
        let mock = Router::new()
            .route(
                "/v1/database/canvas/sql",
                post({
                    let role = role.clone();
                    move |headers: HeaderMap, body: String| {
                        let role = role.clone();
                        async move {
                            assert_eq!(headers[header::AUTHORIZATION], "Bearer real-caller");
                            assert_eq!(body, "SELECT role FROM my_boards WHERE id = 'board-1'");
                            let role = role.read().await.clone();
                            Json(if role.is_empty() {
                                json!([{"rows":[]}])
                            } else {
                                json!([{"rows":[[role]]}])
                            })
                        }
                    }
                }),
            )
            .route(
                "/v1/database/canvas/call/begin_asset_upload",
                post(|headers: HeaderMap, Json(args): Json<Value>| async move {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer real-caller");
                    assert_eq!(args[0], "board-1");
                    assert_eq!(args[2], "image/png");
                    StatusCode::OK
                }),
            )
            .route(
                "/v1/database/canvas/call/register_asset",
                post(|headers: HeaderMap, Json(args): Json<Value>| async move {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer real-caller");
                    assert_eq!(args[0], "board-1");
                    assert_eq!(args[2], "image/png");
                    StatusCode::OK
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, mock).await.unwrap();
        });
        let temporary = tempfile::tempdir().unwrap();
        let state = Arc::new(AppState {
            client: reqwest::Client::new(),
            internal_uri: format!("http://{address}"),
            database: "canvas".into(),
            assets: temporary.path().join("assets"),
            archives: temporary.path().join("archives"),
            security_reports: temporary.path().join("security-reports"),
            report_requests: security_reports::requests(),
            config: json!({}),
            max_bytes: 1024,
        });
        let app = router(state, temporary.path().join("static"));
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(1, 1)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let payload = png.into_inner();
        let request = || {
            Request::builder()
                .method("POST")
                .uri("/api/assets/board-1")
                .header(header::AUTHORIZATION, "Bearer real-caller")
                .header(header::CONTENT_TYPE, "image/png")
                .body(Body::from(payload.clone()))
                .unwrap()
        };
        assert_eq!(
            app.clone().oneshot(request()).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        *role.write().await = "editor".into();
        let uploaded = app.clone().oneshot(request()).await.unwrap();
        assert_eq!(uploaded.status(), StatusCode::OK);
        let metadata: Value =
            serde_json::from_slice(&to_bytes(uploaded.into_body(), 2048).await.unwrap()).unwrap();
        let url = metadata["url"].as_str().unwrap();
        let download = || {
            Request::builder()
                .uri(url)
                .header(header::AUTHORIZATION, "Bearer real-caller")
                .body(Body::empty())
                .unwrap()
        };
        let downloaded = app.clone().oneshot(download()).await.unwrap();
        assert_eq!(downloaded.status(), StatusCode::OK);
        assert_eq!(
            to_bytes(downloaded.into_body(), 1024)
                .await
                .unwrap()
                .as_ref(),
            payload.as_slice()
        );
        *role.write().await = String::new();
        assert_eq!(
            app.clone().oneshot(download()).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            app.oneshot(Request::builder().uri(url).body(Body::empty()).unwrap())
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        server.abort();
    }
}
