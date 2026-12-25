//! Tools for the day: what's next, today's plan, the standup.
use super::*;

pub fn whats_next_tool() -> Value {
    tool(
        "whats_next",
        "What's next",
        "Ready tasks, ranked: today's plan first, then high priority, then those whose milestone is late or due within 7 days, then rank. Each names its open milestone and when that is due. One project or all active ones. Tasks blocked by another task or a build are left out; blocked counts them.",
        json!({ "project": project_arg(), "limit": { "type": "integer", "minimum": 1, "maximum": 50 } }),
        &[],
        true,
    )
}

pub async fn whats_next(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let project = match arg(a, "project") {
        Some(p) => Some(pivot::resolve_project(db, ctx, p).await?),
        None => None,
    };
    let limit = a["limit"].as_i64().unwrap_or(10);
    pivot::whats_next(db, ctx, project, limit).await
}

pub fn plan_day_tool() -> Value {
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
    )
}

pub async fn plan_day(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let day = arg(a, "day");
    match a.get("items").and_then(Value::as_array) {
        None => pivot::day_plan(db, ctx, day).await,
        Some(items) => {
            let items = resolve_plan(app, call, items).await?;
            pivot::set_day_plan(db, ctx, day, &items).await
        }
    }
}

pub fn standup_tool() -> Value {
    tool(
        "standup",
        "Standup",
        "The daily standup: how the human likes to work, what needs them, today's plan, the Doing tasks with their quiet days and PRs, active projects (checkin has their briefs), their open milestones with progress, and a recommendation for each milestone that is late, due within a week or finished but still open, and each project idle past its own window or due to wake. With GitHub connected, prStatus says how each PR stands (state, checks, unresolved review threads) and reviews lists open PRs that wait for the human.",
        json!({ "day": s("YYYY-MM-DD") }),
        &[],
        true,
    )
}

pub async fn standup(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    crate::github::catch_up(app, ctx.ws).await;
    let mut s = pivot::standup(db, ctx, arg(a, "day")).await?;
    s["human"] = repo::how_i_work(db, ctx).await?;
    Ok(s)
}

pub async fn resolve_plan(app: &App, call: &Call, items: &[Value]) -> db::Result<Value> {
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

pub async fn tomorrow(app: &App, call: &Call) -> db::Result<String> {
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
pub fn next_day(y: i64, m: i64, d: i64) -> String {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_days() {
        assert_eq!(next_day(2026, 12, 31), "2027-01-01");
        assert_eq!(next_day(2028, 2, 28), "2028-02-29");
        assert_eq!(next_day(2026, 2, 28), "2026-03-01");
    }
}
