//! The history: what changed, when, and who did it, and a workspace's data to
//! take away. Triggers write the history (0013_changes.sql); this reads it.

use crate::{Db, Error, Result, Tx, backup::too_big, finish, json, p, repo::Ctx, sessions};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use uuid::Uuid;

/// Keep the rest of this transaction out of the history.
pub(crate) async fn pause(tx: &mut dyn Tx) -> Result<()> {
    tx.query("SELECT set_config('app.history', 'off', true)", &[])
        .await?;
    Ok(())
}

/// Back into the history, after `pause`.
pub(crate) async fn resume(tx: &mut dyn Tx) -> Result<()> {
    tx.query("SELECT set_config('app.history', 'on', true)", &[])
        .await?;
    Ok(())
}

/// The one entry an import leaves, in the transaction that finishes it.
pub async fn imported(tx: &mut dyn Tx, me: Uuid, job: Uuid, title: &str) -> Result<()> {
    tx.exec(
        "INSERT INTO changes (member_id, via, kind, action, item_id, title)
         VALUES (CAST(:me AS uuid), 'import', 'import', 'imported', CAST(:job AS uuid), :title)",
        &[("me", p(me)), ("job", p(job)), ("title", p(title))],
    )
    .await?;
    Ok(())
}

/// Which changes to read.
#[derive(Debug, Clone, Default)]
pub struct Filter<'a> {
    pub project: Option<Uuid>,
    pub issue: Option<Uuid>,
    /// As people say it: see `history_time` in 0013_changes.sql.
    pub since: Option<&'a str>,
    pub until: Option<&'a str>,
    /// The id of the last change (or session) already read: older ones only.
    pub before: Option<Uuid>,
    /// "human", "agents", or an agent's name.
    pub by: Option<&'a str>,
    /// One of `KINDS`.
    pub kind: Option<&'a str>,
}

/// Kinds of change people ask for: see `change_is` in 0015_sessions.sql.
pub const KINDS: &[&str] = &[
    "finished",
    "needs_you",
    "waiting",
    "deletes",
    "builds",
    "rules",
    "log",
    "links",
    "stopped",
];

impl Filter<'_> {
    pub(crate) fn check(&self) -> Result<()> {
        match self.kind {
            Some(k) if !KINDS.contains(&k) => Err(Error::BadRequest(format!(
                "no kind {k}; use one of {}",
                KINDS.join(", ")
            ))),
            _ => Ok(()),
        }
    }

    /// The parameters of `RANGE` and `MATCH`.
    pub(crate) fn params(&self, ctx: Ctx) -> Vec<(&'static str, Option<String>)> {
        let id = |u: Option<Uuid>| u.map(|u| u.to_string());
        let said = |s: Option<&str>| s.map(|s| s.trim().to_owned());
        vec![
            ("me", p(ctx.me)),
            ("since", said(self.since)),
            ("until", said(self.until)),
            ("project", id(self.project)),
            ("issue", id(self.issue)),
            ("by", said(self.by)),
            ("kind", said(self.kind)),
        ]
    }
}

/// The caller's zone decides when a day starts.
pub(crate) const RANGE: &str = "z AS (SELECT time_zone AS tz, last_looked(m) AS looked, m FROM members m WHERE id = CAST(:me AS uuid)),
  span AS (SELECT CASE WHEN CAST(:since AS text) IS NOT NULL THEN said_time(:since, m, false) END AS since,
    CASE WHEN CAST(:until AS text) IS NOT NULL THEN said_time(:until, m, true) END AS upto, tz, looked FROM z)";

/// The changes `c` in `span` that a filter asks for.
pub(crate) const MATCH: &str =
    "(span.since IS NULL OR c.at >= span.since) AND (span.upto IS NULL OR c.at < span.upto)
  AND (CAST(:issue AS uuid) IS NULL OR c.issue_id = CAST(:issue AS uuid)
    OR (c.kind = 'block' AND c.item_id = CAST(:issue AS uuid)))
  AND (CAST(:project AS uuid) IS NULL OR c.project_id = CAST(:project AS uuid)
    OR c.from_project_id = CAST(:project AS uuid) OR c.kind = 'import')
  AND (CAST(:by AS text) IS NULL OR made_by(c.via, c.agent, CAST(:by AS text)))
  AND (CAST(:kind AS text) IS NULL OR change_is(c, CAST(:kind AS text)))";

/// A change as JSON, with its task's title when the change itself doesn't say it.
pub(crate) const ROW: &str = "change_json(c, CAST(:clip AS integer)) || CASE WHEN c.issue_id IS NULL OR c.kind = 'task' THEN '{}'
  ELSE jsonb_build_object('task', (SELECT i.summary FROM issues i WHERE i.id = c.issue_id)) END";

/// Most entries in one page.
pub const MAX_PAGE: i64 = 200;

/// A page of changes, newest first: `{changes, next, since, until,
/// recordedFrom}`. `next` is the `before` of the page after it, or null.
/// Texts longer than `clip` are cut.
pub async fn list(db: &Db, ctx: Ctx, f: &Filter<'_>, limit: i64, clip: usize) -> Result<Value> {
    f.check()?;
    let mut limit = limit.clamp(1, MAX_PAGE);
    loop {
        match page(db, ctx, f, limit, clip).await {
            Err(e) if limit > 1 && too_big(&e) => limit /= 2,
            r => return r,
        }
    }
}

async fn page(db: &Db, ctx: Ctx, f: &Filter<'_>, limit: i64, clip: usize) -> Result<Value> {
    let sql = format!(
        "WITH {RANGE},
           hit AS (
             SELECT c.id, c.at FROM changes c, span
             WHERE {MATCH}
               AND (CAST(:before AS uuid) IS NULL OR (c.at, c.id) < (SELECT b.at, b.id FROM changes b WHERE b.id = CAST(:before AS uuid)))
             ORDER BY c.at DESC, c.id DESC LIMIT CAST(:limit AS integer) + 1),
           shown AS (SELECT * FROM hit ORDER BY at DESC, id DESC LIMIT CAST(:limit AS integer))
         SELECT CAST(jsonb_build_object(
           'changes', COALESCE((SELECT jsonb_agg({ROW} ORDER BY s.at DESC, s.id DESC)
             FROM shown s JOIN changes c ON c.id = s.id), '[]'),
           'next', CASE WHEN (SELECT count(*) FROM hit) > CAST(:limit AS integer)
             THEN (SELECT id FROM shown ORDER BY at, id LIMIT 1) END,
           'since', (SELECT iso(since) FROM span), 'until', (SELECT iso(upto) FROM span), 'timeZone', (SELECT tz FROM span),
           'lastLooked', (SELECT iso(looked) FROM span),
           'recordedFrom', (SELECT iso(min(at)) FROM changes)) AS text)"
    );
    let mut params = f.params(ctx);
    params.extend([
        ("before", f.before.map(|u| u.to_string())),
        ("limit", p(limit)),
        ("clip", p(clip)),
    ]);
    let mut tx = db.begin_as(ctx).await?;
    let r = tx.query(&sql, &params).await;
    json(finish(tx, r).await?)
}

/// A task by its key when it is gone and only its history is left.
pub async fn deleted_issue(db: &Db, ctx: Ctx, key: &str) -> Result<Uuid> {
    let mut tx = db.begin_as(ctx).await?;
    let r = tx
        .query(
            "SELECT CAST(issue_id AS text) FROM changes WHERE kind = 'task' AND upper(label) = upper(:key)
             ORDER BY at DESC LIMIT 1",
            &[("key", p(key.trim()))],
        )
        .await;
    finish(tx, r)
        .await?
        .and_then(|s| s.parse().ok())
        .ok_or(Error::NotFound)
}

// ---------- What changed ----------

/// Entries a digest reads at most; past that it says it is cut short.
const DIGEST_MAX: usize = 2000;
/// Enough of a text to say what it is about.
const DIGEST_CLIP: usize = 160;

/// Changes read for one session at most; the rest are counted.
const SESSION_MAX: usize = 200;

/// What changed, for an agent to retell: what each session did, the net
/// effect on each task, everything that isn't a task, and what waited for the
/// person. With `before` (a `next` value), only the sessions before that one.
pub async fn digest(db: &Db, ctx: Ctx, f: &Filter<'_>, limit: usize) -> Result<Value> {
    let page = sessions::Page {
        limit: limit as i64,
        changes: SESSION_MAX,
        clip: DIGEST_CLIP,
        only_sessions: true,
        looked: None,
    };
    let by_session = sessions::list(db, ctx, f, page).await?;
    let mut out = if f.before.is_none() {
        everything(db, ctx, f, limit).await?
    } else {
        json!({})
    };
    for k in ["since", "until", "timeZone"] {
        out[k] = by_session[k].clone();
    }
    out["sessions"] = by_session["items"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|s| told_session(s, limit))
        .collect();
    if !by_session["next"].is_null() {
        out["next"] = by_session["next"].clone();
    }
    // What a filter asks for is not about waiting.
    if f.before.is_none() && f.by.is_none() && f.kind.is_none_or(|k| k == "waiting") {
        out["waits"] = by_session["waits"].clone();
    }
    let from = by_session["recordedFrom"].as_str();
    let mut notes = Vec::new();
    // Both are ISO in UTC, so they compare as text.
    if from.is_none_or(|from| out["since"].as_str().is_none_or(|since| since < from)) {
        notes.push(match from {
            Some(from) => format!("History starts at {from}; nothing before that was recorded, only the summaries of sessions."),
            None => "Nothing has been recorded yet.".to_owned(),
        });
    }
    if by_session["lastLooked"].is_null()
        && f.since.is_some_and(|s| s.to_lowercase().contains("looked"))
    {
        notes.push("The human hasn't opened History yet, so this is the last 7 days.".into());
    }
    if !notes.is_empty() {
        out["note"] = json!(notes.join(" "));
    }
    Ok(out)
}

/// The digest without its sessions.
async fn everything(db: &Db, ctx: Ctx, f: &Filter<'_>, limit: usize) -> Result<Value> {
    let mut all = Vec::new();
    let mut f = f.clone();
    let cut = loop {
        let mut page = list(db, ctx, &f, MAX_PAGE, DIGEST_CLIP).await?;
        if let Some(rows) = page["changes"].as_array_mut() {
            all.append(rows);
        }
        match page["next"].as_str().and_then(|s| s.parse().ok()) {
            None => break false,
            Some(_) if all.len() >= DIGEST_MAX => break true,
            next => f.before = next,
        }
    };
    all.reverse();
    let mut out = summarize(&all, limit, false);
    if cut {
        out["truncated"] = json!(format!(
            "Only the latest {DIGEST_MAX} changes are counted; ask for a shorter time or one project."
        ));
    }
    Ok(out)
}

/// A session and what it did.
fn told_session(s: &Value, limit: usize) -> Value {
    let rows = s["changes"].as_array().map_or(&[][..], Vec::as_slice);
    let mut m = Map::new();
    for k in [
        "agent",
        "project",
        "summary",
        "state",
        "costUsd",
        "startedAt",
        "lastAt",
    ] {
        if !s[k].is_null() && s[k] != "" {
            m.insert(k.into(), s[k].clone());
        }
    }
    let did = summarize(rows, limit, true);
    for k in ["tasks", "other"] {
        if did[k].as_array().is_some_and(|a| !a.is_empty()) {
            m.insert(k.into(), did[k].clone());
        }
    }
    let unread = s["total"]
        .as_u64()
        .unwrap_or(0)
        .saturating_sub(rows.len() as u64);
    if unread > 0 {
        m.insert("earlierChanges".into(), json!(unread));
    }
    if !did["notShown"].is_null() {
        m.insert("notShown".into(), did["notShown"].clone());
    }
    Value::Object(m)
}

/// One task's changes, folded together.
#[derive(Default)]
struct Net {
    key: String,
    title: String,
    /// The last of created, deleted and restored that still says something.
    created: bool,
    deleted: bool,
    restored: bool,
    /// Something was added to it in a session, which tells it.
    elsewhere: bool,
    /// field -> (first "from", last "to"), in the order they were touched.
    fields: Vec<(String, Value, Value)>,
    log: Vec<Value>,
    links: Vec<Value>,
    blocks: Vec<Value>,
    builds: Vec<Value>,
    by: Vec<Value>,
    last: Value,
}

/// `rows` oldest first. Lists are cut to `limit`; the totals are not. Log
/// entries, links, blocks and `other` changes made in a session are told there
/// (`in_session`), so that a reply says them once.
fn summarize(rows: &[Value], limit: usize, in_session: bool) -> Value {
    let mut order: Vec<&str> = Vec::new();
    let mut tasks: HashMap<&str, Net> = HashMap::new();
    let (mut other, mut others) = (Vec::new(), 0);
    for c in rows {
        let kind = c["kind"].as_str().unwrap_or("");
        let text = |k: &str| c[k].as_str().unwrap_or("").to_owned();
        let (true, Some(id)) = (
            ["task", "note", "log", "link", "block", "build"].contains(&kind),
            c["issueId"].as_str(),
        ) else {
            others += 1;
            if in_session || c["sessionId"].is_null() {
                other.push(entry(c));
            }
            continue;
        };
        let t = tasks.entry(id).or_insert_with(|| {
            order.push(id);
            Net::default()
        });
        t.key = text("key");
        t.last = c["at"].clone();
        let by = who(c);
        if !t.by.contains(&by) {
            t.by.push(by);
        }
        if t.title.is_empty() {
            t.title = text("task");
        }
        if !in_session && kind != "task" && !c["sessionId"].is_null() {
            t.elsewhere = true;
            continue;
        }
        let gone = c["action"] == "deleted";
        match kind {
            "task" => {
                t.title = text("title");
                match c["action"].as_str() {
                    Some("created") => t.created = true,
                    Some("deleted") => t.deleted = true,
                    Some("restored") => {
                        // Deleted and brought back in this range: nothing happened.
                        t.restored = !t.deleted;
                        t.deleted = false;
                        continue;
                    }
                    _ => {}
                }
                for f in c["fields"].as_array().into_iter().flatten() {
                    let name = f["field"].as_str().unwrap_or("");
                    match t.fields.iter_mut().find(|(n, ..)| n == name) {
                        Some((_, _, to)) => *to = f["to"].clone(),
                        None => {
                            t.fields
                                .push((name.to_owned(), f["from"].clone(), f["to"].clone()))
                        }
                    }
                }
            }
            "note" | "log" if !gone => t
                .log
                .push(json!({ "at": c["at"], "kind": kind, "text": clip(&text("title"), 300) })),
            "link" if !gone => {
                let url = c["fields"][0]["to"].clone();
                t.links.push(if url.is_null() {
                    c["title"].clone()
                } else {
                    url
                });
            }
            "block" => t.blocks.push(json!(format!(
                "{} {}",
                if gone { "no longer blocks" } else { "blocks" },
                text("title")
            ))),
            "build" => t.builds.push(json!(format!(
                "{} {}",
                match c["fields"][0]["to"].as_str() {
                    Some(state) => state,
                    None if gone => "no longer waits for",
                    None => "waits for",
                },
                text("title")
            ))),
            _ => t
                .fields
                .push((format!("{kind} removed"), c["title"].clone(), Value::Null)),
        }
    }

    let mut list = Vec::new();
    let (mut created, mut done, mut deleted) = (0, 0, 0);
    // Most recently touched first.
    let mut nets: Vec<Net> = order.iter().filter_map(|id| tasks.remove(id)).collect();
    nets.sort_by(|a, b| b.last.as_str().cmp(&a.last.as_str()));
    for t in nets {
        // Made and deleted in the range: not worth a line.
        if t.created && t.deleted {
            continue;
        }
        let changed: Vec<_> = t
            .fields
            .iter()
            .filter(|(_, from, to)| from != to || cut(from))
            .collect();
        if changed.is_empty()
            && !(t.created || t.deleted || t.restored || t.elsewhere)
            && t.log.is_empty()
            && t.links.is_empty()
            && t.blocks.is_empty()
            && t.builds.is_empty()
        {
            continue;
        }
        let mut m = Map::new();
        m.insert("key".into(), json!(t.key));
        if !t.title.is_empty() {
            m.insert("title".into(), json!(t.title));
        }
        for (k, on, n) in [
            ("created", t.created, &mut created),
            ("deleted", t.deleted, &mut deleted),
            ("restored", t.restored, &mut 0),
        ] {
            if on {
                m.insert(k.into(), json!(true));
                *n += 1;
            }
        }
        let mut fields = Map::new();
        for (name, from, to) in changed {
            if name == "status" {
                if to == "done" {
                    done += 1;
                }
                m.insert("status".into(), json!({ "from": from, "to": to }));
            } else {
                fields.insert(name.clone(), show(name, from, to));
            }
        }
        if !fields.is_empty() {
            m.insert("changed".into(), Value::Object(fields));
        }
        // The latest entries say where it stands.
        let more = t.log.len().saturating_sub(3);
        for (k, v) in [
            ("log", t.log[more..].to_vec()),
            ("links", t.links),
            ("blocks", t.blocks),
            ("builds", t.builds),
        ] {
            if !v.is_empty() {
                m.insert(k.into(), Value::Array(v));
            }
        }
        if more > 0 {
            m.insert("earlierLogEntries".into(), json!(more));
        }
        m.insert("by".into(), Value::Array(t.by));
        m.insert("lastChange".into(), t.last);
        list.push(Value::Object(m));
    }
    let totals = json!({ "changes": rows.len(), "tasks": list.len(), "created": created, "done": done,
        "deleted": deleted, "other": others });
    other.reverse();
    let hidden = list.len().saturating_sub(limit) + other.len().saturating_sub(limit);
    list.truncate(limit);
    other.truncate(limit);
    let mut out = json!({ "totals": totals, "tasks": list, "other": other });
    if hidden > 0 {
        out["notShown"] = json!(hidden);
    }
    out
}

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() > n {
        s.chars().take(n).chain(['…']).collect()
    } else {
        s.to_owned()
    }
}

/// Was this text cut? Then two that look alike may not be.
fn cut(v: &Value) -> bool {
    v.as_str().is_some_and(|s| s.ends_with('…'))
}

/// A field's change, short: checks as how many have evidence, long text as "edited".
fn show(name: &str, from: &Value, to: &Value) -> Value {
    if name == "doneWhen" {
        let met = |v: &Value| {
            let all = v.as_array().map_or(0, Vec::len);
            let met = v
                .as_array()
                .into_iter()
                .flatten()
                .filter(|c| c["evidence"].as_str().is_some_and(|e| !e.trim().is_empty()))
                .count();
            format!("{met} of {all} checks have evidence")
        };
        return json!({ "from": met(from), "to": met(to) });
    }
    if ["description", "brief", "rules"].contains(&name) {
        return json!("edited");
    }
    json!({ "from": from, "to": to })
}

fn who(c: &Value) -> Value {
    match (c["via"].as_str(), c["agent"].as_str()) {
        (Some("agent"), Some(a)) if !a.is_empty() => json!(a),
        (Some("agent"), _) => json!("an agent"),
        (Some("app"), _) => json!("the human, in the app"),
        (Some(v), _) => json!(v),
        _ => Value::Null,
    }
}

/// A change that isn't about a task, for the digest.
fn entry(c: &Value) -> Value {
    let mut m = json!({ "at": c["at"], "kind": c["kind"], "action": c["action"], "title": c["title"], "by": who(c) });
    if c["key"].as_str().is_some_and(|k| !k.is_empty()) {
        m["key"] = c["key"].clone();
    }
    let fields: Map<String, Value> = c["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|f| {
            let name = f["field"].as_str()?;
            Some((name.to_owned(), show(name, &f["from"], &f["to"])))
        })
        .collect();
    if !fields.is_empty() {
        m["changed"] = Value::Object(fields);
    }
    m
}

// ---------- Export ----------

/// What an export holds: name, JSON of a row `x`, and the project it is in.
/// Never tokens, Jira credentials or anything else a file shouldn't carry.
const PARTS: &[(&str, &str, &str, &str)] = &[
    ("projects", "projects", "project_json(x)", "x.id = pr"),
    ("tracks", "tracks", "track_json(x)", "x.project_id = pr"),
    (
        "milestones",
        "milestones",
        "milestone_json(x)",
        "x.project_id = pr",
    ),
    (
        "tasks",
        "issues",
        "issue_json(x) || jsonb_build_object('blockedBy', (SELECT COALESCE(jsonb_agg(o.key ORDER BY o.key), '[]')
           FROM issue_links l JOIN issues o ON o.id = l.from_id WHERE l.to_id = x.id AND l.kind = 'blocks'),
           'builds', (SELECT COALESCE(jsonb_agg(build_json(b) ORDER BY b.created_at), '[]') FROM builds b WHERE b.issue_id = x.id))",
        "x.project_id = pr",
    ),
    (
        "notes",
        "comments",
        "comment_json(x)",
        "x.issue_id IN (SELECT id FROM issues WHERE project_id = pr)",
    ),
    (
        "links",
        "issue_refs",
        "ref_json(x)",
        "x.issue_id IN (SELECT id FROM issues WHERE project_id = pr)",
    ),
    ("places", "places", "place_json(x)", "x.project_id = pr"),
    (
        "artifacts",
        "artifacts",
        "artifact_json(x)",
        "x.project_id = pr",
    ),
    (
        "sessions",
        "sessions",
        "session_json(x)",
        "x.project_id = pr",
    ),
    (
        "history",
        "changes",
        "change_json(x, 1000000)",
        "x.project_id = pr OR x.from_project_id = pr",
    ),
];

/// One page of an export: `{items, next}`. Ask for each part, passing `next`
/// back as `after` until it is null. In pages because one reply is capped.
pub async fn export(
    db: &Db,
    ctx: Ctx,
    part: &str,
    project: Option<Uuid>,
    after: Option<Uuid>,
) -> Result<Value> {
    let Some((_, table, row, within)) = PARTS.iter().find(|(name, ..)| *name == part) else {
        let names: Vec<&str> = PARTS.iter().map(|(n, ..)| *n).collect();
        return Err(Error::BadRequest(format!(
            "no part {part}; use one of {}",
            names.join(", ")
        )));
    };
    let within = within.replace("= pr", "= CAST(:project AS uuid)");
    let sql = format!(
        "WITH hit AS (SELECT x.id, {row} AS j FROM {table} x
           WHERE (CAST(:project AS uuid) IS NULL OR {within}) AND (CAST(:after AS uuid) IS NULL OR x.id > CAST(:after AS uuid))
           ORDER BY x.id LIMIT CAST(:limit AS integer))
         SELECT CAST(jsonb_build_object('items', COALESCE(jsonb_agg(j ORDER BY id), '[]'),
           'next', CASE WHEN count(*) = CAST(:limit AS integer) THEN (array_agg(id ORDER BY id DESC))[1] END) AS text) FROM hit"
    );
    let mut limit = 500;
    loop {
        let mut tx = db.begin_as(ctx).await?;
        let r = tx
            .query(
                &sql,
                &[
                    ("project", project.map(|u| u.to_string())),
                    ("after", after.map(|u| u.to_string())),
                    ("limit", p(limit)),
                ],
            )
            .await;
        match finish(tx, r).await {
            Err(e) if limit > 1 && too_big(&e) => limit /= 2,
            r => return json(r?),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(kind: &str, action: &str, key: &str, fields: Value) -> Value {
        json!({ "at": "2026-12-21T09:00:00.000Z", "via": "agent", "agent": "Claude Code", "kind": kind, "action": action,
            "issueId": key, "key": key, "title": format!("About {key}"), "fields": fields })
    }

    #[test]
    fn a_digest_is_the_net_effect() {
        let st = |a: Value, b: &str| json!([{ "field": "status", "from": a, "to": b }]);
        let rows = [
            row("task", "created", "A-1", st(Value::Null, "ready")),
            row("task", "changed", "A-1", st(json!("ready"), "doing")),
            row("log", "created", "A-1", json!([])),
            row("task", "changed", "A-1", st(json!("doing"), "done")),
            // There and back: nothing to tell.
            row("task", "changed", "A-2", st(json!("ready"), "doing")),
            row("task", "changed", "A-2", st(json!("doing"), "ready")),
            // Made by mistake.
            row("task", "created", "A-3", st(Value::Null, "ready")),
            row("task", "deleted", "A-3", json!([])),
            // Deleted, then undone.
            row("task", "deleted", "A-4", json!([])),
            row("task", "restored", "A-4", st(Value::Null, "done")),
            json!({ "kind": "project", "action": "changed", "title": "Tide", "via": "app",
                "fields": [{ "field": "brief", "from": "a", "to": "b" }] }),
        ];
        let d = summarize(&rows, 50, false);
        assert_eq!(
            d["totals"],
            json!({ "changes": 11, "tasks": 1, "created": 1, "done": 1, "deleted": 0, "other": 1 })
        );
        let t = &d["tasks"][0];
        assert_eq!(t["key"], "A-1");
        assert_eq!(t["status"], json!({ "from": null, "to": "done" }));
        assert_eq!(t["by"], json!(["Claude Code"]));
        assert_eq!(t["log"][0]["text"], "About A-1");
        assert_eq!(d["other"][0]["changed"]["brief"], "edited");
        assert_eq!(d["other"][0]["by"], "the human, in the app");
    }

    #[test]
    fn long_texts_that_were_cut_count_as_changed() {
        let long = format!("{}…", "x".repeat(DIGEST_CLIP));
        let f = json!([{ "field": "title", "from": long, "to": long }]);
        let d = summarize(&[row("task", "changed", "A-1", f)], 50, false);
        assert_eq!(d["totals"]["tasks"], 1);
    }

    #[test]
    fn lists_are_cut_but_totals_are_not() {
        let rows: Vec<Value> = (0..5)
            .map(|n| {
                row(
                    "task",
                    "created",
                    &format!("A-{n}"),
                    json!([{ "field": "status", "from": null, "to": "ready" }]),
                )
            })
            .collect();
        let d = summarize(&rows, 2, false);
        assert_eq!(d["tasks"].as_array().unwrap().len(), 2);
        assert_eq!(
            (&d["totals"]["tasks"], &d["notShown"]),
            (&json!(5), &json!(3))
        );
    }
}
