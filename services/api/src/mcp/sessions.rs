//! Tools for an agent session: check in, wrap up.
use super::*;

pub fn checkin_tool() -> Value {
    tool(
        "checkin",
        "Check in",
        "Start of every session. Finds the project for this repo (by git remote, then path) and returns its brief, rules, places, where the last session stopped (lastSession), how the human likes to work, what needs them, what they answered, the Doing tasks with their next step, quiet days and PRs, and the next ready tasks that nothing blocks. With GitHub connected, prStatus says how each PR stands (state, checks, unresolved review threads) and reviews lists open PRs that wait for the human.",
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
    )
}

pub async fn checkin(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let found = match arg(a, "project") {
        Some(p) => Some(pivot::resolve_project(db, ctx, p).await?),
        None => {
            pivot::find_project(db, ctx, arg(a, "remote"), arg(a, "path"), arg(a, "device")).await?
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

pub fn wrap_up_tool() -> Value {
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
    )
}

pub async fn wrap_up(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let summary = need(a, "summary")?;
    let ended = match call.session {
        Some(id) => Some(pivot::end_session(db, ctx, id, summary, a["costUsd"].as_f64()).await?),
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
