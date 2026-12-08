//! Demo data: the same "Storefront" project the SPA's IndexedDB prototype
//! seeds (exported from web/src/data/seed.ts). Seed ids become fresh UUIDs per
//! workspace; the seed's "me" becomes the signed-in member; timestamps are
//! re-anchored to today.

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
    "parentId",
    "sprintId",
    "issueId",
    "authorId",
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

/// Insert the demo data into `ws` (owner transaction; workspace already empty).
pub async fn insert(tx: &mut dyn Tx, ws: Uuid, me: Uuid) -> Result<()> {
    let d = demo(me);
    let part = |k: &str| p(d[k].to_string());
    let ws = p(ws);

    tx.exec(
        r#"INSERT INTO members (id, workspace_id, name, initials, color, priorities, work_style, persona)
         SELECT r.id, CAST(:ws AS uuid), r.name, r.initials, r.color,
           COALESCE(r.priorities, ''), COALESCE(r."workStyle", ''), r.persona
         FROM jsonb_to_recordset(CAST(:rows AS jsonb))
           AS r(id uuid, name text, initials text, color text, priorities text, "workStyle" text, persona text)"#,
        &[("ws", ws.clone()), ("rows", part("users"))],
    )
    .await?;
    tx.exec(
        r#"INSERT INTO projects (id, workspace_id, key, name, next_number)
         SELECT r.id, CAST(:ws AS uuid), r.key, r.name, r."nextNumber"
         FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(id uuid, key text, name text, "nextNumber" int)"#,
        &[("ws", ws.clone()), ("rows", part("projects"))],
    )
    .await?;
    tx.exec(
        &format!(
            r#"INSERT INTO sprints (id, workspace_id, project_id, name, goal, state, start_at, end_at, ord)
             SELECT r.id, CAST(:ws AS uuid), r."projectId", r.name, r.goal, r.state,
               {AT}start / 1000.0), {AT}"end" / 1000.0), r."order"
             FROM jsonb_to_recordset(CAST(:rows AS jsonb))
               AS r(id uuid, "projectId" uuid, name text, goal text, state text, start bigint, "end" bigint, "order" int)"#
        ),
        &[("ws", ws.clone()), ("rows", part("sprints"))],
    )
    .await?;
    tx.exec(
        &format!(
            r#"INSERT INTO issues (id, workspace_id, project_id, key, type, summary, description, status, priority,
               assignee_id, reporter_id, parent_id, sprint_id, points, labels, rank, created_at, updated_at)
             SELECT r.id, CAST(:ws AS uuid), r."projectId", r.key, r.type, r.summary, r.description, r.status,
               r.priority, r."assigneeId", r."reporterId", r."parentId", r."sprintId", r.points,
               ARRAY(SELECT jsonb_array_elements_text(r.labels)), r.rank,
               {AT}"createdAt" / 1000.0), {AT}"updatedAt" / 1000.0)
             FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(
               id uuid, "projectId" uuid, key text, type text, summary text, description text, status text,
               priority text, "assigneeId" uuid, "reporterId" uuid, "parentId" uuid, "sprintId" uuid,
               points numeric, labels jsonb, rank float8, "createdAt" bigint, "updatedAt" bigint)"#
        ),
        &[("ws", ws.clone()), ("rows", part("issues"))],
    )
    .await?;
    tx.exec(
        &format!(
            r#"INSERT INTO comments (id, workspace_id, issue_id, author_id, body, created_at)
             SELECT r.id, CAST(:ws AS uuid), r."issueId", r."authorId", r.body, {AT}"createdAt" / 1000.0)
             FROM jsonb_to_recordset(CAST(:rows AS jsonb))
               AS r(id uuid, "issueId" uuid, "authorId" uuid, body text, "createdAt" bigint)"#
        ),
        &[("ws", ws), ("rows", part("comments"))],
    )
    .await?;
    Ok(())
}

/// Delete everything in `ws` except the workspace and its real members, then
/// reseed. Owner transaction. Callers must check the stage allows it.
pub async fn reset(tx: &mut dyn Tx, ws: Uuid, me: Uuid) -> Result<()> {
    tx.exec(
        "DELETE FROM projects WHERE workspace_id = CAST(:ws AS uuid)",
        &[("ws", p(ws))],
    )
    .await?;
    tx.exec(
        "DELETE FROM members WHERE workspace_id = CAST(:ws AS uuid) AND sub IS NULL",
        &[("ws", p(ws))],
    )
    .await?;
    insert(tx, ws, me).await
}

/// Is the demo reset allowed here? (`ALLOW_DEMO_RESET=true`, set by CDK for dev.)
pub fn reset_allowed() -> Result<()> {
    if std::env::var("ALLOW_DEMO_RESET").as_deref() == Ok("true") {
        Ok(())
    } else {
        Err(Error::Forbidden(
            "demo reset is disabled on this stage".into(),
        ))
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
        assert_eq!(users.len(), 1, "me is not re-inserted");
        let issues = d["issues"].as_array().unwrap();
        assert_eq!(issues.len(), 62);
        let ids: std::collections::HashSet<_> =
            issues.iter().map(|i| i["id"].as_str().unwrap()).collect();
        for i in issues {
            Uuid::parse_str(i["id"].as_str().unwrap()).unwrap();
            if let Some(e) = i["parentId"].as_str() {
                assert!(ids.contains(e), "parent link survives remap");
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
