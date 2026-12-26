//! Stephen API: one Lambda, modular monolith. Routes mirror the SPA's
//! `Repository` interface (web/src/data/repo.ts). API Gateway validates the
//! Cognito ID token; the handler reads its claims from the request context.
use axum::{
    Json, Router,
    extract::{FromRequestParts, Path, State},
    http::{Extensions, HeaderValue, StatusCode, header, request::Parts},
    middleware,
    response::{IntoResponse, Response},
    routing::{get, patch, post, put},
};
use db::{Db, Error, repo};
use lambda_http::request::RequestContext;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use uuid::Uuid;

mod alerts;
mod builds;
mod edge;
mod github;
mod import;
mod live;
mod mcp;
mod oauth;
mod push;
mod routes;
mod trackers;

#[derive(Clone)]
struct App {
    db: Db,
    /// The address people and agents use, no trailing slash (PIVOT_URL).
    url: Arc<str>,
    /// Jira import (queue, sealing key, Jira client); None where not configured.
    import: Option<importer::Services>,
    /// Live updates for open tabs; None where not configured.
    live: Option<::live::Live>,
    /// Notifications on the human's devices; None where not configured.
    push: Option<push::Push>,
    /// Pull request status; None where not configured.
    github: Option<github::GitHub>,
    /// Reads issues to import; None where not configured.
    trackers: Option<Arc<::trackers::Client>>,
    /// Cognito sub -> workspace context, so warm requests skip the lookup.
    ctx_cache: Arc<Mutex<HashMap<String, repo::Ctx>>>,
    /// A hosted Free stack (PIVOT_PLAN=free): agent calls are counted, and the Jira import and GitHub are off.
    free: bool,
    /// What CloudFront sends to prove a call came through it (PIVOT_EDGE_SECRET); None: any call will do.
    edge: Option<Arc<str>>,
}

/// The largest request body: a 100,000-character description, all of it in 4-byte characters, and then some.
const MAX_BODY: usize = 512 * 1024;

fn router(app: App) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/snapshot", get(snapshot))
        .route("/api/issues", post(create_issue))
        .route(
            "/api/issues/{id}",
            put(restore_issue).patch(update_issue).delete(delete_issue),
        )
        .route(
            "/api/issues/{id}/comments",
            get(list_comments).post(add_comment),
        )
        .route("/api/me", patch(update_me))
        .route("/api/demo", post(add_demo).delete(remove_demo))
        .route("/api/admin/reset", post(reset))
        .merge(builds::routes())
        .merge(github::routes())
        .merge(import::routes())
        .merge(live::routes())
        .merge(push::routes())
        .merge(routes::routes())
        .merge(trackers::routes())
        .merge(mcp::routes())
        .merge(oauth::routes())
        .fallback(not_found)
        .layer(middleware::from_fn_with_state(app.clone(), live::announce))
        .layer(axum::extract::DefaultBodyLimit::max(MAX_BODY))
        .layer(middleware::from_fn_with_state(app.clone(), edge::only))
        .with_state(app)
}

// ---------- Errors ----------

struct ApiError(Error);

impl From<Error> for ApiError {
    fn from(e: Error) -> Self {
        ApiError(e)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, code) = match &self.0 {
            Error::Resuming => (StatusCode::SERVICE_UNAVAILABLE, "db_resuming"),
            Error::NotFound => (StatusCode::NOT_FOUND, "not_found"),
            Error::BadRequest(_) => (StatusCode::BAD_REQUEST, "bad_request"),
            Error::Conflict(_) => (StatusCode::CONFLICT, "conflict"),
            Error::Forbidden(_) => (StatusCode::FORBIDDEN, "forbidden"),
            Error::Other(m) => {
                tracing::error!(error = %m, "internal error");
                (StatusCode::INTERNAL_SERVER_ERROR, "internal")
            }
        };
        let message = match &self.0 {
            Error::Other(_) => "internal error".to_owned(),
            e => e.to_string(),
        };
        let mut res = (status, Json(json!({ "error": code, "message": message }))).into_response();
        if status == StatusCode::SERVICE_UNAVAILABLE {
            res.headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("3"));
        }
        res
    }
}

type ApiResult<T> = Result<T, ApiError>;

// ---------- Caller ----------

/// The signed-in caller, resolved to their workspace (created on first call).
struct Caller(repo::Ctx);

fn identity(ext: &Extensions) -> Option<repo::Identity> {
    let RequestContext::ApiGatewayV2(rc) = ext.get::<RequestContext>()? else {
        return None;
    };
    let claims = &rc.authorizer.as_ref()?.jwt.as_ref()?.claims;
    Some(repo::Identity {
        sub: claims.get("sub")?.clone(),
        email: claims.get("email").cloned().unwrap_or_default(),
        email_verified: claims.get("email_verified").is_some_and(|v| v == "true"),
    })
}

fn cached(app: &App, sub: &str) -> Option<repo::Ctx> {
    app.ctx_cache.lock().unwrap().get(sub).copied()
}

impl FromRequestParts<App> for Caller {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, Self::Rejection> {
        let who = identity(&parts.extensions).ok_or_else(|| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "unauthorized" })),
            )
                .into_response()
        })?;
        if let Some(ctx) = cached(app, &who.sub) {
            return Ok(Caller(ctx));
        }
        let ctx = repo::ensure_workspace(&app.db, &who)
            .await
            .map_err(|e| ApiError(e).into_response())?;
        app.ctx_cache.lock().unwrap().insert(who.sub, ctx);
        Ok(Caller(ctx))
    }
}

// ---------- Handlers ----------

/// The release this was built from. The release workflow keeps it, not Cargo.toml.
pub(crate) const VERSION: &str = include_str!("../../../VERSION").trim_ascii();

async fn health() -> Json<Value> {
    Json(json!({
        "status": "ok",
        "version": VERSION,
    }))
}

async fn snapshot(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<Json<Value>> {
    // Read before the data: a change in between makes the tab fetch once more, not miss it.
    let version = match &app.live {
        Some(live) => live.version(ctx.ws).await.ok(),
        None => None,
    };
    let mut snap = repo::snapshot(&app.db, ctx).await?;
    snap["version"] = json!(version);
    Ok(Json(snap))
}

async fn create_issue(
    State(app): State<App>,
    Caller(ctx): Caller,
    Json(body): Json<Value>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    Ok((
        StatusCode::CREATED,
        Json(repo::create_issue(&app.db, ctx, &body).await?),
    ))
}

async fn update_issue(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
    Json(patch): Json<Value>,
) -> ApiResult<Json<Value>> {
    Ok(Json(repo::update_issue(&app.db, ctx, id, &patch).await?))
}

async fn restore_issue(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
    Json(issue): Json<Value>,
) -> ApiResult<Json<Value>> {
    Ok(Json(repo::restore_issue(&app.db, ctx, id, &issue).await?))
}

async fn delete_issue(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    repo::delete_issue(&app.db, ctx, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_comments(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    Ok(Json(repo::list_comments(&app.db, ctx, id).await?))
}

#[derive(Deserialize)]
struct NewComment {
    body: String,
}

async fn add_comment(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
    Json(c): Json<NewComment>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    Ok((
        StatusCode::CREATED,
        Json(repo::add_comment(&app.db, ctx, id, &c.body).await?),
    ))
}

/// The caller's working preferences, read by the AI.
async fn update_me(
    State(app): State<App>,
    Caller(ctx): Caller,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    Ok(Json(repo::update_profile(&app.db, ctx, &body).await?))
}

/// Wipe and reseed the caller's workspace (only with ALLOW_DEMO_RESET=true).
async fn add_demo(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<StatusCode> {
    repo::add_demo(&app.db, ctx).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_demo(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<StatusCode> {
    repo::remove_demo(&app.db, ctx).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn reset(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<StatusCode> {
    repo::reset_workspace(&app.db, ctx).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn not_found() -> (StatusCode, Json<Value>) {
    (StatusCode::NOT_FOUND, Json(json!({ "error": "not_found" })))
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), lambda_http::Error> {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_target(false)
        .without_time()
        .init();
    let db = Db(Arc::new(db::DataApi::from_env(false).await?));
    let import = match std::env::var("IMPORT_QUEUE_URL") {
        Ok(_) => Some(importer::aws::services_from_env().await?),
        Err(_) => None,
    };
    let live = ::live::aws::from_env().await?;
    let push = match (&live, &import) {
        (Some(live), Some(import)) => Some(push::Push::new(
            live.store.clone(),
            import.keys.clone(),
            Arc::new(::push::http::Http::new()?),
        )),
        _ => None,
    };
    let github = match (&live, &import) {
        (Some(live), Some(import)) => Some(github::GitHub {
            client: ::github::Client::new(Arc::new(::github::http::Http::new()?)),
            keys: import.keys.clone(),
            live: live.clone(),
        }),
        _ => None,
    };
    lambda_http::run(router(App {
        db,
        url: std::env::var("PIVOT_URL")?.into(),
        import,
        live,
        push,
        github,
        trackers: Some(Arc::new(::trackers::Client::new(
            ::trackers::http::Http::new()?,
        ))),
        ctx_cache: Default::default(),
        free: std::env::var("PIVOT_PLAN").is_ok_and(|p| p == "free"),
        edge: std::env::var("PIVOT_EDGE_SECRET").ok().map(Into::into),
    }))
    .await
}

#[cfg(test)]
mod tests;
