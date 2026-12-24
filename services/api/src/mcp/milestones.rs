//! Tools for milestones.
use super::*;

pub fn milestone_add_tool() -> Value {
    tool(
        "milestone_add",
        "Add milestone",
        "Add a milestone: an outcome a project is heading for, such as a version or a launch. Give it a date only when the human has a real one.",
        json!({
            "project": project_arg(),
            "name": s("e.g. 1.4.0"),
            "description": s("What done looks like, in a sentence"),
            "due": s("YYYY-MM-DD"),
        }),
        &["project", "name"],
        false,
    )
}

pub async fn milestone_add(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let id = project_of(app, call, a).await?;
    let mut b = json!({ "projectId": id, "name": need(a, "name")? });
    for k in ["due", "description"] {
        if let Some(v) = arg(a, k) {
            b[k] = json!(v);
        }
    }
    match pivot::create_milestone(db, ctx, &b).await {
        Err(Error::Conflict(_)) => Err(Error::Conflict(
            "the project already has a milestone with that name; change it with milestone_update"
                .into(),
        )),
        r => r,
    }
}

pub fn milestone_update_tool() -> Value {
    tool(
        "milestone_update",
        "Update milestone",
        "Change a milestone's name, date or what done looks like, or close it: done (reached) or dropped. Moving a date or closing one is the human's call: ask first, and ask where each open task goes (another milestone, or Later) and move them with update. Closing returns the openTasks still in it and the artifacts filed under it.",
        json!({
            "project": project_arg(),
            "milestone": s("Its name now"),
            "name": s("New name"),
            "description": s("What done looks like, in a sentence; empty to clear"),
            "due": s("YYYY-MM-DD; empty to clear"),
            "state": { "type": "string", "enum": ["open", "done", "dropped"] },
        }),
        &["project", "milestone"],
        false,
    )
}

pub async fn milestone_update(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

/// A milestone by name, or an error that lists the ones there are.
pub async fn known_milestone(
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
pub fn noting_milestone(mut out: Value, made: Option<&str>) -> Value {
    if let Some(m) = made {
        out["newMilestone"] = json!(m.trim());
    }
    out
}
