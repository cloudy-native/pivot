//! Jira import routes. Stephen only ever reads from Jira (see the `jira` crate);
//! these routes store a sealed connection, list projects, and start, show and
//! resume import jobs that the importer Lambda runs.
use super::{ApiError, ApiResult, App, Caller};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post, put},
};
use db::Error;
use importer::{JobMsg, Services, rekey, store};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/import/jira", get(status))
        .route(
            "/api/import/jira/connection",
            put(connect).delete(disconnect),
        )
        .route("/api/import/jira/projects", get(projects))
        .route("/api/import/jira/jobs", post(start))
        .route("/api/import/jira/jobs/{id}", get(job))
        .route("/api/import/jira/jobs/{id}/resume", post(resume))
}

impl From<importer::Error> for ApiError {
    fn from(e: importer::Error) -> Self {
        use jira::Error as J;
        ApiError(match e {
            importer::Error::Db(e) => e,
            importer::Error::Jira(J::Auth(_)) => Error::BadRequest(
                "Jira didn't accept that email and API token (or the account can't browse projects)".into(),
            ),
            importer::Error::Jira(J::Invalid(m)) => Error::BadRequest(m),
            importer::Error::Jira(J::NotFound(_)) => Error::NotFound,
            importer::Error::Jira(J::RateLimited(s)) => {
                Error::Conflict(format!("Jira is rate limiting requests; try again in {s} seconds"))
            }
            importer::Error::Jira(e) => Error::BadRequest(e.to_string()),
            importer::Error::Other(m) => Error::BadRequest(m),
        })
    }
}

/// Free Stephen leaves the import out: the two import slots are shared by every workspace.
fn not_on_free(app: &App) -> ApiResult<()> {
    if app.free {
        return Err(ApiError(Error::Forbidden(
            "Importing from Jira needs your own Stephen stack".into(),
        )));
    }
    Ok(())
}

fn svc(app: &App) -> ApiResult<&Services> {
    app.import
        .as_ref()
        .ok_or_else(|| ApiError(Error::Forbidden("Import isn't set up on this stage".into())))
}

/// Connection (without the token) and recent jobs.
async fn status(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<Json<Value>> {
    Ok(Json(json!({
        "connection": store::connection_public(&app.db, ctx.ws).await?,
        "jobs": store::jobs(&app.db, ctx.ws).await?,
        "readOnly": true,
    })))
}

#[derive(Deserialize)]
struct Connect {
    site: String,
    email: String,
    token: String,
}

/// Check the credentials with a read (GET /myself), then store the token sealed.
async fn connect(
    State(app): State<App>,
    Caller(ctx): Caller,
    Json(c): Json<Connect>,
) -> ApiResult<Json<Value>> {
    not_on_free(&app)?;
    let svc = svc(&app)?;
    let site = jira::site::normalize(&c.site).map_err(importer::Error::from)?;
    let (email, token) = (c.email.trim(), c.token.trim());
    if !email.contains('@') || email.len() > 320 {
        return Err(ApiError(Error::BadRequest(
            "Enter the Atlassian account's email".into(),
        )));
    }
    if token.is_empty() || token.len() > 2000 {
        return Err(ApiError(Error::BadRequest(
            "Paste an Atlassian API token".into(),
        )));
    }
    let jira = (svc.connect)(&site, email, token).map_err(importer::Error::from)?;
    let me = jira.myself().await.map_err(importer::Error::from)?;
    let account = json!({ "accountId": me.account_id, "displayName": me.display_name });
    let sealed = svc
        .keys
        .sealer()
        .await?
        .seal(token, &ctx.ws.to_string())
        .map_err(importer::Error::from)?;
    store::put_connection(&app.db, ctx.ws, ctx.me, &site, email, &sealed, &account).await?;
    Ok(Json(store::connection_public(&app.db, ctx.ws).await?))
}

/// Forget the token. Stephen side only: nothing is sent to Jira.
async fn disconnect(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<StatusCode> {
    store::delete_connection(&app.db, ctx.ws).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn projects(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<Json<Value>> {
    let svc = svc(&app)?;
    let (_, jira) = importer::open_jira(&app.db, svc, ctx.ws).await?;
    let ps = jira.projects().await.map_err(importer::Error::from)?;
    Ok(Json(json!(
        ps.iter()
            .map(|p| json!({
                "id": p.id, "key": p.key, "name": p.name, "type": p.project_type_key,
            }))
            .collect::<Vec<_>>()
    )))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Start {
    projects: Vec<String>,
    /// Defaults to a dry run: preview first.
    #[serde(default = "yes")]
    dry_run: bool,
    /// update (default) or fresh.
    #[serde(default)]
    mode: store::Mode,
    /// Start fresh deletes data, so a real fresh run must repeat the project
    /// keys, as typed in the confirm dialog ("DIN", or "DIN, OPS").
    #[serde(default)]
    confirm: String,
    /// Give imported tasks their project's key; old keys become aliases.
    #[serde(default)]
    rekey: bool,
    /// With rekey: project id -> key to rename that project to first.
    #[serde(default)]
    keys: HashMap<Uuid, String>,
}

fn yes() -> bool {
    true
}

async fn start(
    State(app): State<App>,
    Caller(ctx): Caller,
    Json(s): Json<Start>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    not_on_free(&app)?;
    let svc = svc(&app)?;
    let mut keys: Vec<String> = s
        .projects
        .iter()
        .map(|k| k.trim().to_ascii_uppercase())
        .collect();
    keys.dedup();
    let valid = |k: &String| {
        (1..=20).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    };
    if keys.is_empty() || keys.len() > 20 || !keys.iter().all(valid) {
        return Err(ApiError(Error::BadRequest(
            "Pick 1 to 20 Jira projects".into(),
        )));
    }
    if s.mode == store::Mode::Fresh && !s.dry_run {
        let typed: Vec<String> = s
            .confirm
            .split(',')
            .map(|k| k.trim().to_ascii_uppercase())
            .filter(|k| !k.is_empty())
            .collect();
        if typed != keys {
            return Err(ApiError(Error::BadRequest(format!(
                "Type {} to confirm starting fresh",
                keys.join(", ")
            ))));
        }
    }
    let renames: HashMap<Uuid, String> = s
        .keys
        .iter()
        .map(|(id, k)| (*id, k.trim().to_ascii_uppercase()))
        .collect();
    if let Some(bad) = renames.values().find(|k| !rekey::valid_key(k)) {
        return Err(ApiError(Error::BadRequest(format!(
            "{bad} isn't a valid project key: 2 to 10 capital letters and digits, starting with a letter"
        ))));
    }
    let mut seen = std::collections::HashSet::new();
    if let Some(dup) = renames.values().find(|k| !seen.insert(*k)) {
        return Err(ApiError(Error::BadRequest(format!(
            "Two projects can't both be {dup}"
        ))));
    }
    let options = rekey::Options {
        rekey: s.rekey,
        keys: if s.rekey { renames } else { HashMap::new() },
    };
    let conn = store::connection(&app.db, ctx.ws)
        .await?
        .ok_or_else(|| ApiError(Error::BadRequest("Connect Jira first".into())))?;
    let job = store::create_job(
        &app.db, ctx.ws, ctx.me, &conn.site, &keys, s.dry_run, s.mode, &options,
    )
    .await?;
    let id: Uuid = job["id"]
        .as_str()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| ApiError(Error::Other("job id".into())))?;
    enqueue(&app, svc, ctx.ws, id).await?;
    Ok((StatusCode::CREATED, Json(job)))
}

async fn enqueue(app: &App, svc: &Services, ws: Uuid, job: Uuid) -> ApiResult<()> {
    if let Err(e) = svc.queue.send(JobMsg { ws, job }, 0).await {
        let _ = store::release(
            &app.db,
            ws,
            job,
            Some("failed"),
            Some("Couldn't queue the import; resume it"),
        )
        .await;
        return Err(e.into());
    }
    Ok(())
}

async fn job(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    Ok(Json(store::job(&app.db, ctx.ws, id).await?))
}

async fn resume(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let svc = svc(&app)?;
    let job = store::reopen(&app.db, ctx.ws, id).await?;
    enqueue(&app, svc, ctx.ws, id).await?;
    Ok(Json(job))
}
