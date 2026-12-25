//! Stephen's MCP server: Streamable HTTP at `POST /mcp`, JSON responses, no
//! server-held state (each request is authenticated by a personal access
//! token or one from OAuth sign-in, so it fits one Lambda).
//!
//! An agent session maps to a Stephen session: `initialize` opens one and
//! returns its id as `Mcp-Session-Id`; tools attribute work-log entries,
//! references and artifacts to it; `wrap_up` closes it with a summary and
//! cost. Tools are task-shaped verbs (checkin, start, log, needs_you, verify,
//! done...), so an agent never needs field names or status ids.
use crate::App;
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};
use db::{Error, changes, pivot, repo};
use serde_json::{Map, Value, json};
use std::time::Duration;
use uuid::Uuid;

mod artifacts;
mod builds;
mod history;
mod home;
mod milestones;
mod places;
mod projects;
mod prompts;
mod resources;
mod sessions;
mod tasks;

use home::{resolve_plan, tomorrow};
use milestones::{known_milestone, noting_milestone};

/// Protocol revisions this server speaks, newest first.
const VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26"];
const SESSION_HEADER: &str = "mcp-session-id";

pub fn routes() -> Router<App> {
    Router::new().route("/mcp", post(handle).get(no_stream).delete(end_session))
}

/// No server-initiated stream: every reply rides its POST.
async fn no_stream() -> StatusCode {
    StatusCode::METHOD_NOT_ALLOWED
}

struct Call {
    ctx: repo::Ctx,
    write: bool,
    /// The id the client sends as Mcp-Session-Id. It stays the same for the
    /// whole connection.
    connection: Option<Uuid>,
    /// The Stephen session that is live on it: a check-in after a wrap-up opens a new one.
    session: Option<Uuid>,
}

impl Call {
    /// Find the live session. An id that has none is kept, and refused where it is used.
    async fn find_session(&mut self, app: &App) -> db::Result<()> {
        if let Some(c) = self.connection {
            self.session = Some(
                pivot::live_session(&app.db, self.ctx, c)
                    .await?
                    .unwrap_or(c),
            );
            // So the history can say which agent did it.
            if let Some(agent) = &mut self.ctx.agent {
                agent.session = self.session;
            }
        }
        Ok(())
    }
}

/// 401, pointing at the OAuth metadata: this is what makes claude.ai and
/// others start signing in.
fn unauthorized(app: &App, error: Option<&str>, message: &str) -> Response {
    let mut r = (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "error": "unauthorized", "message": message })),
    )
        .into_response();
    let error = error.map_or(String::new(), |e| format!("error=\"{e}\", "));
    let challenge = format!(
        "Bearer {error}resource_metadata=\"{}/.well-known/oauth-protected-resource/mcp\", scope=\"{}\"",
        app.url,
        crate::oauth::SCOPES
    );
    if let Ok(v) = HeaderValue::from_str(&challenge) {
        r.headers_mut().insert(header::WWW_AUTHENTICATE, v);
    }
    r
}

/// Wait out a database resume (~15 s) instead of failing: unlike the web app,
/// a connector takes an error on its first call or token refresh as final.
/// Inside the Lambda's and API Gateway's 30 s.
pub async fn awake<T, F: Future<Output = db::Result<T>>>(f: impl Fn() -> F) -> db::Result<T> {
    for _ in 0..10 {
        match f().await {
            Err(Error::Resuming) => tokio::time::sleep(Duration::from_secs(2)).await,
            r => return r,
        }
    }
    f().await
}

/// `pvt_` (personal) or `pvto_` (OAuth) and 64 hex digits, as `pivot::create_token` and `oauth` make them.
fn token_shaped(token: &str) -> bool {
    let rest = token
        .strip_prefix(db::oauth::ACCESS_PREFIX)
        .or_else(|| token.strip_prefix(pivot::TOKEN_PREFIX));
    rest.is_some_and(|r| r.len() == 64 && r.bytes().all(|b| b.is_ascii_hexdigit()))
}

const PER_MINUTE: u64 = 60;
const PER_DAY: u64 = 2000;

/// On a Free stack, counts each token's calls in DynamoDB, before any query: seconds to wait when over a limit.
/// A count that fails lets the call through.
async fn too_many_calls(app: &App, token: &str) -> Option<u64> {
    use std::hash::{Hash, Hasher};
    let live = app.live.as_ref().filter(|_| app.free)?;
    let mut h = std::hash::DefaultHasher::new();
    token.hash(&mut h);
    let pk = format!("r#{:016x}", h.finish());
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let (minute, day) = (now / 60, now / 86_400);
    let store = &live.store;
    match store
        .tally(&pk, &format!("m#{minute}"), (minute + 2) * 60)
        .await
    {
        Ok(n) if n > PER_MINUTE => return Some(60 - now % 60),
        Err(e) => tracing::warn!(error = %e, "call not counted"),
        _ => {}
    }
    match store
        .tally(&pk, &format!("d#{day}"), (day + 2) * 86_400)
        .await
    {
        Ok(n) if n > PER_DAY => Some(86_400 - now % 86_400),
        _ => None,
    }
}

async fn authenticate(app: &App, headers: &HeaderMap) -> Result<Call, Response> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .ok_or_else(|| {
            unauthorized(
                app,
                None,
                "send a Stephen access token as Authorization: Bearer pvt_...",
            )
        })?;
    // Nothing that can't be a Stephen token reaches the database, so junk can't keep it awake.
    if !token_shaped(token) {
        return Err(unauthorized(
            app,
            Some("invalid_token"),
            "unknown, expired or revoked access token",
        ));
    }
    if let Some(wait) = too_many_calls(app, token).await {
        let mut r = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "rate_limited", "message": format!(
                "Free Stephen allows {PER_MINUTE} agent calls a minute and {PER_DAY} a day. Try again in {wait} s, or move to your own Stephen stack."
            ) })),
        )
            .into_response();
        r.headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from(wait));
        return Err(r);
    }
    let (ctx, write, first) = match awake(|| pivot::token_ctx(&app.db, token)).await {
        Ok(Some(found)) => found,
        Ok(None) => {
            return Err(unauthorized(
                app,
                Some("invalid_token"),
                "unknown, expired or revoked access token",
            ));
        }
        Err(e) => return Err(crate::ApiError(e).into_response()),
    };
    // An agent that connects shows in open tabs, also before it writes anything.
    if first && let Some(live) = &app.live {
        live.changed(ctx.ws, None).await;
    }
    let connection = headers
        .get(SESSION_HEADER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok());
    Ok(Call {
        ctx,
        write,
        connection,
        session: None,
    })
}

async fn end_session(State(app): State<App>, headers: HeaderMap) -> Response {
    let mut call = match authenticate(&app, &headers).await {
        Ok(c) => c,
        Err(r) => return r,
    };
    if call.find_session(&app).await.is_ok()
        && let Some(id) = call.session
    {
        let _ = pivot::end_session(&app.db, call.ctx, id, "", None).await;
    }
    StatusCode::NO_CONTENT.into_response()
}

async fn handle(State(app): State<App>, headers: HeaderMap, body: String) -> Response {
    let mut call = match authenticate(&app, &headers).await {
        Ok(c) => c,
        Err(r) => return r,
    };
    let msg: Value = match serde_json::from_str(&body) {
        Ok(v) => v,
        Err(e) => {
            return Json(rpc_error(Value::Null, -32700, &format!("parse error: {e}")))
                .into_response();
        }
    };
    if msg.is_array() {
        return Json(rpc_error(
            Value::Null,
            -32600,
            "batches are not supported; send one message per request",
        ))
        .into_response();
    }
    let id = msg.get("id").cloned();
    let method = msg["method"].as_str().unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(json!({}));
    // Notifications and responses from the client get 202 and no body.
    let Some(id) = id else {
        return StatusCode::ACCEPTED.into_response();
    };
    if method.is_empty() {
        return StatusCode::ACCEPTED.into_response();
    }

    let mut session_out = None;
    let result = match method {
        "initialize" => {
            let r = initialize(&app, &call, &params).await;
            if let Ok((_, sid)) = &r {
                session_out = *sid;
            }
            r.map(|(v, _)| v)
        }
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools() })),
        "tools/call" => Ok(call_tool(&app, &mut call, &params).await),
        "resources/list" => resources::resources_list(&app, &call).await,
        "resources/templates/list" => Ok(json!({ "resourceTemplates": resources::templates() })),
        "resources/read" => resources::resources_read(&app, &call, &params).await,
        "prompts/list" => Ok(json!({ "prompts": prompts::prompts() })),
        "prompts/get" => prompts::prompt_get(&params),
        _ => {
            return Json(rpc_error(
                id,
                -32601,
                &format!("method not found: {method}"),
            ))
            .into_response();
        }
    };
    let mut res = match result {
        Ok(r) => Json(json!({ "jsonrpc": "2.0", "id": id, "result": r })).into_response(),
        Err(e) => {
            let message = match e {
                Error::Other(m) => {
                    tracing::error!(error = %m, method, "request failed");
                    "internal error".to_owned()
                }
                e => e.to_string(),
            };
            Json(rpc_error(id, -32603, &message)).into_response()
        }
    };
    if let Some(sid) = session_out
        && let Ok(v) = HeaderValue::from_str(&sid.to_string())
    {
        res.headers_mut().insert(SESSION_HEADER, v);
    }
    res
}

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

const INSTRUCTIONS: &str = "Stephen tracks your human's AI-agent projects. Start every session with \
`checkin` (pass the git remote and path of the repo you are in, and ephemeral true in a throwaway \
container or CI): it returns the project's brief, its \
rules (follow them), how the human likes to work (`human`: fit your pace, updates and suggestions to \
it), where the last session stopped (tell the human first), what needs the human, what they answered, \
and the next ready tasks. Then: `start` a task before \
working on it (if it warns that another session has it, ask first), `log` what you did and found, `link` PRs and commits, `artifact` for outputs worth \
finding again. When a step needs the human (a device, an account, a decision), call `needs_you` with \
the step, where it happens, and choices for a decision; record a reply given to you with `answer`. Finish with `verify` (evidence for each Done-when check) or `done`. Capture stray \
ideas with `capture` (kind spark). Tasks and projects come with a `url` that opens them in Stephen: \
give it when you mention one to the human or in a pull request. End with `wrap_up`. When the human asks what changed or who changed \
something, call `changes` with since (\"monday\", \"3d\", \"last looked\", a date).";

async fn initialize(app: &App, call: &Call, params: &Value) -> db::Result<(Value, Option<Uuid>)> {
    let asked = params["protocolVersion"].as_str().unwrap_or(VERSIONS[0]);
    let version = VERSIONS
        .iter()
        .find(|v| **v == asked)
        .copied()
        .unwrap_or(VERSIONS[0]);
    let client = &params["clientInfo"];
    let agent = match (client["name"].as_str(), client["version"].as_str()) {
        (Some(n), Some(v)) => format!("{n} {v}"),
        (Some(n), None) => n.to_owned(),
        _ => String::new(),
    };
    let session = if call.write {
        let s = pivot::start_session(&app.db, call.ctx, &json!({ "agent": agent })).await?;
        s["id"].as_str().and_then(|s| s.parse().ok())
    } else {
        None
    };
    Ok((
        json!({
            "protocolVersion": version,
            "capabilities": {
                "tools": { "listChanged": false },
                "resources": { "listChanged": false, "subscribe": false },
                "prompts": { "listChanged": false },
            },
            "serverInfo": { "name": "stephen", "title": "Stephen", "version": crate::VERSION },
            "instructions": INSTRUCTIONS,
        }),
        session,
    ))
}

// ---------- Tools ----------

fn s(desc: &str) -> Value {
    json!({ "type": "string", "description": desc })
}

fn tool(
    name: &str,
    title: &str,
    description: &str,
    props: Value,
    required: &[&str],
    read_only: bool,
) -> Value {
    json!({
        "name": name,
        "title": title,
        "description": description,
        "inputSchema": { "type": "object", "properties": props, "required": required },
        "annotations": { "readOnlyHint": read_only, "destructiveHint": false, "idempotentHint": read_only },
    })
}

/// A tool that deletes: clients that honour the hint ask the human first.
fn destructive(
    name: &str,
    title: &str,
    description: &str,
    props: Value,
    required: &[&str],
) -> Value {
    let mut t = tool(name, title, description, props, required, false);
    t["annotations"]["destructiveHint"] = json!(true);
    t["annotations"]["idempotentHint"] = json!(true);
    t
}

fn task_arg() -> Value {
    s("Task key (e.g. TIDE-12) or id")
}

fn project_arg() -> Value {
    s("Project key, name or id")
}

/// Every tool, in the order agents see them: its name, then its description and what it does, both in the file of its
/// feature. A new tool is a line here, and one in `READ_ONLY` if it writes nothing.
macro_rules! tools {
    ($($name:literal => $file:ident::{$spec:ident, $run:ident},)*) => {
        fn tools() -> Vec<Value> {
            vec![$($file::$spec()),*]
        }

        async fn run_tool(app: &App, call: &Call, name: &str, a: &Value) -> db::Result<Value> {
            match name {
                $($name => $file::$run(app, call, a).await,)*
                _ => Err(Error::BadRequest(format!("unknown tool {name}"))),
            }
        }
    };
}

tools! {
    "checkin" => sessions::{checkin_tool, checkin},
    "whats_next" => home::{whats_next_tool, whats_next},
    "capture" => tasks::{capture_tool, capture},
    "get" => tasks::{get_tool, get},
    "start" => tasks::{start_tool, start},
    "log" => tasks::{log_tool, log},
    "link" => tasks::{link_tool, link},
    "needs_you" => tasks::{needs_you_tool, needs_you},
    "answer" => tasks::{answer_tool, answer},
    "verify" => tasks::{verify_tool, verify},
    "done" => tasks::{done_tool, done},
    "drop" => tasks::{drop_task_tool, drop_task},
    "update" => tasks::{update_tool, update},
    "block" => tasks::{block_tool, block},
    "wait_for_build" => builds::{wait_for_build_tool, wait_for_build},
    "plan_day" => home::{plan_day_tool, plan_day},
    "project_stage" => projects::{project_stage_tool, project_stage},
    "project_update" => projects::{project_update_tool, project_update},
    "track_add" => projects::{track_add_tool, track_add},
    "milestone_add" => milestones::{milestone_add_tool, milestone_add},
    "milestone_update" => milestones::{milestone_update_tool, milestone_update},
    "search" => tasks::{search_tool, search},
    "place_add" => places::{place_add_tool, place_add},
    "where" => places::{where_is_tool, where_is},
    "artifact" => artifacts::{artifact_tool, artifact},
    "projects" => projects::{projects_tool, projects},
    "standup" => home::{standup_tool, standup},
    "changes" => history::{changes_tool, changes},
    "merge_projects" => projects::{merge_projects_tool, merge_projects},
    "delete_task" => tasks::{delete_task_tool, delete_task},
    "delete_project" => projects::{delete_project_tool, delete_project},
    "unlink" => tasks::{unlink_tool, unlink},
    "place_remove" => places::{place_remove_tool, place_remove},
    "artifact_remove" => artifacts::{artifact_remove_tool, artifact_remove},
    "wrap_up" => sessions::{wrap_up_tool, wrap_up},
}

const READ_ONLY: &[&str] = &[
    "whats_next",
    "get",
    "search",
    "where",
    "standup",
    "projects",
    "changes",
];

fn text_result(v: &Value) -> Value {
    json!({
        "content": [{ "type": "text", "text": v.to_string() }],
        "structuredContent": if v.is_object() { v.clone() } else { json!({ "items": v }) },
    })
}

fn tool_error(message: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": message }], "isError": true })
}

/// Give every task and project in a result the address that opens it in the
/// app, so an agent can hand it to the human.
fn add_urls(app_url: &str, v: &mut Value) {
    match v {
        Value::Array(xs) => xs.iter_mut().for_each(|x| add_urls(app_url, x)),
        Value::Object(m) => {
            m.values_mut().for_each(|x| add_urls(app_url, x));
            let screen = match (m.contains_key("summary"), m.contains_key("name")) {
                (true, _) => "t",
                (false, true) => "p",
                _ => return,
            };
            if let Some(key) = m.get("key").and_then(Value::as_str) {
                let url = format!("{app_url}/{screen}/{key}");
                m.entry("url").or_insert(json!(url));
            }
        }
        _ => {}
    }
}

async fn call_tool(app: &App, call: &mut Call, params: &Value) -> Value {
    let name = params["name"].as_str().unwrap_or("");
    let args = params.get("arguments").cloned().unwrap_or(json!({}));
    if !call.write && !READ_ONLY.contains(&name) {
        return tool_error("this access token is read-only");
    }
    let ran = async {
        if !READ_ONLY.contains(&name) {
            call.find_session(app).await?;
        }
        run_tool(app, call, name, &args).await
    };
    match ran.await {
        Ok(mut v) => {
            add_urls(&app.url, &mut v);
            if let Some(live) = &app.live
                && !READ_ONLY.contains(&name)
            {
                live.changed(call.ctx.ws, None).await;
            }
            text_result(&v)
        }
        Err(Error::BadRequest(m) | Error::Conflict(m) | Error::Forbidden(m)) => tool_error(&m),
        Err(Error::NotFound) => tool_error("not found"),
        Err(Error::Resuming) => tool_error("the database is waking up; try again in a few seconds"),
        Err(Error::Other(m)) => {
            tracing::error!(error = %m, tool = name, "tool failed");
            tool_error("internal error")
        }
    }
}

fn arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    pivot::str_arg(args, key)
}

fn need<'a>(args: &'a Value, key: &str) -> db::Result<&'a str> {
    arg(args, key).ok_or_else(|| Error::BadRequest(format!("{key} is required")))
}

async fn project_of(app: &App, call: &Call, args: &Value) -> db::Result<Uuid> {
    pivot::resolve_project(&app.db, call.ctx, need(args, "project")?).await
}

async fn task_of(app: &App, call: &Call, args: &Value) -> db::Result<Uuid> {
    pivot::resolve_issue(&app.db, call.ctx, need(args, "task")?).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_go_on_tasks_and_projects_alone() {
        let mut v = json!({
            "project": { "key": "TIDE", "name": "Tidepool" },
            "next": [{ "key": "TIDE-1", "summary": "x", "refs": [{ "url": "https://a.example", "title": "" }],
                "external": { "key": "DIN-1", "url": "https://jira.example" } }],
            "tracks": [{ "id": "1", "name": "Sound" }],
        });
        add_urls("https://p.example", &mut v);
        assert_eq!(v["project"]["url"], "https://p.example/p/TIDE");
        assert_eq!(v["next"][0]["url"], "https://p.example/t/TIDE-1");
        assert_eq!(v["next"][0]["refs"][0]["url"], "https://a.example");
        assert_eq!(v["next"][0]["external"]["url"], "https://jira.example");
        assert_eq!(v["tracks"][0].get("url"), None);
    }

    #[test]
    fn every_tool_has_a_schema() {
        for t in tools() {
            assert_eq!(t["inputSchema"]["type"], "object", "{}", t["name"]);
            for r in t["inputSchema"]["required"].as_array().unwrap() {
                assert!(
                    t["inputSchema"]["properties"]
                        .get(r.as_str().unwrap())
                        .is_some(),
                    "{} {r}",
                    t["name"]
                );
            }
        }
    }
}
