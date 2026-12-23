//! Live updates for the web app (see the `live` crate): the ticket and version
//! a tab needs, and the announcement after each write.
use super::*;
use axum::{
    extract::Request,
    http::{Extensions, Method},
    middleware::Next,
};

pub fn routes() -> Router<App> {
    Router::new().route("/api/live", get(version).post(ticket))
}

/// The caller's workspace, without waking a sleeping database for an account seen lately.
pub(crate) struct Workspace(pub Uuid);

impl FromRequestParts<App> for Workspace {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, Self::Rejection> {
        let who = identity(&parts.extensions);
        if let (Some(who), Some(live)) = (&who, &app.live) {
            if let Some(ctx) = cached(app, &who.sub) {
                return Ok(Workspace(ctx.ws));
            }
            if let Ok(Some(ws)) = live.workspace(&who.sub).await {
                return Ok(Workspace(ws));
            }
        }
        let Caller(ctx) = Caller::from_request_parts(parts, app).await?;
        Ok(Workspace(ctx.ws))
    }
}

/// Where to connect, a one-time ticket, and the version. No `url` where live updates aren't set up.
async fn ticket(State(app): State<App>, ws: Workspace, ext: Extensions) -> ApiResult<Json<Value>> {
    let Some(live) = &app.live else {
        return Ok(Json(json!({})));
    };
    if let Some(who) = identity(&ext) {
        live.remember(&who.sub, ws.0).await.map_err(failed)?;
    }
    Ok(Json(json!({
        "url": &*live.url,
        "ticket": live.ticket(ws.0).await.map_err(failed)?,
        "version": live.version(ws.0).await.map_err(failed)?,
    })))
}

async fn version(State(app): State<App>, ws: Workspace) -> ApiResult<Json<Value>> {
    let v = match &app.live {
        Some(live) => Some(live.version(ws.0).await.map_err(failed)?),
        None => None,
    };
    Ok(Json(json!({ "version": v })))
}

fn failed(e: ::live::Error) -> ApiError {
    ApiError(Error::Other(format!("live updates: {e}")))
}

/// After a successful write over REST, tell the workspace's other tabs. MCP does its own (mcp.rs).
pub async fn announce(State(app): State<App>, req: Request, next: Next) -> Response {
    let path = req.uri().path();
    // None of these is a change anyone else would see.
    let quiet = [
        "/api/live",
        // Says so itself, if GitHub had anything new.
        "/api/github/refresh",
        "/api/history/seen",
        "/api/push",
        "/api/push/test",
    ]
    .contains(&path);
    let write = req.method() != Method::GET && path.starts_with("/api/") && !quiet;
    let who = identity(req.extensions()).filter(|_| write);
    let tab = req
        .headers()
        .get("x-pivot-tab")
        .and_then(|v| v.to_str().ok())
        .filter(|v| v.len() <= 64)
        .map(str::to_owned);
    let res = next.run(req).await;
    if res.status().is_success()
        && let (Some(live), Some(who)) = (&app.live, who)
        && let Some(ctx) = cached(&app, &who.sub)
    {
        live.changed(ctx.ws, tab.as_deref()).await;
    }
    res
}
