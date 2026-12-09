use super::*;
use axum::{response::Html, Form};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
pub const MAX_REPORT_REQUEST: usize = 16 * 1024;
const MAX_REPORT_FILES: usize = 1000;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Submission {
    submission_id: String,
    title: String,
    details: String,
    #[serde(default)]
    contact: String,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    id: String,
    title: String,
    details: String,
    contact: String,
    created_at: u64,
    version: String,
    closed: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReportStatus {
    closed: bool,
}
pub type ReportRequests = Arc<tokio::sync::Mutex<VecDeque<std::time::Instant>>>;
pub fn requests() -> ReportRequests {
    Arc::new(tokio::sync::Mutex::new(VecDeque::new()))
}
async fn write_report(
    root: &std::path::Path,
    path: &std::path::Path,
    report: &Report,
) -> ApiResult<()> {
    let bytes = serde_json::to_vec(report).map_err(storage_error)?;
    if bytes.len() > 32 * 1024 {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Report exceeds the storage limit after encoding",
        ));
    }
    let temporary = root.join(format!("{}.part", uuid::Uuid::new_v4()));
    let result = async {
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut file = options.open(&temporary).await.map_err(storage_error)?;
        file.write_all(&bytes).await.map_err(storage_error)?;
        file.sync_all().await.map_err(storage_error)?;
        drop(file);
        fs::rename(&temporary, path).await.map_err(storage_error)?;
        #[cfg(unix)]
        fs::File::open(root)
            .await
            .map_err(storage_error)?
            .sync_all()
            .await
            .map_err(storage_error)?;
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_file(&temporary).await;
    }
    result
}
fn private_headers() -> [(header::HeaderName, &'static str); 3] {
    [(header::CACHE_CONTROL, "private, no-store"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff"), (header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")]
}
pub async fn form() -> Response {
    let id = uuid::Uuid::new_v4();
    let html = format!(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Report a security issue · Canvas</title><style>body{{font:16px system-ui;color:#293344;background:#fcfcfb;margin:0}}main{{max-width:660px;margin:48px auto;padding:24px}}label{{display:block;margin:22px 0 6px;font-weight:600}}input,textarea{{display:block;box-sizing:border-box;width:100%;padding:12px;border:1px solid #cbd0dc;border-radius:6px;font:inherit}}button{{background:#4162ed;color:white;border:0;border-radius:6px;padding:12px 18px;font:inherit;margin-top:24px}}a{{color:#294bbd}}:focus-visible{{outline:3px solid #91a5ff;outline-offset:3px}}p{{line-height:1.6}}</style></head><body><main><a href="/">Canvas</a><h1>Report a security issue</h1><p>This private form sends your report to this instance’s administrators. No account is required. It does not notify an external service or upstream maintainer.</p><p>Describe the affected version, impact and steps to reproduce. Please omit passwords and bearer tokens.</p><form method="post" action="/security/report"><input type="hidden" name="submission_id" value="{id}"><label for="title">Summary</label><input id="title" name="title" required maxlength="180"><label for="details">Issue and reproduction steps</label><textarea id="details" name="details" required rows="12" maxlength="12000"></textarea><label for="contact">How to contact you (optional)</label><input id="contact" name="contact" maxlength="300" autocomplete="email"><button type="submit">Send private report</button></form><p>Reports are stored on this server and readable only by instance administrators. Keep the confirmation ID for follow-up.</p></main></body></html>"#
    );
    (private_headers(), Html(html)).into_response()
}
fn same_origin(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else {
        return true;
    };
    let Some(origin) = origin
        .to_str()
        .ok()
        .and_then(|v| reqwest::Url::parse(v).ok())
        .filter(|u| matches!(u.scheme(), "http" | "https"))
    else {
        return false;
    };
    let Some(host) = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| reqwest::Url::parse(&format!("{}://{v}", origin.scheme())).ok())
    else {
        return false;
    };
    origin.host_str() == host.host_str()
        && origin.port_or_known_default() == host.port_or_known_default()
}
fn report_path(root: &std::path::Path, id: &str) -> ApiResult<PathBuf> {
    let id = uuid::Uuid::parse_str(id)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "Invalid report identifier"))?;
    Ok(root.join(format!("{id}.json")))
}
async fn read_report(path: &std::path::Path) -> ApiResult<Report> {
    let info = fs::symlink_metadata(path)
        .await
        .map_err(|_| error(StatusCode::NOT_FOUND, "Report unavailable"))?;
    if !info.is_file() || info.file_type().is_symlink() || info.len() > 32 * 1024 {
        return Err(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Invalid report storage",
        ));
    }
    let report: Report = serde_json::from_slice(&fs::read(path).await.map_err(storage_error)?)
        .map_err(|_| error(StatusCode::SERVICE_UNAVAILABLE, "Invalid report storage"))?;
    if path.file_stem().and_then(|id| id.to_str()) != Some(report.id.as_str()) {
        return Err(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Report identity mismatch",
        ));
    }
    Ok(report)
}
pub async fn submit(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Form(submission): Form<Submission>,
) -> ApiResult<Response> {
    if !same_origin(&headers) {
        return Err(error(
            StatusCode::FORBIDDEN,
            "Submit the form from this Canvas instance",
        ));
    }
    if submission.title.trim().is_empty()
        || submission.title.len() > 720
        || submission.details.trim().is_empty()
        || submission.details.len() > 12000
        || submission.contact.len() > 300
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Summary, details or contact exceeds the form limits",
        ));
    }
    let path = report_path(&state.security_reports, &submission.submission_id)?;
    // The global bounded bucket avoids storing visitor IP addresses. Keep its
    // lock through the capacity check/write so concurrent posts cannot exceed it.
    let mut requests = state.report_requests.lock().await;
    while requests
        .front()
        .map(|t| t.elapsed() >= Duration::from_secs(600))
        .unwrap_or(false)
    {
        requests.pop_front();
    }
    if requests.len() >= 10 {
        return Err(error(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many reports; try again later",
        ));
    }
    requests.push_back(std::time::Instant::now());
    fs::create_dir_all(&state.security_reports)
        .await
        .map_err(storage_error)?;
    if fs::symlink_metadata(&path).await.is_ok() {
        let existing = read_report(&path).await?;
        if existing.title != submission.title
            || existing.details != submission.details
            || existing.contact != submission.contact
        {
            return Err(error(
                StatusCode::CONFLICT,
                "Confirmation ID already belongs to another report",
            ));
        }
        return Ok((private_headers(), Html(format!("<html lang=\"en\"><meta charset=\"utf-8\"><title>Report received</title><h1>Report received</h1><p>Confirmation ID: {}</p><a href=\"/\">Return to Canvas</a></html>", existing.id))).into_response());
    }
    let mut files = fs::read_dir(&state.security_reports)
        .await
        .map_err(storage_error)?;
    let mut count = 0;
    while let Some(file) = files.next_entry().await.map_err(storage_error)? {
        if [".json", ".part"]
            .iter()
            .any(|suffix| file.file_name().to_string_lossy().ends_with(suffix))
        {
            count += 1;
        }
    }
    if count >= MAX_REPORT_FILES {
        return Err(error(
            StatusCode::INSUFFICIENT_STORAGE,
            "Report inbox is full; contact your instance operator",
        ));
    }
    let report = Report {
        id: uuid::Uuid::parse_str(&submission.submission_id)
            .unwrap()
            .to_string(),
        title: submission.title,
        details: submission.details,
        contact: submission.contact,
        created_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(storage_error)?
            .as_secs(),
        version: env!("CARGO_PKG_VERSION").into(),
        closed: false,
    };
    write_report(&state.security_reports, &path, &report).await?;
    Ok((StatusCode::CREATED, private_headers(), Html(format!("<html lang=\"en\"><meta charset=\"utf-8\"><title>Report received</title><h1>Report received</h1><p>Confirmation ID: {}</p><a href=\"/\">Return to Canvas</a></html>", report.id))).into_response())
}
async fn administrator(state: &AppState, headers: &HeaderMap) -> ApiResult<()> {
    let token = bearer(headers)?;
    let response = state
        .client
        .post(format!("{}/sql", state.database_url()))
        .bearer_auth(token)
        .body("SELECT admin FROM my_admission")
        .send()
        .await
        .map_err(|_| {
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Administrator authorization unavailable",
            )
        })?;
    if !response.status().is_success() {
        return Err(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Administrator authorization unavailable",
        ));
    }
    let result: Value = response.json().await.map_err(|_| {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Invalid authorization response",
        )
    })?;
    if result
        .get(0)
        .and_then(|v| v.get("rows"))
        .and_then(Value::as_array)
        .filter(|r| r.len() == 1)
        .and_then(|r| r[0].get(0))
        .and_then(Value::as_bool)
        != Some(true)
    {
        return Err(error(StatusCode::FORBIDDEN, "Instance administrator only"));
    }
    Ok(())
}
pub async fn list(State(state): State<Arc<AppState>>, headers: HeaderMap) -> ApiResult<Response> {
    administrator(&state, &headers).await?;
    let mut files = match fs::read_dir(&state.security_reports).await {
        Ok(files) => files,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok((private_headers(), Json(Vec::<Report>::new())).into_response())
        }
        Err(e) => return Err(storage_error(e)),
    };
    let mut reports = vec![];
    while let Some(file) = files.next_entry().await.map_err(storage_error)? {
        let name = file.file_name().to_string_lossy().to_string();
        if let Some(id) = name
            .strip_suffix(".json")
            .filter(|id| uuid::Uuid::parse_str(id).is_ok())
        {
            let report = read_report(&file.path()).await?;
            if report.id != id {
                return Err(error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Report identity mismatch",
                ));
            }
            reports.push(report);
        }
    }
    reports.sort_by_key(|r| std::cmp::Reverse(r.created_at));
    Ok((private_headers(), Json(reports)).into_response())
}
pub async fn set_status(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(status): Json<ReportStatus>,
) -> ApiResult<Response> {
    administrator(&state, &headers).await?;
    // Serialize with submissions and deletion: a concurrent reopen must not
    // pass a stale closed-state check and delete the reopened report.
    let _guard = state.report_requests.lock().await;
    let path = report_path(&state.security_reports, &id)?;
    let mut report = read_report(&path).await?;
    report.closed = status.closed;
    write_report(&state.security_reports, &path, &report).await?;
    Ok((private_headers(), Json(report)).into_response())
}
pub async fn remove(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    administrator(&state, &headers).await?;
    let _guard = state.report_requests.lock().await;
    let path = report_path(&state.security_reports, &id)?;
    let report = read_report(&path).await?;
    if !report.closed {
        return Err(error(
            StatusCode::CONFLICT,
            "Close the report before deleting it",
        ));
    }
    fs::remove_file(&path).await.map_err(storage_error)?;
    #[cfg(unix)]
    fs::File::open(&state.security_reports)
        .await
        .map_err(storage_error)?
        .sync_all()
        .await
        .map_err(storage_error)?;
    Ok((private_headers(), Json(json!({"deleted":true}))).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{to_bytes, Body},
        http::Request,
    };
    use tower::ServiceExt;
    async fn fixture() -> (Router, tempfile::TempDir, tokio::task::JoinHandle<()>) {
        let mock = Router::new().route("/v1/database/canvas/sql", post(|headers: HeaderMap, body: String| async move {
            assert_eq!(body, "SELECT admin FROM my_admission");
            Json(json!([{"rows":[[headers.get(header::AUTHORIZATION).and_then(|v|v.to_str().ok()) == Some("Bearer administrator")]]}]))
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, mock).await.unwrap();
        });
        let directory = tempfile::tempdir().unwrap();
        let state = Arc::new(AppState {
            client: reqwest::Client::new(),
            internal_uri: format!("http://{address}"),
            database: "canvas".into(),
            assets: directory.path().join("assets"),
            archives: directory.path().join("archives"),
            security_reports: directory.path().join("reports"),
            report_requests: requests(),
            config: json!({}),
            max_bytes: 1024 * 1024,
        });
        (
            router(state, directory.path().join("static")),
            directory,
            server,
        )
    }
    fn submission(id: &str, details: &str) -> Request<Body> {
        Request::builder()
            .method("POST")
            .uri("/security/report")
            .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(Body::from(format!(
                "submission_id={id}&title=Synthetic+test&details={details}&contact="
            )))
            .unwrap()
    }
    fn admin(method: &str, path: &str, body: &str) -> Request<Body> {
        Request::builder()
            .method(method)
            .uri(path)
            .header(header::AUTHORIZATION, "Bearer administrator")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_owned()))
            .unwrap()
    }
    #[tokio::test]
    async fn reports_are_private_retry_safe_and_manageable() {
        let (app, _directory, server) = fixture().await;
        let id = uuid::Uuid::new_v4().to_string();
        assert_eq!(
            app.clone()
                .oneshot(submission(&id, "Private+details"))
                .await
                .unwrap()
                .status(),
            StatusCode::CREATED
        );
        assert_eq!(
            app.clone()
                .oneshot(submission(&id, "Private+details"))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            app.clone()
                .oneshot(submission(&id, "Different+payload"))
                .await
                .unwrap()
                .status(),
            StatusCode::CONFLICT
        );
        let anonymous = Request::builder()
            .uri("/api/operator/security-reports")
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(anonymous).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        let viewer = Request::builder()
            .uri("/api/operator/security-reports")
            .header(header::AUTHORIZATION, "Bearer viewer")
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(viewer).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        let response = app
            .clone()
            .oneshot(admin("GET", "/api/operator/security-reports", ""))
            .await
            .unwrap();
        let reports: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 64 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(reports.as_array().unwrap().len(), 1);
        assert_eq!(reports[0]["details"], "Private details");
        let path = format!("/api/operator/security-reports/{id}");
        assert_eq!(
            app.clone()
                .oneshot(admin("DELETE", &path, ""))
                .await
                .unwrap()
                .status(),
            StatusCode::CONFLICT
        );
        assert_eq!(
            app.clone()
                .oneshot(admin("POST", &path, r#"{"closed":true}"#))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            app.clone()
                .oneshot(admin("DELETE", &path, ""))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        server.abort();
    }
    #[tokio::test]
    async fn cross_origin_oversized_and_escaped_payloads_fail_without_storage() {
        let (app, directory, server) = fixture().await;
        let mut cross = submission(&uuid::Uuid::new_v4().to_string(), "Not+accepted");
        cross
            .headers_mut()
            .insert(header::ORIGIN, "https://other.invalid".parse().unwrap());
        cross
            .headers_mut()
            .insert(header::HOST, "canvas.local".parse().unwrap());
        assert_eq!(
            app.clone().oneshot(cross).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            app.clone()
                .oneshot(submission(
                    &uuid::Uuid::new_v4().to_string(),
                    &"a".repeat(20000)
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );
        assert_eq!(
            app.clone()
                .oneshot(submission(
                    &uuid::Uuid::new_v4().to_string(),
                    &"\u{1}".repeat(6000)
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::BAD_REQUEST
        );
        let mut files = fs::read_dir(directory.path().join("reports"))
            .await
            .unwrap();
        assert!(files.next_entry().await.unwrap().is_none());
        server.abort();
    }
    #[tokio::test]
    async fn public_rate_budget_is_bounded() {
        let (app, _directory, server) = fixture().await;
        for _ in 0..10 {
            assert_eq!(
                app.clone()
                    .oneshot(submission(
                        &uuid::Uuid::new_v4().to_string(),
                        "Synthetic+details"
                    ))
                    .await
                    .unwrap()
                    .status(),
                StatusCode::CREATED
            );
        }
        assert_eq!(
            app.clone()
                .oneshot(submission(
                    &uuid::Uuid::new_v4().to_string(),
                    "Above+rate+budget"
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::TOO_MANY_REQUESTS
        );
        server.abort();
    }
    #[tokio::test]
    async fn concurrent_posts_cannot_exceed_disk_record_capacity() {
        let (app, directory, server) = fixture().await;
        let reports = directory.path().join("reports");
        fs::create_dir(&reports).await.unwrap();
        for _ in 0..MAX_REPORT_FILES - 1 {
            fs::write(
                reports.join(format!("{}.json", uuid::Uuid::new_v4())),
                b"{}",
            )
            .await
            .unwrap();
        }
        let first = app
            .clone()
            .oneshot(submission(&uuid::Uuid::new_v4().to_string(), "First+race"));
        let second = app
            .clone()
            .oneshot(submission(&uuid::Uuid::new_v4().to_string(), "Second+race"));
        let (a, b) = tokio::join!(first, second);
        let statuses = [a.unwrap().status(), b.unwrap().status()];
        assert_eq!(
            statuses
                .iter()
                .filter(|s| **s == StatusCode::CREATED)
                .count(),
            1
        );
        assert_eq!(
            statuses
                .iter()
                .filter(|s| **s == StatusCode::INSUFFICIENT_STORAGE)
                .count(),
            1
        );
        server.abort();
    }
}
