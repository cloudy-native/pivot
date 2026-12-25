//! Tools for one task at a time, and search.
use super::*;

pub fn capture_tool() -> Value {
    tool(
        "capture",
        "Capture",
        "Create a task or bug from one sentence, or capture an idea as a new Spark project (kind spark). New tasks go to the top of their project's list.",
        json!({
            "text": s("One line: the task title, or the idea"),
            "kind": { "type": "string", "enum": ["task", "bug", "spark"] },
            "project": project_arg(),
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
    )
}

pub async fn capture(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let text = need(a, "text")?;
    let kind = arg(a, "kind").unwrap_or("task");
    let mut refs = Vec::new();
    for url in strings(a, "links")? {
        refs.push(json!({ "kind": guess_kind(url), "url": url, "sessionId": call.session }));
    }
    let mut blockers = Vec::new();
    for key in strings(a, "blockedBy")? {
        blockers.push(pivot::resolve_issue(db, ctx, key).await?);
    }
    if kind == "spark" {
        if arg(a, "priority").is_some() || !refs.is_empty() || !blockers.is_empty() {
            return Err(Error::BadRequest(
                "a spark has no priority, links or blockers; put them on a task in it".into(),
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

pub fn get_tool() -> Value {
    tool(
        "get",
        "Get task",
        "A task with its description, Done-when checks, notes and work log, references, blocks, builds it waits for and artifacts.",
        json!({ "task": task_arg() }),
        &["task"],
        true,
    )
}

pub async fn get(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let id = task_of(app, call, a).await?;
    pivot::issue_detail(db, ctx, id).await
}

pub fn start_tool() -> Value {
    tool(
        "start",
        "Start task",
        "Move a task to Doing and claim it for this session. Returns the human's answer if they gave one. If another agent's session holds it, this fails and says who: ask the human, and only if they say so call start again with takeOver true. A claim lapses when its session wraps up or does nothing on the task for an hour.",
        json!({ "task": task_arg(), "takeOver": { "type": "boolean", "description": "Take the task from the session that holds it, because the human said to" } }),
        &["task"],
        false,
    )
}

pub async fn start(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn log_tool() -> Value {
    tool(
        "log",
        "Log work",
        "Add a work-log entry: what you did, what you found, what is next.",
        json!({ "task": task_arg(), "did": s("What you did"), "found": s("What you found"), "next": s("What comes next") }),
        &["task"],
        false,
    )
}

pub async fn log(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn link_tool() -> Value {
    tool(
        "link",
        "Link",
        "Attach a pull request, commit, branch, doc or deploy to a task.",
        json!({
            "task": task_arg(),
            "kind": { "type": "string", "enum": ["pr", "commit", "branch", "doc", "deploy", "url"] },
            "url": s("URL (or commit hash)"),
            "title": s("Short title"),
        }),
        &["task", "url"],
        false,
    )
}

pub async fn link(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn needs_you_tool() -> Value {
    tool(
        "needs_you",
        "Needs you",
        "Hand a step to the human: name the step and where it happens (a device, an account, or Decide). They see the step's text, so make it enough to act on. For a decision, offer 2 to 4 choices: they answer with one click.",
        json!({
            "task": task_arg(),
            "step": s("What the human must do, or the question to decide"),
            "where": s("Where: Windows laptop, Mac, App Store console, Decide..."),
            "choices": { "type": "array", "items": { "type": "string" }, "minItems": 2, "maxItems": 4, "description": "For a decision: short answers to pick from" },
        }),
        &["task", "step", "where"],
        false,
    )
}

pub async fn needs_you(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn answer_tool() -> Value {
    tool(
        "answer",
        "Answer a step",
        "Record what the human told you about a step in Needs you: that it is done, or what they decided. The task goes back to Ready and the next session sees the answer. Only with their own words, never your guess.",
        json!({ "task": task_arg(), "answer": s("What they said, e.g. Done, version 1.4.2 (never a secret)") }),
        &["task", "answer"],
        false,
    )
}

pub async fn answer(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn verify_tool() -> Value {
    tool(
        "verify",
        "Verify",
        "Work is done: record evidence for Done-when checks (by number from 1, or by text) and move the task to Verify. Closes it as Done when every check has evidence and close is true.",
        json!({
            "task": task_arg(),
            "evidence": { "type": "array", "items": { "type": "object", "properties": {
                "check": s("Check number (1-based) or its text"), "evidence": s("Link, test run or note") }, "required": ["check", "evidence"] } },
            "close": { "type": "boolean" },
        }),
        &["task"],
        false,
    )
}

pub async fn verify(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn done_tool() -> Value {
    tool(
        "done",
        "Done",
        "Close a task. Each Done-when check should have evidence (see verify); closing without it returns a warning to pass on, unless you give a resolution saying why.",
        json!({ "task": task_arg(), "resolution": s("Why it is closed with unmet checks") }),
        &["task"],
        false,
    )
}

pub async fn done(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let id = task_of(app, call, a).await?;
    let mut p = json!({ "status": "done" });
    if let Some(r) = arg(a, "resolution") {
        p["resolution"] = json!(r);
    }
    patch(app, call, id, p).await
}

pub fn drop_task_tool() -> Value {
    tool(
        "drop",
        "Drop",
        "Won't do: give a reason, or the task that supersedes it.",
        json!({ "task": task_arg(), "reason": s("Why"), "supersededBy": s("Task key that replaces it") }),
        &["task"],
        false,
    )
}

pub async fn drop_task(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let id = task_of(app, call, a).await?;
    let mut p = json!({ "status": "dropped", "resolution": arg(a, "reason").unwrap_or("") });
    if let Some(s) = arg(a, "supersededBy") {
        p["supersededBy"] = json!(pivot::resolve_issue(db, ctx, s).await?);
    }
    patch(app, call, id, p).await
}

pub fn update_tool() -> Value {
    tool(
        "update",
        "Update task",
        "Change a task's title, description, priority, track, milestone, Done-when checks or status (later, ready, doing), or move it in the ranking (before or after another task).",
        json!({
            "task": task_arg(),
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
    )
}

pub async fn update(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn block_tool() -> Value {
    tool(
        "block",
        "Block",
        "Record that one task blocks another (or clear it with on: false).",
        json!({ "task": task_arg(), "blocks": s("Task it blocks"), "on": { "type": "boolean" } }),
        &["task", "blocks"],
        false,
    )
}

pub async fn block(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let id = task_of(app, call, a).await?;
    let to = pivot::resolve_issue(db, ctx, need(a, "blocks")?).await?;
    pivot::set_block(db, ctx, id, to, a["on"] != false).await?;
    Ok(json!({ "ok": true }))
}

pub fn search_tool() -> Value {
    tool(
        "search",
        "Search",
        "Find tasks by key, or by words in the title, description, labels, notes or work log, optionally in one project, one milestone and some statuses. total counts every match; items holds the first ones.",
        json!({
            "limit": { "type": "integer", "minimum": 1, "maximum": 50, "description": "Default 20" },
            "text": s("Words or a key"),
            "project": project_arg(),
            "milestone": s("Milestone name: only its tasks"),
            "status": { "type": "array", "items": { "type": "string", "enum": pivot::STATUSES } },
        }),
        &[],
        true,
    )
}

pub async fn search(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn delete_task_tool() -> Value {
    destructive(
        "delete_task",
        "Delete task",
        "Delete a task for good, with its log, links and plan entries. Only for mistakes and test items: to close real work use done or drop. Ask the human first.",
        json!({ "task": task_arg(), "confirm": s("The task's key again, to confirm") }),
        &["task", "confirm"],
    )
}

pub async fn delete_task(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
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

pub fn unlink_tool() -> Value {
    destructive(
        "unlink",
        "Remove link",
        "Remove a link (PR, commit, doc...) from a task by its URL.",
        json!({ "task": task_arg(), "url": s("The linked URL") }),
        &["task", "url"],
    )
}

pub async fn unlink(app: &App, call: &Call, a: &Value) -> db::Result<Value> {
    let db = &app.db;
    let ctx = call.ctx;
    let id = task_of(app, call, a).await?;
    pivot::delete_ref(db, ctx, id, need(a, "url")?).await?;
    Ok(json!({ "ok": true }))
}

/// The compact view of a task that tools return after a change.
pub fn short(i: &Value) -> Value {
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

pub async fn patch(app: &App, call: &Call, id: Uuid, patch: Value) -> db::Result<Value> {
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
pub fn unmet_checks(issue: &Value) -> Vec<String> {
    issue["doneWhen"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| c["evidence"].as_str().is_none_or(|e| e.trim().is_empty()))
        .filter_map(|c| c["text"].as_str().map(str::to_owned))
        .collect()
}

/// A session, as the human would recognise it: "Claude Code (on MacBook, branch feat/x)".
pub fn who(held: &Value) -> String {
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
pub fn taken(held: &Value) -> String {
    format!(
        "{} has this task in a session that is still open; its last activity on it was at {}. Not started. Ask the human; only if they say so, call start again with takeOver true.",
        who(held),
        held["lastActivity"].as_str().unwrap_or("an unknown time")
    )
}

/// `["text", ...]` to Done-when checks, keeping evidence where the text is unchanged.
pub fn checks(new: Option<&Value>, old: &Value) -> Value {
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
pub fn strings<'a>(args: &'a Value, k: &str) -> db::Result<Vec<&'a str>> {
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

pub fn guess_kind(url: &str) -> &'static str {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_keep_evidence() {
        let old = json!([{ "text": "a", "evidence": "x" }, { "text": "b", "evidence": null }]);
        let new = checks(Some(&json!(["a", "c"])), &old);
        assert_eq!(
            new,
            json!([{ "text": "a", "evidence": "x" }, { "text": "c", "evidence": null }])
        );
    }
}
