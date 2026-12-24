//! Tools for where a project's work lives.
use super::*;

pub fn place_add_tool() -> Value {
    tool(
        "place_add",
        "Add place",
        "Record where a project's work lives: a local folder (with this device's path), a git remote, a synced folder (iCloud, OneDrive), cloud storage, a live site or a web app.",
        json!({
            "project": project_arg(),
            "kind": { "type": "string", "enum": ["local", "git", "synced", "cloud", "site", "app", "other"] },
            "location": s("Path, URL or remote"),
            "description": s("One line: what lives there"),
            "device": s("Device name, for local and synced places"),
            "path": s("Path on that device"),
        }),
        &["project", "kind", "location"],
        false,
    )
}

pub async fn place_add(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn where_is_tool() -> Value {
    tool(
        "where",
        "Where",
        "A project's places, with this device's path where known.",
        json!({ "project": project_arg(), "device": s("This machine's name") }),
        &["project"],
        true,
    )
}

pub async fn where_is(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn place_remove_tool() -> Value {
    destructive(
        "place_remove",
        "Remove place",
        "Forget a place: give its location. With device, forget only that device's path.",
        json!({ "project": project_arg(), "location": s("Path, URL or remote"), "device": s("Only this device's path") }),
        &["project", "location"],
    )
}

pub async fn place_remove(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let id = project_of(app, call, a).await?;
    pivot::remove_place(db, ctx, id, need(a, "location")?, arg(a, "device")).await
}
