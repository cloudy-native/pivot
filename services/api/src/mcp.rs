//! Pivot's MCP server: Streamable HTTP at `POST /mcp`, JSON responses, no
//! server-held state (each request is authenticated by a personal access
//! token or one from OAuth sign-in, so it fits one Lambda).
//!
//! An agent session maps to a Pivot session: `initialize` opens one and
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
    /// The Pivot session that is live on it: a check-in after a wrap-up opens a new one.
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
                "send a Pivot access token as Authorization: Bearer pvt_...",
            )
        })?;
    // Nothing that can't be a Pivot token reaches the database, so junk can't keep it awake.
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
                "Free Pivot allows {PER_MINUTE} agent calls a minute and {PER_DAY} a day. Try again in {wait} s, or move to your own Pivot stack."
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
        "resources/list" => resources_list(&app, &call).await,
        "resources/templates/list" => Ok(json!({ "resourceTemplates": templates() })),
        "resources/read" => resources_read(&app, &call, &params).await,
        "prompts/list" => Ok(json!({ "prompts": prompts() })),
        "prompts/get" => prompt_get(&params),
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

const INSTRUCTIONS: &str = "Pivot tracks your human's AI-agent projects. Start every session with \
`checkin` (pass the git remote and path of the repo you are in, and ephemeral true in a throwaway \
container or CI): it returns the project's brief, its \
rules (follow them), how the human likes to work (`human`: fit your pace, updates and suggestions to \
it), where the last session stopped (tell the human first), what needs the human, what they answered, \
and the next ready tasks. Then: `start` a task before \
working on it (if it warns that another session has it, ask first), `log` what you did and found, `link` PRs and commits, `artifact` for outputs worth \
finding again. When a step needs the human (a device, an account, a decision), call `needs_you` with \
the step, where it happens, and choices for a decision; record a reply given to you with `answer`. Close with `verify` (evidence for each Done-when check) or `done`. Capture stray \
ideas with `capture` (kind spark). Tasks and projects come with a `url` that opens them in Pivot: \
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
            "serverInfo": { "name": "pivot", "title": "Pivot", "version": crate::VERSION },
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

fn tools() -> Vec<Value> {
    let task = s("Task key (e.g. TIDE-12) or id");
    let project = s("Project key, name or id");
    vec![
        tool(
            "checkin",
            "Check in",
            "Start of every session. Finds the project for this repo (by git remote, then path) and returns its brief, rules, places, where the last session stopped (lastSession), how the human likes to work, what needs them, what they answered, the Doing tasks with their next step, quiet days and PRs, and the next ready tasks that nothing blocks. With GitHub connected, prStatus says how each PR stands (state, checks) and reviews lists open PRs that wait for the human.",
            json!({
                "remote": s("git remote URL of the repo you are in"),
                "path": s("absolute path of the working directory"),
                "branch": s("current branch"),
                "device": s("this machine's name, e.g. MacBook"),
                "project": s("project key or name, when the repo is not registered yet"),
                "model": s("model you are running as"),
                "ephemeral": { "type": "boolean", "description": "true in a throwaway container, CI runner or cloud sandbox: the git remote is remembered, but not this path" },
            }),
            &[],
            false,
        ),
        tool(
            "whats_next",
            "What's next",
            "Ready tasks, ranked: today's plan first, then high priority, then those whose milestone is late or due within 7 days, then rank. Each names its open milestone and when that is due. One project or all active ones. Blocked tasks are left out; blocked counts them.",
            json!({ "project": project.clone(), "limit": { "type": "integer", "minimum": 1, "maximum": 50 } }),
            &[],
            true,
        ),
        tool(
            "capture",
            "Capture",
            "Create a task or bug from one sentence, or capture an idea as a new Spark project (kind spark). New tasks go to the top of their project's list.",
            json!({
                "text": s("One line: the task title, or the idea"),
                "kind": { "type": "string", "enum": ["task", "bug", "spark"] },
                "project": project.clone(),
                "track": s("Track name (created if new)"),
                "milestone": s("Milestone name (created if new)"),
                "description": s("Markdown details"),
                "doneWhen": { "type": "array", "items": { "type": "string" }, "description": "Checks that must have evidence before Done" },
                "later": { "type": "boolean", "description": "Park it in Later instead of Ready" },
                "priority": { "type": "string", "enum": ["highest", "high", "medium", "low", "lowest"], "description": "medium if left out" },
                "links": { "type": "array", "items": { "type": "string" }, "description": "URLs (or commit hashes) to attach: PRs, commits, docs" },
                "blockedBy": { "type": "array", "items": { "type": "string" }, "description": "Keys of the tasks that must finish first" },
            }),
            &["text"],
            false,
        ),
        tool(
            "get",
            "Get task",
            "A task with its description, Done-when checks, notes and work log, references, blocks and artifacts.",
            json!({ "task": task.clone() }),
            &["task"],
            true,
        ),
        tool(
            "start",
            "Start task",
            "Move a task to Doing and claim it for this session. Returns the human's answer if they gave one. If another agent's session holds it, this fails and says who: ask the human, and only if they say so call start again with takeOver true. A claim lapses when its session wraps up or does nothing on the task for an hour.",
            json!({ "task": task.clone(), "takeOver": { "type": "boolean", "description": "Take the task from the session that holds it, because the human said to" } }),
            &["task"],
            false,
        ),
        tool(
            "log",
            "Log work",
            "Add a work-log entry: what you did, what you found, what is next.",
            json!({ "task": task.clone(), "did": s("What you did"), "found": s("What you found"), "next": s("What comes next") }),
            &["task"],
            false,
        ),
        tool(
            "link",
            "Link",
            "Attach a pull request, commit, branch, doc or deploy to a task.",
            json!({
                "task": task.clone(),
                "kind": { "type": "string", "enum": ["pr", "commit", "branch", "doc", "deploy", "url"] },
                "url": s("URL (or commit hash)"),
                "title": s("Short title"),
            }),
            &["task", "url"],
            false,
        ),
        tool(
            "needs_you",
            "Needs you",
            "Hand a step to the human: name the step and where it happens (a device, an account, or Decide). They see the step's text, so make it enough to act on. For a decision, offer 2 to 4 choices: they answer with one click.",
            json!({
                "task": task.clone(),
                "step": s("What the human must do, or the question to decide"),
                "where": s("Where: Windows laptop, Mac, App Store console, Decide..."),
                "choices": { "type": "array", "items": { "type": "string" }, "minItems": 2, "maxItems": 4, "description": "For a decision: short answers to pick from" },
            }),
            &["task", "step", "where"],
            false,
        ),
        tool(
            "answer",
            "Answer a step",
            "Record what the human told you about a step in Needs you: that it is done, or what they decided. The task goes back to Ready and the next session sees the answer. Only with their own words, never your guess.",
            json!({ "task": task.clone(), "answer": s("What they said, e.g. Done, version 1.4.2 (never a secret)") }),
            &["task", "answer"],
            false,
        ),
        tool(
            "verify",
            "Verify",
            "Work is done: record evidence for Done-when checks (by number from 1, or by text) and move the task to Verify. Closes it as Done when every check has evidence and close is true.",
            json!({
                "task": task.clone(),
                "evidence": { "type": "array", "items": { "type": "object", "properties": {
                    "check": s("Check number (1-based) or its text"), "evidence": s("Link, test run or note") }, "required": ["check", "evidence"] } },
                "close": { "type": "boolean" },
            }),
            &["task"],
            false,
        ),
        tool(
            "done",
            "Done",
            "Close a task. Each Done-when check should have evidence (see verify); closing without it returns a warning to pass on, unless you give a resolution saying why.",
            json!({ "task": task.clone(), "resolution": s("Why it is closed with unmet checks") }),
            &["task"],
            false,
        ),
        tool(
            "drop",
            "Drop",
            "Won't do: give a reason, or the task that supersedes it.",
            json!({ "task": task.clone(), "reason": s("Why"), "supersededBy": s("Task key that replaces it") }),
            &["task"],
            false,
        ),
        tool(
            "update",
            "Update task",
            "Change a task's title, description, priority, track, milestone, Done-when checks or status (later, ready, doing), or move it in the ranking (before or after another task).",
            json!({
                "task": task.clone(),
                "summary": s("Title"),
                "description": s("Markdown"),
                "priority": { "type": "string", "enum": ["highest", "high", "medium", "low", "lowest"] },
                "track": s("Track name (created if new); empty to clear"),
                "milestone": s("Milestone name (created if new); empty to clear"),
                "doneWhen": { "type": "array", "items": { "type": "string" }, "description": "Replaces the checks (evidence kept for unchanged text)" },
                "status": { "type": "string", "enum": ["later", "ready", "doing"] },
                "type": { "type": "string", "enum": ["task", "bug"] },
                "before": s("Rank it just above this task (key)"),
                "after": s("Rank it just below this task (key)"),
            }),
            &["task"],
            false,
        ),
        tool(
            "block",
            "Block",
            "Record that one task blocks another (or clear it with on: false).",
            json!({ "task": task.clone(), "blocks": s("Task it blocks"), "on": { "type": "boolean" } }),
            &["task", "blocks"],
            false,
        ),
        tool(
            "plan_day",
            "Plan the day",
            "Read today's plan (Must and Stretch, with carry-over counts), or replace it with items in order.",
            json!({
                "day": s("YYYY-MM-DD; default today in the human's time zone"),
                "items": { "type": "array", "items": { "type": "object", "properties": {
                    "task": s("Task key"), "slot": { "type": "string", "enum": ["must", "stretch"] } }, "required": ["task"] } },
            }),
            &[],
            false,
        ),
        tool(
            "project_stage",
            "Change project stage",
            "Move a project through its lifecycle: spark, exploring, building, shipped, paused (needs wakeOn or a note), abandoned (needs a note), retired.",
            json!({
                "project": project.clone(),
                "stage": { "type": "string", "enum": pivot::STAGES },
                "note": s("Why, or what it waits for"),
                "wakeOn": s("YYYY-MM-DD, for paused"),
            }),
            &["project", "stage"],
            false,
        ),
        tool(
            "project_update",
            "Update project",
            "Edit a project's name, two-character badge, badge colour, brief, rules or idle window (days before the standup flags it).",
            json!({
                "project": project.clone(),
                "name": s("Name"),
                "short": s("Two-character badge, unique: a letter, then a letter or digit"),
                "color": s("Badge colour, #rrggbb"),
                "brief": s("Markdown brief"),
                "rules": s("Standing instructions for agents"),
                "idleDays": { "type": "integer", "minimum": 1, "maximum": 365 },
            }),
            &["project"],
            false,
        ),
        tool(
            "track_add",
            "Add track",
            "Add a track (a line of attack) to a project.",
            json!({ "project": project.clone(), "name": s("Name"), "description": s("Markdown") }),
            &["project", "name"],
            false,
        ),
        tool(
            "milestone_add",
            "Add milestone",
            "Add a milestone: an outcome a project is heading for, such as a version or a launch. Give it a date only when the human has a real one.",
            json!({
                "project": project.clone(),
                "name": s("e.g. 1.4.0"),
                "description": s("What done looks like, in a sentence"),
                "due": s("YYYY-MM-DD"),
            }),
            &["project", "name"],
            false,
        ),
        tool(
            "milestone_update",
            "Update milestone",
            "Change a milestone's name, date or what done looks like, or close it: done (reached) or dropped. Moving a date or closing one is the human's call: ask first, and ask where each open task goes (another milestone, or Later) and move them with update. Closing returns the openTasks still in it and the artifacts filed under it.",
            json!({
                "project": project.clone(),
                "milestone": s("Its name now"),
                "name": s("New name"),
                "description": s("What done looks like, in a sentence; empty to clear"),
                "due": s("YYYY-MM-DD; empty to clear"),
                "state": { "type": "string", "enum": ["open", "done", "dropped"] },
            }),
            &["project", "milestone"],
            false,
        ),
        tool(
            "search",
            "Search",
            "Find tasks by key, or by words in the title, description, labels, notes or work log, optionally in one project, one milestone and some statuses. total counts every match; items holds the first ones.",
            json!({
                "limit": { "type": "integer", "minimum": 1, "maximum": 50, "description": "Default 20" },
                "text": s("Words or a key"),
                "project": project.clone(),
                "milestone": s("Milestone name: only its tasks"),
                "status": { "type": "array", "items": { "type": "string", "enum": pivot::STATUSES } },
            }),
            &[],
            true,
        ),
        tool(
            "place_add",
            "Add place",
            "Record where a project's work lives: a local folder (with this device's path), a git remote, a synced folder (iCloud, OneDrive), cloud storage, a live site or a web app.",
            json!({
                "project": project.clone(),
                "kind": { "type": "string", "enum": ["local", "git", "synced", "cloud", "site", "app", "other"] },
                "location": s("Path, URL or remote"),
                "description": s("One line: what lives there"),
                "device": s("Device name, for local and synced places"),
                "path": s("Path on that device"),
            }),
            &["project", "kind", "location"],
            false,
        ),
        tool(
            "where",
            "Where",
            "A project's places, with this device's path where known.",
            json!({ "project": project.clone(), "device": s("This machine's name") }),
            &["project"],
            true,
        ),
        tool(
            "artifact",
            "Record artifact",
            "Record an output worth finding again: a build, release, doc, video, image, site, dataset or model.",
            json!({
                "task": task.clone(),
                "project": project.clone(),
                "name": s("Name"),
                "kind": { "type": "string", "enum": ["build", "release", "doc", "video", "image", "site", "dataset", "model", "other"] },
                "location": s("Path or URL"),
                "description": s("One line"),
                "status": { "type": "string", "enum": ["draft", "final", "published", "superseded"] },
                "milestone": s("Milestone name; its task's milestone when left out"),
                "expiresAt": s("ISO time, e.g. when CI artifacts are deleted"),
            }),
            &["name", "location"],
            false,
        ),
        tool(
            "projects",
            "Projects",
            "List projects, newest activity first, optionally only some stages.",
            json!({ "stage": { "type": "array", "items": { "type": "string", "enum": pivot::STAGES } } }),
            &[],
            true,
        ),
        tool(
            "standup",
            "Standup",
            "The daily standup: how the human likes to work, what needs them, today's plan, the Doing tasks with their quiet days and PRs, active projects (checkin has their briefs), their open milestones with progress, and a recommendation for each milestone that is late, due within a week or finished but still open, and each project idle past its own window or due to wake. With GitHub connected, prStatus says how each PR stands (state, checks) and reviews lists open PRs that wait for the human.",
            json!({ "day": s("YYYY-MM-DD") }),
            &[],
            true,
        ),
        tool(
            "changes",
            "What changed",
            "What changed since a moment, on one project or all. sessions: what each agent session did, task by task, with its summary, unfinished ones too (state running or stopped). tasks: the net effect on each task. other: project, track, milestone, place, artifact and token changes. waits: what was or is in Needs you, since when and until when. With task, that task's full history, newest first. Answers \"what did each session do since Monday?\", \"what waits for me?\" and \"who changed this?\".",
            json!({
                "project": project.clone(),
                "task": s("Task key or id: its full history instead (a deleted task's key works too)"),
                "since": s("A weekday (monday: the last one before today), today, yesterday, 3d, 12h, YYYY-MM-DD or an ISO time, in the human's time zone; or \"last looked\", when the human last had History open. Default 7d; with task, everything"),
                "until": s("Same forms; a day counts whole. Default now"),
                "limit": { "type": "integer", "minimum": 1, "maximum": 200, "description": "Most sessions, tasks and other changes to list (default 50); the totals count everything" },
                "by": s("Only what one side did: human, agents, or an agent's name, e.g. Claude Code"),
                "kind": { "type": "string", "enum": changes::KINDS, "description": "Only one kind of change. deletes: also drops, merges and revoked tokens. rules: a project's brief, rules or stage. waiting: what waits for the human now. stopped: by sessions that never wrapped up" },
                "before": s("The next value from the last reply: older sessions only; with task, older entries"),
            }),
            &[],
            true,
        ),
        tool(
            "merge_projects",
            "Merge projects",
            "Fold one project into another; its loose tasks become a track named after it.",
            json!({ "from": project.clone(), "into": project.clone() }),
            &["from", "into"],
            false,
        ),
        destructive(
            "delete_task",
            "Delete task",
            "Delete a task for good, with its log, links and plan entries. Only for mistakes and test items: to close real work use done or drop. Ask the human first.",
            json!({ "task": task.clone(), "confirm": s("The task's key again, to confirm") }),
            &["task", "confirm"],
        ),
        destructive(
            "delete_project",
            "Delete project",
            "Delete a project and everything in it, for good. Only a spark, abandoned or retired project. Ask the human first; to set one aside use project_stage.",
            json!({ "project": project.clone(), "confirm": s("The project's key again, to confirm") }),
            &["project", "confirm"],
        ),
        destructive(
            "unlink",
            "Remove link",
            "Remove a link (PR, commit, doc...) from a task by its URL.",
            json!({ "task": task.clone(), "url": s("The linked URL") }),
            &["task", "url"],
        ),
        destructive(
            "place_remove",
            "Remove place",
            "Forget a place: give its location. With device, forget only that device's path.",
            json!({ "project": project.clone(), "location": s("Path, URL or remote"), "device": s("Only this device's path") }),
            &["project", "location"],
        ),
        destructive(
            "artifact_remove",
            "Remove artifact",
            "Forget a recorded artifact (the file itself is not touched).",
            json!({ "project": project.clone(), "artifact": s("Artifact id or name") }),
            &["project", "artifact"],
        ),
        tool(
            "wrap_up",
            "Wrap up",
            "End the session with a summary and its cost, and optionally propose tomorrow's plan.",
            json!({
                "summary": s("What happened this session"),
                "costUsd": { "type": "number", "minimum": 0 },
                "planTomorrow": { "type": "array", "items": { "type": "object", "properties": {
                    "task": s("Task key"), "slot": { "type": "string", "enum": ["must", "stretch"] } }, "required": ["task"] } },
            }),
            &["summary"],
            false,
        ),
    ]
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

/// The compact view of a task that tools return after a change.
fn short(i: &Value) -> Value {
    let mut m = Map::new();
    for k in [
        "key",
        "type",
        "summary",
        "status",
        "needsWhere",
        "needsStep",
        "doneWhen",
        "resolution",
    ] {
        if let Some(v) = i.get(k)
            && !v.is_null()
            && !(k == "needsStep" && v == "")
        {
            m.insert(k.into(), v.clone());
        }
    }
    Value::Object(m)
}

/// A milestone by name, or an error that lists the ones there are.
async fn known_milestone(
    db: &db::Db,
    ctx: db::repo::Ctx,
    project: Uuid,
    r: &str,
) -> Result<Value, Error> {
    if let Some(m) = pivot::find_milestone(db, ctx, project, r).await? {
        return Ok(m);
    }
    let names = pivot::milestone_names(db, ctx, project).await?;
    Err(Error::BadRequest(if names.is_empty() {
        "the project has no milestones; add one with milestone_add".into()
    } else {
        format!(
            "no milestone \"{r}\"; the project has: {}",
            names.join(", ")
        )
    }))
}

/// Says so when a task's milestone didn't exist yet: a mistyped name makes a new one.
fn noting_milestone(mut out: Value, made: Option<&str>) -> Value {
    if let Some(m) = made {
        out["newMilestone"] = json!(m.trim());
    }
    out
}

async fn patch(app: &App, call: &Call, id: Uuid, patch: Value) -> db::Result<Value> {
    let saved = repo::update_issue(&app.db, call.ctx, id, &patch).await?;
    if patch["status"] == "needs_you"
        && let Some(push) = &app.push
    {
        push.needs_you(app, call.ctx, &saved).await;
    }
    let mut out = short(&saved);
    // Closing with unmet checks is allowed, but the agent hears about it
    // (unless the project mutes check warnings).
    let unmet = unmet_checks(&saved);
    if patch["status"] == "done"
        && !unmet.is_empty()
        && saved["resolution"].as_str().unwrap_or("").is_empty()
        && let Some(project) = saved["projectId"].as_str().and_then(|s| s.parse().ok())
        && pivot::check_warnings(&app.db, call.ctx, project).await?
    {
        out["warning"] = json!(format!(
            "Closed with {} Done-when check(s) lacking evidence: {}. Add evidence with verify, or tell the person why.",
            unmet.len(),
            unmet.join("; ")
        ));
    }
    Ok(out)
}

/// Texts of the Done-when checks that have no evidence.
fn unmet_checks(issue: &Value) -> Vec<String> {
    issue["doneWhen"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| c["evidence"].as_str().is_none_or(|e| e.trim().is_empty()))
        .filter_map(|c| c["text"].as_str().map(str::to_owned))
        .collect()
}

async fn run_tool(app: &App, call: &Call, name: &str, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    match name {
        "checkin" => {
            let found = match arg(a, "project") {
                Some(p) => Some(pivot::resolve_project(db, ctx, p).await?),
                None => {
                    pivot::find_project(db, ctx, arg(a, "remote"), arg(a, "path"), arg(a, "device"))
                        .await?
                }
            };
            let Some(project) = found else {
                return Ok(json!({
                    "project": null,
                    "message": "No project is registered for this repo. Pick one from projects (or capture a spark) and call checkin again with project set, keeping remote, path and device: that registers this repo, so the next session finds it alone.",
                    "projects": pivot::project_list(db, ctx, &["spark", "exploring", "building", "shipped"]).await?,
                }));
            };
            // Remember this repo for next time, and tie the session to the project.
            if let Some(remote) = arg(a, "remote") {
                pivot::create_place(
                    db,
                    ctx,
                    &json!({ "projectId": project, "kind": "git",
                    "location": pivot::normalize_remote(remote) }),
                )
                .await?;
            }
            if let (Some(path), Some(device), false) =
                (arg(a, "path"), arg(a, "device"), a["ephemeral"] == true)
            {
                pivot::create_place(
                    db,
                    ctx,
                    &json!({ "projectId": project, "kind": "local",
                    "location": path, "paths": { device: path } }),
                )
                .await?;
            }
            let mut session = call.session;
            let info = json!({ "projectId": project, "repo": arg(a, "remote").map(pivot::normalize_remote),
                "branch": arg(a, "branch"), "device": arg(a, "device"), "model": arg(a, "model") });
            let info: Value = info
                .as_object()
                .map(|m| {
                    Value::Object(
                        m.iter()
                            .filter(|(_, v)| !v.is_null())
                            .map(|(k, v)| (k.clone(), v.clone()))
                            .collect(),
                    )
                })
                .unwrap_or_default();
            // Refused for a session that has wrapped up: this check-in starts the next one.
            if let Some(id) = session
                && pivot::update_session(db, ctx, id, &info).await.is_err()
            {
                session = None;
            }
            if session.is_none() {
                let mut info = info;
                if let Some(c) = call.connection {
                    info["connection"] = json!(c);
                }
                let s = pivot::start_session(db, ctx, &info).await?;
                session = s["id"].as_str().and_then(|s| s.parse().ok());
            }
            crate::github::catch_up(app, ctx.ws).await;
            let mut brief = pivot::brief(db, ctx, project).await?;
            brief["today"] = pivot::day_plan(db, ctx, None).await?["items"].clone();
            brief["sessionId"] = json!(session);
            brief["human"] = repo::how_i_work(db, ctx).await?;
            Ok(brief)
        }
        "whats_next" => {
            let project = match arg(a, "project") {
                Some(p) => Some(pivot::resolve_project(db, ctx, p).await?),
                None => None,
            };
            let limit = a["limit"].as_i64().unwrap_or(10);
            pivot::whats_next(db, ctx, project, limit).await
        }
        "capture" => {
            let text = need(a, "text")?;
            let kind = arg(a, "kind").unwrap_or("task");
            let mut refs = Vec::new();
            for url in strings(a, "links")? {
                refs.push(
                    json!({ "kind": guess_kind(url), "url": url, "sessionId": call.session }),
                );
            }
            let mut blockers = Vec::new();
            for key in strings(a, "blockedBy")? {
                blockers.push(pivot::resolve_issue(db, ctx, key).await?);
            }
            if kind == "spark" {
                if arg(a, "priority").is_some() || !refs.is_empty() || !blockers.is_empty() {
                    return Err(Error::BadRequest(
                        "a spark has no priority, links or blockers; put them on a task in it"
                            .into(),
                    ));
                }
                let p = pivot::create_project(
                    db,
                    ctx,
                    &json!({ "name": text, "stage": "spark", "brief": arg(a, "description").unwrap_or("") }),
                )
                .await?;
                return Ok(json!({ "spark": { "key": p["key"], "name": p["name"] } }));
            }
            if arg(a, "project").is_none() {
                return Err(Error::BadRequest(
                    "project is required for a task or bug".into(),
                ));
            }
            let project = project_of(app, call, a).await?;
            let mut body = json!({
                "projectId": project, "summary": text, "type": if kind == "bug" { "bug" } else { "task" },
                "status": if a["later"] == true { "later" } else { "ready" },
                "description": arg(a, "description").unwrap_or(""),
                "doneWhen": checks(a.get("doneWhen"), &json!([])),
                "rank": pivot::top_rank(db, ctx, project).await?,
            });
            if let Some(t) = arg(a, "track") {
                body["trackId"] = json!(pivot::resolve_track(db, ctx, project, t, true).await?);
            }
            let mut new_milestone = None;
            if let Some(m) = arg(a, "milestone") {
                let (id, made) = pivot::resolve_milestone(db, ctx, project, m).await?;
                body["milestoneId"] = json!(id);
                new_milestone = made.then_some(m);
            }
            if let Some(p) = arg(a, "priority") {
                body["priority"] = json!(p);
            }
            let made = repo::create_issue_with(db, ctx, &body, &refs, &blockers).await?;
            Ok(noting_milestone(short(&made), new_milestone))
        }
        "get" => {
            let id = task_of(app, call, a).await?;
            pivot::issue_detail(db, ctx, id).await
        }
        "start" => {
            let id = task_of(app, call, a).await?;
            let take_over = a["takeOver"].as_bool().unwrap_or(false);
            // Gone once this session has it.
            let answered = pivot::issue_detail(db, ctx, id).await?["answered"].clone();
            let s = match repo::start_issue(db, ctx, id, take_over).await? {
                Ok(started) => started,
                Err(repo::Held(holder)) => return Err(Error::Conflict(taken(&holder))),
            };
            let mut r = short(&s.task);
            if answered.is_object() {
                r["answered"] = answered;
            }
            r["claimed"] = json!(s.claimed);
            if !s.claimed {
                r["warning"] = json!(
                    "Not claimed: this connection has no session. Call checkin first, so other agents can see you have this task."
                );
            }
            if let Some(sid) = call.session.filter(|_| s.claimed) {
                let line = match &s.took {
                    Some(h) => format!("Started, taking it over from {}.", who(h)),
                    None => "Started.".to_owned(),
                };
                let _ = pivot::add_log(db, ctx, id, &line, Some(sid)).await;
            }
            if let Some(h) = s.took {
                r["tookOverFrom"] = h;
            }
            Ok(r)
        }
        "log" => {
            let id = task_of(app, call, a).await?;
            let mut lines = Vec::new();
            for (k, label) in [("did", "Did"), ("found", "Found"), ("next", "Next")] {
                if let Some(v) = arg(a, k) {
                    lines.push(format!("**{label}** {v}"));
                }
            }
            if lines.is_empty() {
                return Err(Error::BadRequest(
                    "say what you did, found or what is next".into(),
                ));
            }
            let c = pivot::add_log(db, ctx, id, &lines.join("\n"), call.session).await?;
            Ok(json!({ "logged": c["id"] }))
        }
        "link" => {
            let id = task_of(app, call, a).await?;
            let url = need(a, "url")?;
            let kind = arg(a, "kind").unwrap_or_else(|| guess_kind(url));
            pivot::add_ref(
                db,
                ctx,
                id,
                &json!({ "kind": kind, "url": url, "title": arg(a, "title").unwrap_or(""), "sessionId": call.session }),
            )
            .await
        }
        "needs_you" => {
            let id = task_of(app, call, a).await?;
            let step = need(a, "step")?;
            let choices = strings(a, "choices")?;
            if choices.len() > 4 {
                return Err(Error::BadRequest("offer at most 4 choices".into()));
            }
            let r = patch(
                app,
                call,
                id,
                json!({ "status": "needs_you", "needsWhere": need(a, "where")?, "needsStep": step, "needsChoices": choices }),
            )
            .await?;
            pivot::add_log(db, ctx, id, &format!("**Needs you** {step}"), call.session).await?;
            Ok(r)
        }
        "answer" => {
            let id = task_of(app, call, a).await?;
            let answer = need(a, "answer")?;
            let cur = pivot::issue_detail(db, ctx, id).await?;
            if cur["status"] != "needs_you" {
                return Err(Error::BadRequest(format!(
                    "{} is not waiting on the human; use log",
                    cur["key"].as_str().unwrap_or("that task")
                )));
            }
            patch(
                app,
                call,
                id,
                json!({ "status": "ready", "answered": { "step": cur["needsStep"], "answer": answer } }),
            )
            .await
        }
        "verify" => {
            let id = task_of(app, call, a).await?;
            let cur = pivot::issue_detail(db, ctx, id).await?;
            let mut list = cur["doneWhen"].as_array().cloned().unwrap_or_default();
            for e in a["evidence"].as_array().into_iter().flatten() {
                let ev = e["evidence"].as_str().unwrap_or("").trim();
                let which = match &e["check"] {
                    Value::Number(n) => n
                        .as_u64()
                        .map(|n| n as usize)
                        .filter(|n| *n >= 1)
                        .map(|n| n - 1),
                    Value::String(t) => t
                        .trim()
                        .parse::<usize>()
                        .ok()
                        .filter(|n| *n >= 1)
                        .map(|n| n - 1)
                        .or_else(|| {
                            list.iter().position(|c| {
                                c["text"]
                                    .as_str()
                                    .is_some_and(|x| x.eq_ignore_ascii_case(t.trim()))
                            })
                        }),
                    _ => None,
                };
                match which.and_then(|i| list.get_mut(i)) {
                    Some(c) => c["evidence"] = json!(ev),
                    None => {
                        return Err(Error::BadRequest(format!(
                            "no Done-when check {}",
                            e["check"]
                        )));
                    }
                }
            }
            let met = list
                .iter()
                .all(|c| c["evidence"].as_str().is_some_and(|s| !s.trim().is_empty()));
            let status = if a["close"] == true && met {
                "done"
            } else {
                "verify"
            };
            patch(app, call, id, json!({ "doneWhen": list, "status": status })).await
        }
        "done" => {
            let id = task_of(app, call, a).await?;
            let mut p = json!({ "status": "done" });
            if let Some(r) = arg(a, "resolution") {
                p["resolution"] = json!(r);
            }
            patch(app, call, id, p).await
        }
        "drop" => {
            let id = task_of(app, call, a).await?;
            let mut p =
                json!({ "status": "dropped", "resolution": arg(a, "reason").unwrap_or("") });
            if let Some(s) = arg(a, "supersededBy") {
                p["supersededBy"] = json!(pivot::resolve_issue(db, ctx, s).await?);
            }
            patch(app, call, id, p).await
        }
        "update" => {
            let id = task_of(app, call, a).await?;
            let cur = pivot::issue_detail(db, ctx, id).await?;
            let project: Uuid = cur["projectId"]
                .as_str()
                .and_then(|s| s.parse().ok())
                .ok_or(Error::NotFound)?;
            let mut p = Map::new();
            for k in ["summary", "description", "priority", "type"] {
                if let Some(v) = arg(a, k) {
                    p.insert(k.into(), json!(v));
                }
            }
            if let Some(st) = arg(a, "status") {
                if !["later", "ready", "doing"].contains(&st) {
                    return Err(Error::BadRequest(
                        "use needs_you, verify, done or drop for that".into(),
                    ));
                }
                p.insert("status".into(), json!(st));
            }
            if let Some(t) = a.get("track").and_then(Value::as_str) {
                let v = if t.trim().is_empty() {
                    Value::Null
                } else {
                    json!(pivot::resolve_track(db, ctx, project, t, true).await?)
                };
                p.insert("trackId".into(), v);
            }
            let mut new_milestone = None;
            if let Some(m) = a.get("milestone").and_then(Value::as_str) {
                let v = if m.trim().is_empty() {
                    Value::Null
                } else {
                    let (id, made) = pivot::resolve_milestone(db, ctx, project, m).await?;
                    new_milestone = made.then_some(m);
                    json!(id)
                };
                p.insert("milestoneId".into(), v);
            }
            if a.get("doneWhen").is_some() {
                p.insert(
                    "doneWhen".into(),
                    checks(a.get("doneWhen"), &cur["doneWhen"]),
                );
            }
            for (k, before) in [("before", true), ("after", false)] {
                if let Some(other) = arg(a, k) {
                    let o = pivot::resolve_issue(db, ctx, other).await?;
                    if o == id {
                        return Err(Error::BadRequest(format!("{k} must be another task")));
                    }
                    p.insert(
                        "rank".into(),
                        json!(pivot::rank_beside(db, ctx, o, before).await?),
                    );
                }
            }
            let saved = patch(app, call, id, Value::Object(p)).await?;
            Ok(noting_milestone(saved, new_milestone))
        }
        "block" => {
            let id = task_of(app, call, a).await?;
            let to = pivot::resolve_issue(db, ctx, need(a, "blocks")?).await?;
            pivot::set_block(db, ctx, id, to, a["on"] != false).await?;
            Ok(json!({ "ok": true }))
        }
        "plan_day" => {
            let day = arg(a, "day");
            match a.get("items").and_then(Value::as_array) {
                None => pivot::day_plan(db, ctx, day).await,
                Some(items) => {
                    let items = resolve_plan(app, call, items).await?;
                    pivot::set_day_plan(db, ctx, day, &items).await
                }
            }
        }
        "project_stage" => {
            let id = project_of(app, call, a).await?;
            let mut p = json!({ "stage": need(a, "stage")? });
            if let Some(n) = arg(a, "note") {
                p["stageNote"] = json!(n);
            }
            if let Some(w) = arg(a, "wakeOn") {
                p["wakeOn"] = json!(w);
            }
            let r = pivot::update_project(db, ctx, id, &p).await?;
            Ok(
                json!({ "key": r["key"], "name": r["name"], "stage": r["stage"], "stageNote": r["stageNote"], "wakeOn": r["wakeOn"] }),
            )
        }
        "project_update" => {
            let id = project_of(app, call, a).await?;
            let mut p = Map::new();
            for k in ["name", "short", "color", "brief", "rules"] {
                if let Some(v) = a.get(k).and_then(Value::as_str) {
                    p.insert(k.into(), json!(v));
                }
            }
            if let Some(n) = a["idleDays"].as_i64() {
                p.insert("idleDays".into(), json!(n));
            }
            let r = pivot::update_project(db, ctx, id, &Value::Object(p)).await?;
            Ok(
                json!({ "key": r["key"], "short": r["short"], "color": r["color"], "name": r["name"], "idleDays": r["idleDays"] }),
            )
        }
        "track_add" => {
            let id = project_of(app, call, a).await?;
            pivot::create_track(
                db,
                ctx,
                &json!({ "projectId": id, "name": need(a, "name")?,
                "description": arg(a, "description").unwrap_or("") }),
            )
            .await
        }
        "milestone_add" => {
            let id = project_of(app, call, a).await?;
            let mut b = json!({ "projectId": id, "name": need(a, "name")? });
            for k in ["due", "description"] {
                if let Some(v) = arg(a, k) {
                    b[k] = json!(v);
                }
            }
            match pivot::create_milestone(db, ctx, &b).await {
                Err(Error::Conflict(_)) => Err(Error::Conflict(
                    "the project already has a milestone with that name; change it with milestone_update".into(),
                )),
                r => r,
            }
        }
        "milestone_update" => {
            let id = project_of(app, call, a).await?;
            let r = need(a, "milestone")?;
            let found = known_milestone(db, ctx, id, r).await?;
            let mut p = Map::new();
            for k in ["name", "state"] {
                if let Some(v) = arg(a, k) {
                    p.insert(k.into(), json!(v));
                }
            }
            for k in ["description", "due"] {
                if let Some(v) = a.get(k).and_then(Value::as_str) {
                    p.insert(
                        k.into(),
                        if v.trim().is_empty() {
                            Value::Null
                        } else {
                            json!(v.trim())
                        },
                    );
                }
            }
            if p.is_empty() {
                return Err(Error::BadRequest(
                    "say what to change: name, description, due or state".into(),
                ));
            }
            let mid = found["id"]
                .as_str()
                .and_then(|s| s.parse().ok())
                .ok_or(Error::NotFound)?;
            let closing = p
                .get("state")
                .is_some_and(|s| s == "done" || s == "dropped");
            let mut out = pivot::update_milestone(db, ctx, mid, &Value::Object(p)).await?;
            if closing {
                let left = pivot::milestone_left(db, ctx, mid).await?;
                for (k, v) in left.as_object().into_iter().flatten() {
                    out[k] = v.clone();
                }
            }
            Ok(out)
        }
        "search" => {
            let project = match arg(a, "project") {
                Some(p) => Some(pivot::resolve_project(db, ctx, p).await?),
                None => None,
            };
            let milestone = arg(a, "milestone");
            // A mistyped name would look like a milestone with nothing in it.
            if let (Some(p), Some(m)) = (project, milestone) {
                known_milestone(db, ctx, p, m).await?;
            }
            let statuses: Vec<String> = a["status"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|s| s.as_str().map(str::to_owned))
                .collect();
            pivot::search(
                db,
                ctx,
                arg(a, "text").unwrap_or(""),
                project,
                milestone,
                &statuses,
                a["limit"].as_i64().unwrap_or(20),
            )
            .await
        }
        "place_add" => {
            let id = project_of(app, call, a).await?;
            let kind = need(a, "kind")?;
            let mut location = need(a, "location")?.to_owned();
            if kind == "git" {
                location = pivot::normalize_remote(&location);
            }
            let mut b = json!({ "projectId": id, "kind": kind, "location": location,
                "description": arg(a, "description").unwrap_or("") });
            if let (Some(d), Some(p)) = (arg(a, "device"), arg(a, "path")) {
                b["paths"] = json!({ d: p });
            }
            pivot::create_place(db, ctx, &b).await
        }
        "where" => {
            let id = project_of(app, call, a).await?;
            let brief = pivot::brief(db, ctx, id).await?;
            let device = arg(a, "device");
            let places: Vec<Value> = brief["places"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|p| {
                    let here = device.and_then(|d| p["paths"].get(d)).cloned();
                    json!({ "kind": p["kind"], "location": p["location"], "description": p["description"],
                        "here": here, "paths": p["paths"] })
                })
                .collect();
            Ok(json!({ "project": brief["project"]["name"], "places": places }))
        }
        "artifact" => {
            let mut b = json!({ "name": need(a, "name")?, "location": need(a, "location")?,
                "kind": arg(a, "kind").unwrap_or("other"), "description": arg(a, "description").unwrap_or(""),
                "status": arg(a, "status").unwrap_or("draft"), "sessionId": call.session });
            let project = if let Some(t) = arg(a, "task") {
                let id = pivot::resolve_issue(db, ctx, t).await?;
                b["issueId"] = json!(id);
                let t = pivot::issue_detail(db, ctx, id).await?;
                // It came out of the milestone its task is in, unless told otherwise.
                b["milestoneId"] = t["milestoneId"].clone();
                t["projectId"]
                    .as_str()
                    .and_then(|s| s.parse::<Uuid>().ok())
                    .ok_or(Error::NotFound)?
            } else if arg(a, "project").is_some() {
                project_of(app, call, a).await?
            } else {
                return Err(Error::BadRequest(
                    "give the task or project it belongs to".into(),
                ));
            };
            b["projectId"] = json!(project);
            if let Some(m) = arg(a, "milestone") {
                b["milestoneId"] = json!(pivot::resolve_milestone(db, ctx, project, m).await?.0);
            }
            if let Some(e) = arg(a, "expiresAt") {
                b["expiresAt"] = json!(e);
            }
            pivot::create_artifact(db, ctx, &b).await
        }
        "delete_task" => {
            let id = task_of(app, call, a).await?;
            let key = pivot::issue_detail(db, ctx, id).await?["key"]
                .as_str()
                .unwrap_or("")
                .to_owned();
            if !need(a, "confirm")?.eq_ignore_ascii_case(&key) {
                return Err(Error::BadRequest(format!(
                    "confirm must be the task's key, {key}"
                )));
            }
            repo::delete_issue(db, ctx, id).await?;
            Ok(json!({ "deleted": key }))
        }
        "delete_project" => {
            let id = project_of(app, call, a).await?;
            let head = pivot::project_head(db, ctx, id).await?;
            let key = head["key"].as_str().unwrap_or("").to_owned();
            if !need(a, "confirm")?.eq_ignore_ascii_case(&key) {
                return Err(Error::BadRequest(format!(
                    "confirm must be the project's key, {key}"
                )));
            }
            if !["spark", "abandoned", "retired"].contains(&head["stage"].as_str().unwrap_or("")) {
                return Err(Error::BadRequest(format!(
                    "{key} is {}; only a spark, abandoned or retired project can be deleted (see project_stage)",
                    head["stage"].as_str().unwrap_or("active")
                )));
            }
            pivot::delete_project(db, ctx, id).await?;
            Ok(json!({ "deleted": key, "name": head["name"], "tasks": head["tasks"] }))
        }
        "unlink" => {
            let id = task_of(app, call, a).await?;
            pivot::delete_ref(db, ctx, id, need(a, "url")?).await?;
            Ok(json!({ "ok": true }))
        }
        "place_remove" => {
            let id = project_of(app, call, a).await?;
            pivot::remove_place(db, ctx, id, need(a, "location")?, arg(a, "device")).await
        }
        "artifact_remove" => {
            let id = project_of(app, call, a).await?;
            pivot::remove_artifact(db, ctx, id, need(a, "artifact")?).await?;
            Ok(json!({ "ok": true }))
        }
        "standup" => {
            crate::github::catch_up(app, ctx.ws).await;
            let mut s = pivot::standup(db, ctx, arg(a, "day")).await?;
            s["human"] = repo::how_i_work(db, ctx).await?;
            Ok(s)
        }
        "projects" => {
            let stages: Vec<&str> = a["stage"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            pivot::project_list(db, ctx, &stages).await
        }
        "changes" => {
            let project = match arg(a, "project") {
                Some(p) => Some(pivot::resolve_project(db, ctx, p).await?),
                None => None,
            };
            let limit = a["limit"].as_i64().unwrap_or(50).clamp(1, 200);
            let mut f = changes::Filter {
                project,
                since: arg(a, "since"),
                until: arg(a, "until"),
                by: arg(a, "by"),
                kind: arg(a, "kind"),
                ..Default::default()
            };
            if let Some(b) = arg(a, "before") {
                f.before = Some(
                    b.parse()
                        .map_err(|_| Error::BadRequest("before must be a next value".into()))?,
                );
            }
            let Some(t) = arg(a, "task") else {
                f.since = f.since.or(Some("7d"));
                return changes::digest(db, ctx, &f, limit as usize).await;
            };
            f.issue = Some(match pivot::resolve_issue(db, ctx, t).await {
                Ok(id) => id,
                Err(e) => changes::deleted_issue(db, ctx, t).await.map_err(|_| e)?,
            });
            changes::list(db, ctx, &f, limit, 1000).await
        }
        "merge_projects" => {
            let from = pivot::resolve_project(db, ctx, need(a, "from")?).await?;
            let into = pivot::resolve_project(db, ctx, need(a, "into")?).await?;
            pivot::merge_projects(db, ctx, from, into).await
        }
        "wrap_up" => {
            let summary = need(a, "summary")?;
            let ended = match call.session {
                Some(id) => {
                    Some(pivot::end_session(db, ctx, id, summary, a["costUsd"].as_f64()).await?)
                }
                None => None,
            };
            let plan = match a.get("planTomorrow").and_then(Value::as_array) {
                Some(items) => {
                    let items = resolve_plan(app, call, items).await?;
                    let tomorrow = tomorrow(app, call).await?;
                    Some(pivot::set_day_plan(db, ctx, Some(&tomorrow), &items).await?)
                }
                None => None,
            };
            Ok(json!({ "session": ended, "tomorrow": plan }))
        }
        _ => Err(Error::BadRequest(format!("unknown tool {name}"))),
    }
}

/// A session, as the human would recognise it: "Claude Code (on MacBook, branch feat/x)".
fn who(held: &Value) -> String {
    let text = |k: &str| held[k].as_str().filter(|v| !v.is_empty());
    let name = text("agent").unwrap_or("Another agent");
    let mut on = Vec::new();
    for (word, k) in [("on", "device"), ("branch", "branch")] {
        if let Some(v) = text(k) {
            on.push(format!("{word} {v}"));
        }
    }
    match on.is_empty() {
        true => name.to_owned(),
        false => format!("{name} ({})", on.join(", ")),
    }
}

/// Why `start` refused: another open session holds the task.
fn taken(held: &Value) -> String {
    format!(
        "{} has this task in a session that is still open; its last activity on it was at {}. Not started. Ask the human; only if they say so, call start again with takeOver true.",
        who(held),
        held["lastActivity"].as_str().unwrap_or("an unknown time")
    )
}

/// `["text", ...]` to Done-when checks, keeping evidence where the text is unchanged.
fn checks(new: Option<&Value>, old: &Value) -> Value {
    let old = old.as_array().cloned().unwrap_or_default();
    let list: Vec<Value> = new
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|t| t.as_str().map(str::trim).filter(|t| !t.is_empty()))
        .map(|t| {
            let ev = old
                .iter()
                .find(|c| c["text"].as_str() == Some(t))
                .map(|c| c["evidence"].clone())
                .unwrap_or(Value::Null);
            json!({ "text": t, "evidence": ev })
        })
        .collect();
    Value::Array(list)
}

/// A list of non-empty strings, or an error: a list sent in another shape must not be dropped silently.
fn strings<'a>(args: &'a Value, k: &str) -> db::Result<Vec<&'a str>> {
    let wrong = || Error::BadRequest(format!("{k} must be a list of strings"));
    match &args[k] {
        Value::Null => Ok(vec![]),
        Value::Array(xs) => xs
            .iter()
            .map(|x| {
                x.as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(wrong)
            })
            .collect(),
        _ => Err(wrong()),
    }
}

fn guess_kind(url: &str) -> &'static str {
    if url.contains("/pull/") || url.contains("/merge_requests/") {
        "pr"
    } else if url.contains("/commit/")
        || (url.len() >= 7 && url.len() <= 40 && url.chars().all(|c| c.is_ascii_hexdigit()))
    {
        "commit"
    } else if url.contains("/tree/") {
        "branch"
    } else {
        "url"
    }
}

async fn resolve_plan(app: &App, call: &Call, items: &[Value]) -> db::Result<Value> {
    let mut out = Vec::new();
    for it in items {
        let key = it["task"]
            .as_str()
            .ok_or_else(|| Error::BadRequest("each item needs a task".into()))?;
        let id = pivot::resolve_issue(&app.db, call.ctx, key).await?;
        out.push(json!({ "issueId": id, "slot": it["slot"].as_str().unwrap_or("must") }));
    }
    Ok(Value::Array(out))
}

async fn tomorrow(app: &App, call: &Call) -> db::Result<String> {
    let today = pivot::day_plan(&app.db, call.ctx, None).await?;
    let day = today["day"].as_str().unwrap_or("");
    let d = day
        .split('-')
        .map(|x| x.parse::<i64>().unwrap_or(0))
        .collect::<Vec<_>>();
    if d.len() != 3 {
        return Err(Error::Other("bad day".into()));
    }
    Ok(next_day(d[0], d[1], d[2]))
}

/// The calendar day after y-m-d (proleptic Gregorian).
fn next_day(y: i64, m: i64, d: i64) -> String {
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    let (mut y, mut m, mut d) = (y, m, d + 1);
    if d > days[(m - 1) as usize] {
        d = 1;
        m += 1;
        if m > 12 {
            m = 1;
            y += 1;
        }
    }
    format!("{y:04}-{m:02}-{d:02}")
}

// ---------- Resources ----------

fn templates() -> Vec<Value> {
    vec![
        json!({ "uriTemplate": "pivot://project/{key}/brief", "name": "project-brief", "title": "Project brief",
            "description": "What the project is, its stage, rules, places, milestones, tracks and next work", "mimeType": "application/json" }),
        json!({ "uriTemplate": "pivot://project/{key}/rules", "name": "project-rules", "title": "Project rules",
            "description": "Standing instructions every agent follows", "mimeType": "text/markdown" }),
        json!({ "uriTemplate": "pivot://project/{key}/places", "name": "project-places", "title": "Project places",
            "description": "Where the project's work lives", "mimeType": "application/json" }),
    ]
}

async fn resources_list(app: &App, call: &Call) -> db::Result<Value> {
    let mut list = vec![
        json!({ "uri": "pivot://today", "name": "today", "title": "Today", "mimeType": "application/json",
            "description": "Today's plan: Must and Stretch, with carry-over counts" }),
        json!({ "uri": "pivot://needs-you", "name": "needs-you", "title": "Needs you", "mimeType": "application/json",
            "description": "Steps waiting on the human, grouped by where they happen" }),
    ];
    let projects =
        pivot::project_list(&app.db, call.ctx, &["exploring", "building", "shipped"]).await?;
    for p in projects.as_array().into_iter().flatten() {
        let key = p["key"].as_str().unwrap_or("");
        list.push(json!({ "uri": format!("pivot://project/{key}/brief"), "name": format!("{key}-brief"),
            "title": format!("{} brief", p["name"].as_str().unwrap_or(key)), "mimeType": "application/json" }));
    }
    Ok(json!({ "resources": list }))
}

async fn resources_read(app: &App, call: &Call, params: &Value) -> db::Result<Value> {
    let uri = params["uri"].as_str().unwrap_or("");
    let (mime, text) = match uri {
        "pivot://today" => (
            "application/json",
            pivot::day_plan(&app.db, call.ctx, None).await?.to_string(),
        ),
        "pivot://needs-you" => {
            let h = pivot::home(&app.db, call.ctx, None).await?;
            ("application/json", h["needsYou"].to_string())
        }
        _ => {
            let rest = uri
                .strip_prefix("pivot://project/")
                .ok_or_else(|| Error::BadRequest(format!("unknown resource {uri}")))?;
            let (key, what) = rest
                .split_once('/')
                .ok_or_else(|| Error::BadRequest(format!("unknown resource {uri}")))?;
            let id = pivot::resolve_project(&app.db, call.ctx, key).await?;
            let b = pivot::brief(&app.db, call.ctx, id).await?;
            match what {
                "brief" => ("application/json", b.to_string()),
                "rules" => (
                    "text/markdown",
                    b["project"]["rules"].as_str().unwrap_or("").to_owned(),
                ),
                "places" => ("application/json", b["places"].to_string()),
                _ => return Err(Error::BadRequest(format!("unknown resource {uri}"))),
            }
        }
    };
    Ok(json!({ "contents": [{ "uri": uri, "mimeType": mime, "text": text }] }))
}

// ---------- Prompts ----------

fn prompts() -> Vec<Value> {
    vec![
        json!({ "name": "standup", "title": "Daily standup",
            "description": "Review what needs me, today's plan, and recommend keep, pause or abandon for idle projects" }),
        json!({ "name": "plan-my-day", "title": "Plan my day",
            "description": "Propose Must and Stretch items for today from ready work and carry-overs" }),
        json!({ "name": "wrap-up", "title": "Wrap up",
            "description": "Log the session, record artifacts, and propose tomorrow's plan" }),
        json!({ "name": "triage-ideas", "title": "Triage ideas",
            "description": "Go through Spark projects: explore, fold into a project, or bin" }),
        json!({ "name": "revive-project", "title": "Revive a project",
            "description": "Catch up on a paused or abandoned project before reviving it",
            "arguments": [{ "name": "project", "description": "Project key or name", "required": true }] }),
    ]
}

fn prompt_get(params: &Value) -> db::Result<Value> {
    let name = params["name"].as_str().unwrap_or("");
    let text = match name {
        "standup" => "Run my daily standup. Call `standup`, then tell me in a few lines: what needs me (the step, grouped by where), today's Must items (say which were carried and for how long), Doing tasks quiet for 3 days or more, PRs that wait for me (`reviews`, saying which have failed checks), Doing tasks whose linked PRs have all merged (from `prStatus`, else check with your GitHub access; propose Verify), each milestone in the recommendations (what is left, and whether to move its date, cut scope or close it), and for each project in them, how long it has been idle against its window, and whether you recommend keep going, pause or abandon and why. Ask me to confirm before changing any project's stage or milestone.".to_owned(),
        "plan-my-day" => "Plan my day. Call `plan_day` to see today's plan and carry-overs, and `whats_next` for ready work. Propose at most 3 Must and 3 Stretch items, carried items first unless they should be dropped, then save it with `plan_day` once I agree.".to_owned(),
        "wrap-up" => "Wrap up this session. For each task you touched: `log` what you did, found and what is next; `link` PRs and commits; record outputs with `artifact`; hand anything only I can do to `needs_you` with where it happens. Then call `wrap_up` with a two-line summary, the session cost if you know it, and a proposed plan for tomorrow.".to_owned(),
        "triage-ideas" => "Triage my ideas. Call `projects` with stage spark and ask me about each one: start exploring (`project_stage` exploring), fold into another project (`merge_projects`), or let it go (`project_stage` abandoned with a one-line reason).".to_owned(),
        "revive-project" => {
            let p = params["arguments"]["project"].as_str().unwrap_or("the project");
            format!("I want to revive {p}. Read its brief (`checkin` with project set), its open tasks (`search`) and recent artifacts, then give me a catch-up: what it is, where it stopped and why, what is still open, and the first three tasks to pick up. Ask before moving it back to Building with `project_stage`.")
        }
        _ => return Err(Error::BadRequest(format!("unknown prompt {name}"))),
    };
    Ok(json!({ "messages": [{ "role": "user", "content": { "type": "text", "text": text } }] }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_days() {
        assert_eq!(next_day(2026, 12, 31), "2027-01-01");
        assert_eq!(next_day(2028, 2, 28), "2028-02-29");
        assert_eq!(next_day(2026, 2, 28), "2026-03-01");
    }

    #[test]
    fn checks_keep_evidence() {
        let old = json!([{ "text": "a", "evidence": "x" }, { "text": "b", "evidence": null }]);
        let new = checks(Some(&json!(["a", "c"])), &old);
        assert_eq!(
            new,
            json!([{ "text": "a", "evidence": "x" }, { "text": "c", "evidence": null }])
        );
    }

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
