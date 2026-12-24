//! Tools for projects and their tracks.
use super::*;

pub fn project_stage_tool() -> Value {
    tool(
        "project_stage",
        "Change project stage",
        "Move a project through its lifecycle: spark, exploring, building, shipped, paused (needs wakeOn or a note), abandoned (needs a note), retired.",
        json!({
            "project": project_arg(),
            "stage": { "type": "string", "enum": pivot::STAGES },
            "note": s("Why, or what it waits for"),
            "wakeOn": s("YYYY-MM-DD, for paused"),
        }),
        &["project", "stage"],
        false,
    )
}

pub async fn project_stage(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn project_update_tool() -> Value {
    tool(
        "project_update",
        "Update project",
        "Edit a project's name, two-character badge, badge colour, brief, rules or idle window (days before the standup flags it).",
        json!({
            "project": project_arg(),
            "name": s("Name"),
            "short": s("Two-character badge, unique: a letter, then a letter or digit"),
            "color": s("Badge colour, #rrggbb"),
            "brief": s("Markdown brief"),
            "rules": s("Standing instructions for agents"),
            "idleDays": { "type": "integer", "minimum": 1, "maximum": 365 },
        }),
        &["project"],
        false,
    )
}

pub async fn project_update(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn track_add_tool() -> Value {
    tool(
        "track_add",
        "Add track",
        "Add a track (a line of attack) to a project.",
        json!({ "project": project_arg(), "name": s("Name"), "description": s("Markdown") }),
        &["project", "name"],
        false,
    )
}

pub async fn track_add(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let id = project_of(app, call, a).await?;
    pivot::create_track(
        db,
        ctx,
        &json!({ "projectId": id, "name": need(a, "name")?,
                "description": arg(a, "description").unwrap_or("") }),
    )
    .await
}

pub fn projects_tool() -> Value {
    tool(
        "projects",
        "Projects",
        "List projects, newest activity first, optionally only some stages.",
        json!({ "stage": { "type": "array", "items": { "type": "string", "enum": pivot::STAGES } } }),
        &[],
        true,
    )
}

pub async fn projects(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let stages: Vec<&str> = a["stage"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    pivot::project_list(db, ctx, &stages).await
}

pub fn merge_projects_tool() -> Value {
    tool(
        "merge_projects",
        "Merge projects",
        "Fold one project into another; its loose tasks become a track named after it.",
        json!({ "from": project_arg(), "into": project_arg() }),
        &["from", "into"],
        false,
    )
}

pub async fn merge_projects(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let from = pivot::resolve_project(db, ctx, need(a, "from")?).await?;
    let into = pivot::resolve_project(db, ctx, need(a, "into")?).await?;
    pivot::merge_projects(db, ctx, from, into).await
}

pub fn delete_project_tool() -> Value {
    destructive(
        "delete_project",
        "Delete project",
        "Delete a project and everything in it, for good. Only a spark, abandoned or retired project. Ask the human first; to set one aside use project_stage.",
        json!({ "project": project_arg(), "confirm": s("The project's key again, to confirm") }),
        &["project", "confirm"],
    )
}

pub async fn delete_project(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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
