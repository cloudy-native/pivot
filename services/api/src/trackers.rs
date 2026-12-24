//! A one-time import of issues from GitHub and Linear, a page per request:
//! the browser asks for the next page until there is none. The token comes
//! with each request and is never stored. Read-only there (the `trackers`
//! crate), and only additions here (`db::tracked`).
use super::{ApiError, ApiResult, App, Caller};
use ::trackers::{Client, Repo};
use axum::{Json, Router, extract::State, routing::post};
use db::{Error, tracked};
use importer::stable_id;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/import/issues", post(page))
        .route("/api/import/linear/teams", post(teams))
}

impl From<::trackers::Error> for ApiError {
    fn from(e: ::trackers::Error) -> Self {
        ApiError(Error::BadRequest(e.to_string()))
    }
}

fn client(app: &App) -> ApiResult<&Client> {
    app.trackers
        .as_deref()
        .ok_or_else(|| ApiError(Error::Forbidden("Import isn't set up on this stage".into())))
}

fn token(s: &str) -> ApiResult<&str> {
    let s = s.trim();
    if s.len() > 1000 || !s.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(ApiError(Error::BadRequest("That isn't a token".into())));
    }
    Ok(s)
}

#[derive(Deserialize)]
struct Key {
    token: String,
}

/// The Linear teams to choose from.
async fn teams(
    State(app): State<App>,
    Caller(_): Caller,
    Json(k): Json<Key>,
) -> ApiResult<Json<Value>> {
    let teams = client(&app)?.teams(token(&k.token)?).await?;
    Ok(Json(json!(
        teams
            .iter()
            .map(|t| json!({ "id": t.id, "key": t.key, "name": t.name }))
            .collect::<Vec<_>>()
    )))
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Tracker {
    GitHub,
    Linear,
}

#[derive(Deserialize)]
struct Ask {
    tracker: Tracker,
    #[serde(default)]
    token: String,
    /// "owner/name", or a Linear team's id.
    from: String,
    /// Closed issues too.
    #[serde(default)]
    closed: bool,
    /// `next` of the page before.
    after: Option<String>,
}

/// Bring in one page: `{project, found, added, next}`.
async fn page(
    State(app): State<App>,
    Caller(ctx): Caller,
    Json(a): Json<Ask>,
) -> ApiResult<Json<Value>> {
    let (c, t) = (client(&app)?, token(&a.token)?);
    let (site, name, source, page) = match a.tracker {
        Tracker::GitHub => {
            let repo = Repo::parse(&a.from)?;
            let page = c.repo_issues(t, &repo, a.closed, a.after).await?;
            ("https://github.com", "GitHub", "github", page)
        }
        Tracker::Linear => {
            let page = c.team_issues(t, &a.from, a.closed, a.after).await?;
            ("https://linear.app", "Linear", "linear", page)
        }
    };
    let Some(from) = page.source else {
        return Ok(Json(
            json!({ "project": null, "found": 0, "added": 0, "next": page.next }),
        ));
    };
    let id = |kind: &str, id: &str| -> Uuid { stable_id(ctx.ws, site, kind, id) };
    let rows = page
        .issues
        .iter()
        .map(|i| {
            json!({
                "id": id("issue", &i.id), "number": i.number, "type": if i.bug { "bug" } else { "task" },
                "summary": i.title, "description": i.text, "status": i.status, "priority": i.priority,
                "labels": i.labels, "created_at": i.created, "updated_at": i.updated,
                "external": { "source": source, "site": site, "id": i.id, "key": i.key, "url": i.url },
            })
        })
        .collect::<Vec<_>>();
    let found = rows.len();
    let project = tracked::Project {
        id: id("project", &from.id),
        name: &from.name,
        key: (source == "linear").then_some(from.key.as_str()),
        external: json!({ "source": source, "kind": "project", "site": site, "id": from.id, "key": from.key }),
    };
    let label = format!("{name} ({})", from.key);
    let mut out = tracked::add(&app.db, ctx, &project, rows, &label).await?;
    out["found"] = json!(found);
    out["next"] = json!(page.next);
    Ok(Json(out))
}
