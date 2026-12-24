//! The tool that answers what changed.
use super::*;

pub fn changes_tool() -> Value {
    tool(
        "changes",
        "What changed",
        "What changed since a moment, on one project or all. sessions: what each agent session did, task by task, with its summary, unfinished ones too (state running or stopped). tasks: the net effect on each task. other: project, track, milestone, place, artifact and token changes. waits: what was or is in Needs you, since when and until when. With task, that task's full history, newest first. Answers \"what did each session do since Monday?\", \"what waits for me?\" and \"who changed this?\".",
        json!({
            "project": project_arg(),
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
    )
}

pub async fn changes(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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
