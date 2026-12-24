//! Demo data: the same workspace the SPA's IndexedDB prototype seeds
//! (exported from web/src/data/seed.ts): one person's AI-agent projects at
//! every lifecycle stage. Seed ids become fresh UUIDs per workspace; the
//! seed's "me" becomes the signed-in member; times are re-anchored to today.

use crate::{Error, Result, Tx, p};
use serde_json::{Map, Value};
use std::collections::HashMap;
use uuid::Uuid;

const DEMO: &str = include_str!("../seed/demo.json");

/// Fields holding a seed id to remap.
const ID_FIELDS: &[&str] = &[
    "id",
    "projectId",
    "assigneeId",
    "reporterId",
    "trackId",
    "milestoneId",
    "supersededBy",
    "issueId",
    "authorId",
    "sessionId",
    "placeId",
    "memberId",
];
/// The demo seed with ids remapped for one workspace.
pub fn demo(me: Uuid) -> Value {
    let mut v: Value = serde_json::from_str(DEMO).expect("demo.json is valid");
    let me_seed = v["me"].as_str().expect("demo.json has me").to_owned();
    let mut ids: HashMap<String, String> = HashMap::from([(me_seed.clone(), me.to_string())]);
    remap(&mut v, &mut ids);
    // The signed-in member already exists; seed only the other people.
    let me_s = me.to_string();
    if let Some(users) = v["users"].as_array_mut() {
        users.retain(|u| u["id"] != me_s.as_str());
    }
    v
}

fn remap(v: &mut Value, ids: &mut HashMap<String, String>) {
    match v {
        Value::Object(m) => remap_obj(m, ids),
        Value::Array(a) => a.iter_mut().for_each(|x| remap(x, ids)),
        _ => {}
    }
}

fn remap_obj(m: &mut Map<String, Value>, ids: &mut HashMap<String, String>) {
    for (k, v) in m.iter_mut() {
        if ID_FIELDS.contains(&k.as_str()) {
            if let Value::String(s) = v {
                let new = ids
                    .entry(s.clone())
                    .or_insert_with(|| Uuid::new_v4().to_string())
                    .clone();
                *s = new;
            }
        } else {
            remap(v, ids);
        }
    }
}

/// `date_trunc('day', now())` in UTC plus a millisecond offset.
const AT: &str =
    "date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + make_interval(secs => r.";

/// Insert the demo data into `ws`, which has no projects yet.
pub async fn insert(tx: &mut dyn Tx, ws: Uuid, me: Uuid) -> Result<()> {
    // Made up, so not part of the workspace's history.
    crate::changes::pause(tx).await?;
    let d = demo(me);
    let part = |k: &str| p(d[k].to_string());
    let ws = p(ws);
    let run = |sql: String, rows: &'static str| (sql, rows);

    let steps = [
        run(
            r#"INSERT INTO members (id, workspace_id, name, initials, color, priorities, work_style, persona)
             SELECT r.id, CAST(:ws AS uuid), r.name, r.initials, r.color,
               COALESCE(r.priorities, ''), COALESCE(r."workStyle", ''), r.persona
             FROM jsonb_to_recordset(CAST(:rows AS jsonb))
               AS r(id uuid, name text, initials text, color text, priorities text, "workStyle" text, persona text)"#
                .into(),
            "users",
        ),
        run(
            format!(
                r#"INSERT INTO projects (id, workspace_id, key, short, color, name, next_number, stage, stage_note, stage_at,
                   wake_on, idle_days, brief, rules, created_at, active_at, demo)
                 SELECT r.id, CAST(:ws AS uuid), r.key, r.short, r.color, r.name, r."nextNumber", r.stage, r."stageNote",
                   {AT}"stageAt" / 1000.0),
                   CAST(date_trunc('day', now() AT TIME ZONE 'UTC') AS date) + r."wakeOn",
                   r."idleDays", r.brief, r.rules, {AT}"createdAt" / 1000.0), {AT}"activeAt" / 1000.0), true
                 FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(id uuid, key text, short text, color text, name text, "nextNumber" int,
                   stage text, "stageNote" text, "stageAt" bigint, "wakeOn" int, "idleDays" int, brief text,
                   rules text, "createdAt" bigint, "activeAt" bigint)"#
            ),
            "projects",
        ),
        run(
            r#"INSERT INTO tracks (id, workspace_id, project_id, name, description, state, ord)
             SELECT r.id, CAST(:ws AS uuid), r."projectId", r.name, r.description, r.state, r."order"
             FROM jsonb_to_recordset(CAST(:rows AS jsonb))
               AS r(id uuid, "projectId" uuid, name text, description text, state text, "order" float8)"#
                .into(),
            "tracks",
        ),
        run(
            r#"INSERT INTO milestones (id, workspace_id, project_id, name, description, due, state)
             SELECT r.id, CAST(:ws AS uuid), r."projectId", r.name, r.description,
               CAST(date_trunc('day', now() AT TIME ZONE 'UTC') AS date) + r.due, r.state
             FROM jsonb_to_recordset(CAST(:rows AS jsonb))
               AS r(id uuid, "projectId" uuid, name text, description text, due int, state text)"#
                .into(),
            "milestones",
        ),
        run(
            r#"INSERT INTO places (id, workspace_id, project_id, kind, location, description, paths)
             SELECT r.id, CAST(:ws AS uuid), r."projectId", r.kind, r.location, r.description, r.paths
             FROM jsonb_to_recordset(CAST(:rows AS jsonb))
               AS r(id uuid, "projectId" uuid, kind text, location text, description text, paths jsonb)"#
                .into(),
            "places",
        ),
        run(
            format!(
                r#"INSERT INTO sessions (id, workspace_id, project_id, member_id, agent, model, repo, branch, device,
                   summary, cost_usd, started_at, ended_at)
                 SELECT r.id, CAST(:ws AS uuid), r."projectId", r."memberId", r.agent, r.model, r.repo, r.branch,
                   r.device, r.summary, r."costUsd", {AT}"startedAt" / 1000.0), {AT}"endedAt" / 1000.0)
                 FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(id uuid, "projectId" uuid, "memberId" uuid,
                   agent text, model text, repo text, branch text, device text, summary text, "costUsd" numeric,
                   "startedAt" bigint, "endedAt" bigint)"#
            ),
            "sessions",
        ),
        run(
            format!(
                r#"INSERT INTO issues (id, workspace_id, project_id, key, type, summary, description, status, priority,
                   assignee_id, reporter_id, track_id, milestone_id, needs_where, needs_step, needs_choices, done_when, resolution,
                   labels, rank, created_at, updated_at)
                 SELECT r.id, CAST(:ws AS uuid), r."projectId", r.key, r.type, r.summary, r.description, r.status,
                   r.priority, r."assigneeId", r."reporterId", r."trackId", r."milestoneId", r."needsWhere",
                   r."needsStep", r."needsChoices",
                   r."doneWhen", r.resolution, ARRAY(SELECT jsonb_array_elements_text(r.labels)), r.rank,
                   {AT}"createdAt" / 1000.0), {AT}"updatedAt" / 1000.0)
                 FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(
                   id uuid, "projectId" uuid, key text, type text, summary text, description text, status text,
                   priority text, "assigneeId" uuid, "reporterId" uuid, "trackId" uuid, "milestoneId" uuid,
                   "needsWhere" text, "needsStep" text, "needsChoices" jsonb, "doneWhen" jsonb, resolution text, labels jsonb, rank float8,
                   "createdAt" bigint, "updatedAt" bigint)"#
            ),
            "issues",
        ),
        run(
            r#"UPDATE issues i SET superseded_by = r."supersededBy"
             FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(id uuid, "supersededBy" uuid)
             WHERE i.id = r.id AND r."supersededBy" IS NOT NULL AND CAST(:ws AS uuid) IS NOT NULL"#
                .into(),
            "issues",
        ),
        run(
            format!(
                r#"INSERT INTO comments (id, workspace_id, issue_id, author_id, body, kind, session_id, created_at)
                 SELECT r.id, CAST(:ws AS uuid), r."issueId", r."authorId", r.body, r.kind, r."sessionId",
                   {AT}"createdAt" / 1000.0)
                 FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(id uuid, "issueId" uuid, "authorId" uuid,
                   body text, kind text, "sessionId" uuid, "createdAt" bigint)"#
            ),
            "comments",
        ),
        run(
            format!(
                r#"INSERT INTO artifacts (id, workspace_id, project_id, issue_id, session_id, place_id, milestone_id,
                   name, kind, location, description, status, expires_at, created_at)
                 SELECT r.id, CAST(:ws AS uuid), r."projectId", r."issueId", r."sessionId", r."placeId",
                   r."milestoneId", r.name, r.kind, r.location, r.description, r.status,
                   {AT}"expiresAt" / 1000.0), {AT}"createdAt" / 1000.0)
                 FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(id uuid, "projectId" uuid, "issueId" uuid,
                   "sessionId" uuid, "placeId" uuid, "milestoneId" uuid, name text, kind text, location text,
                   description text, status text, "expiresAt" bigint, "createdAt" bigint)"#
            ),
            "artifacts",
        ),
        run(
            r#"INSERT INTO day_plan (workspace_id, day, issue_id, slot, ord, carried)
             SELECT CAST(:ws AS uuid), CAST(now() AT TIME ZONE 'UTC' AS date) + r.day, r."issueId", r.slot, r.ord, r.carried
             FROM jsonb_to_recordset(CAST(:rows AS jsonb))
               AS r(day int, "issueId" uuid, slot text, ord int, carried int)"#
                .into(),
            "dayPlan",
        ),
    ];
    for (sql, rows) in steps {
        tx.exec(&sql, &[("ws", ws.clone()), ("rows", part(rows))])
            .await?;
    }
    Ok(())
}

/// Delete everything in `ws` except the workspace and its real members, then
/// reseed. Owner transaction. Callers must check the stage allows it.
pub async fn reset(tx: &mut dyn Tx, ws: Uuid, me: Uuid) -> Result<()> {
    crate::changes::pause(tx).await?;
    for table in ["sessions", "projects"] {
        tx.exec(
            &format!("DELETE FROM {table} WHERE workspace_id = CAST(:ws AS uuid)"),
            &[("ws", p(ws))],
        )
        .await?;
    }
    tx.exec(
        "DELETE FROM members WHERE workspace_id = CAST(:ws AS uuid) AND sub IS NULL",
        &[("ws", p(ws))],
    )
    .await?;
    insert(tx, ws, me).await
}

/// Is the demo reset allowed here? (`ALLOW_DEMO_RESET=true`; no deployment sets it.)
pub fn reset_allowed() -> Result<()> {
    if std::env::var("ALLOW_DEMO_RESET").as_deref() == Ok("true") {
        Ok(())
    } else {
        Err(Error::Forbidden("demo reset is disabled here".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remaps_ids_consistently() {
        let me = Uuid::new_v4();
        let d = demo(me);
        let users = d["users"].as_array().unwrap();
        assert!(users.is_empty(), "me is not re-inserted");
        let issues = d["issues"].as_array().unwrap();
        assert_eq!(issues.len(), 30);
        let ids: std::collections::HashSet<_> =
            issues.iter().map(|i| i["id"].as_str().unwrap()).collect();
        for i in issues {
            Uuid::parse_str(i["id"].as_str().unwrap()).unwrap();
            if let Some(e) = i["supersededBy"].as_str() {
                assert!(ids.contains(e), "supersede link survives remap");
            }
        }
        assert!(
            issues
                .iter()
                .any(|i| i["reporterId"] == me.to_string().as_str())
        );
        // Fresh ids every time.
        assert_ne!(demo(me)["projects"][0]["id"], d["projects"][0]["id"]);
    }
}
