//! REST routes for Stephen's model (projects' lifecycle, tracks, milestones,
//! places, artifacts, Today, tokens). Thin: the work is in `db::pivot`.
use crate::{ApiResult, App, Caller};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, patch, post, put},
};
use db::{changes, pivot, sessions};
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/home", get(home))
        .route("/api/standup", get(standup))
        .route("/api/today", get(today).put(set_today))
        .route("/api/projects", post(create_project))
        .route(
            "/api/projects/{id}",
            patch(update_project).delete(delete_project),
        )
        .route("/api/projects/{id}/merge", post(merge_project))
        .route("/api/projects/{id}/brief", get(brief))
        .route("/api/projects/{id}/sessions", get(project_sessions))
        .route("/api/tracks", post(create_track))
        .route("/api/tracks/{id}", patch(update_track))
        .route("/api/milestones", post(create_milestone))
        .route("/api/milestones/{id}", patch(update_milestone))
        .route("/api/places", post(create_place))
        .route("/api/places/{id}", patch(update_place).delete(delete_place))
        .route("/api/artifacts", post(create_artifact))
        .route(
            "/api/artifacts/{id}",
            patch(update_artifact).delete(delete_artifact),
        )
        .route("/api/issues/{id}/detail", get(issue_detail))
        .route("/api/issues/{id}/refs", post(add_ref))
        .route(
            "/api/issues/{id}/refs/{ref}",
            axum::routing::delete(remove_ref),
        )
        .route(
            "/api/issues/{id}/blocks/{to}",
            put(add_block).delete(remove_block),
        )
        .route("/api/changes", get(list_changes))
        .route("/api/history", get(history))
        .route("/api/history/seen", post(history_seen))
        .route("/api/costs", get(costs))
        .route("/api/export", get(export))
        .route("/api/tokens", get(list_tokens).post(create_token))
        .route("/api/tokens/{id}", axum::routing::delete(revoke_token))
}

#[derive(Deserialize)]
struct DayQ {
    day: Option<String>,
}

async fn home(
    State(app): State<App>,
    Caller(ctx): Caller,
    Query(q): Query<DayQ>,
) -> ApiResult<Json<Value>> {
    Ok(Json(pivot::home(&app.db, ctx, q.day.as_deref()).await?))
}

async fn standup(
    State(app): State<App>,
    Caller(ctx): Caller,
    Query(q): Query<DayQ>,
) -> ApiResult<Json<Value>> {
    Ok(Json(pivot::standup(&app.db, ctx, q.day.as_deref()).await?))
}

async fn today(
    State(app): State<App>,
    Caller(ctx): Caller,
    Query(q): Query<DayQ>,
) -> ApiResult<Json<Value>> {
    Ok(Json(pivot::day_plan(&app.db, ctx, q.day.as_deref()).await?))
}

async fn set_today(
    State(app): State<App>,
    Caller(ctx): Caller,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    let day = body["day"].as_str();
    Ok(Json(
        pivot::set_day_plan(&app.db, ctx, day, &body["items"]).await?,
    ))
}

async fn create_project(
    State(app): State<App>,
    Caller(ctx): Caller,
    Json(body): Json<Value>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    Ok((
        StatusCode::CREATED,
        Json(pivot::create_project(&app.db, ctx, &body).await?),
    ))
}

async fn update_project(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    Ok(Json(pivot::update_project(&app.db, ctx, id, &body).await?))
}

async fn delete_project(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    pivot::delete_project(&app.db, ctx, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Merge {
    into: Uuid,
}

async fn merge_project(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
    Json(m): Json<Merge>,
) -> ApiResult<Json<Value>> {
    Ok(Json(pivot::merge_projects(&app.db, ctx, id, m.into).await?))
}

async fn brief(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    Ok(Json(pivot::brief(&app.db, ctx, id).await?))
}

async fn project_sessions(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    Ok(Json(pivot::sessions(&app.db, ctx, Some(id)).await?))
}

macro_rules! create_update {
    ($create:ident, $update:ident, $pc:path, $pu:path) => {
        async fn $create(
            State(app): State<App>,
            Caller(ctx): Caller,
            Json(body): Json<Value>,
        ) -> ApiResult<(StatusCode, Json<Value>)> {
            Ok((StatusCode::CREATED, Json($pc(&app.db, ctx, &body).await?)))
        }

        async fn $update(
            State(app): State<App>,
            Caller(ctx): Caller,
            Path(id): Path<Uuid>,
            Json(body): Json<Value>,
        ) -> ApiResult<Json<Value>> {
            Ok(Json($pu(&app.db, ctx, id, &body).await?))
        }
    };
}

create_update!(
    create_track,
    update_track,
    pivot::create_track,
    pivot::update_track
);
create_update!(
    create_milestone,
    update_milestone,
    pivot::create_milestone,
    pivot::update_milestone
);
create_update!(
    create_place,
    update_place,
    pivot::create_place,
    pivot::update_place
);
create_update!(
    create_artifact,
    update_artifact,
    pivot::create_artifact,
    pivot::update_artifact
);

async fn delete_place(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    pivot::delete_place(&app.db, ctx, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_artifact(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    pivot::delete_artifact(&app.db, ctx, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn issue_detail(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    Ok(Json(pivot::issue_detail(&app.db, ctx, id).await?))
}

async fn add_ref(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    Ok((
        StatusCode::CREATED,
        Json(pivot::add_ref(&app.db, ctx, id, &body).await?),
    ))
}

async fn remove_ref(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path((id, r)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    pivot::remove_ref(&app.db, ctx, id, r).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn add_block(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path((id, to)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    pivot::set_block(&app.db, ctx, id, to, true).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_block(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path((id, to)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    pivot::set_block(&app.db, ctx, id, to, false).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct ChangesQ {
    project: Option<Uuid>,
    issue: Option<Uuid>,
    since: Option<String>,
    until: Option<String>,
    before: Option<Uuid>,
    by: Option<String>,
    kind: Option<String>,
    looked: Option<String>,
    /// Only sessions, not what was done outside one, and no counts.
    #[serde(default)]
    agents: bool,
    limit: Option<i64>,
}

impl ChangesQ {
    fn filter(&self) -> changes::Filter<'_> {
        changes::Filter {
            project: self.project,
            issue: self.issue,
            since: self.since.as_deref(),
            until: self.until.as_deref(),
            before: self.before,
            by: self.by.as_deref(),
            kind: self.kind.as_deref(),
        }
    }
}

/// The history, newest first, a page at a time.
async fn list_changes(
    State(app): State<App>,
    Caller(ctx): Caller,
    Query(q): Query<ChangesQ>,
) -> ApiResult<Json<Value>> {
    Ok(Json(
        changes::list(&app.db, ctx, &q.filter(), q.limit.unwrap_or(50), 2000).await?,
    ))
}

/// The history by session, newest first, with what the person did between them.
async fn history(
    State(app): State<App>,
    Caller(ctx): Caller,
    Query(q): Query<ChangesQ>,
) -> ApiResult<Json<Value>> {
    let page = sessions::Page {
        limit: q.limit.unwrap_or(30),
        changes: 100,
        clip: 400,
        only_sessions: q.agents,
        looked: q.looked.as_deref(),
    };
    Ok(Json(sessions::list(&app.db, ctx, &q.filter(), page).await?))
}

/// What agent sessions cost, by project and week.
async fn costs(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<Json<Value>> {
    Ok(Json(sessions::costs(&app.db, ctx).await?))
}

/// The person has History open, or just left it.
async fn history_seen(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<StatusCode> {
    sessions::seen(&app.db, ctx).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct ExportQ {
    part: String,
    project: Option<Uuid>,
    after: Option<Uuid>,
}

/// A page of one part of an export; the app puts the file together.
async fn export(
    State(app): State<App>,
    Caller(ctx): Caller,
    Query(q): Query<ExportQ>,
) -> ApiResult<Json<Value>> {
    Ok(Json(
        changes::export(&app.db, ctx, &q.part, q.project, q.after).await?,
    ))
}

async fn list_tokens(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<Json<Value>> {
    Ok(Json(pivot::list_tokens(&app.db, ctx).await?))
}

#[derive(Deserialize)]
struct NewToken {
    name: String,
    scope: Option<String>,
}

async fn create_token(
    State(app): State<App>,
    Caller(ctx): Caller,
    Json(t): Json<NewToken>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let scope = t.scope.as_deref().unwrap_or("write");
    Ok((
        StatusCode::CREATED,
        Json(pivot::create_token(&app.db, ctx, t.name.trim(), scope).await?),
    ))
}

async fn revoke_token(
    State(app): State<App>,
    Caller(ctx): Caller,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    pivot::revoke_token(&app.db, ctx, id).await?;
    Ok(StatusCode::NO_CONTENT)
}
