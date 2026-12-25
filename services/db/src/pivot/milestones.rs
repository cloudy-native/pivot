//! Milestones.
use super::*;

pub async fn create_milestone(db: &Db, ctx: Ctx, body: &Value) -> Result<Value> {
    only(body, &["id", "projectId", "name", "description", "due"])?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:body AS jsonb) AS b)
                 INSERT INTO milestones (id, project_id, name, description, due)
                 SELECT COALESCE(CAST(b->>'id' AS uuid), gen_random_uuid()), CAST(b->>'projectId' AS uuid),
                   b->>'name', COALESCE(b->>'description', ''), CAST(b->>'due' AS date)
                 FROM j
                 RETURNING CAST(milestone_json(milestones) AS text)",
                &[("body", p(body))],
            )
            .await?,
        )
    })
}

pub async fn update_milestone(db: &Db, ctx: Ctx, id: Uuid, patch: &Value) -> Result<Value> {
    only(patch, &["name", "description", "due", "state"])?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:patch AS jsonb) AS b)
                 UPDATE milestones SET
                   name = CASE WHEN b ? 'name' THEN b->>'name' ELSE name END,
                   description = CASE WHEN b ? 'description' THEN COALESCE(b->>'description', '') ELSE description END,
                   due = CASE WHEN b ? 'due' THEN CAST(b->>'due' AS date) ELSE due END,
                   state = CASE WHEN b ? 'state' THEN b->>'state' ELSE state END
                 FROM j WHERE id = CAST(:id AS uuid)
                 RETURNING CAST(milestone_json(milestones) AS text)",
                &[("patch", p(patch)), ("id", p(id))],
            )
            .await?,
        )
    })
}

/// A milestone due within this many days with open work gets a word in the standup, and its tasks come sooner in
/// `whats_next`. rules.ts uses the same number.
pub(super) const DUE_SOON: i64 = 7;

/// What to do about an open milestone, and why, when there is something to decide.
pub(super) fn milestone_advice(m: &Value) -> Option<(&'static str, String)> {
    let name = m["name"].as_str().unwrap_or("");
    let total = m["progress"]["total"].as_i64().unwrap_or(0);
    let open = total - m["progress"]["done"].as_i64().unwrap_or(0);
    if total > 0 && open == 0 {
        return Some(("close it", format!("every task of {name} is done")));
    }
    if let Some(tag) = m["release"]["tag"].as_str() {
        let left = match open {
            0 => format!("{name} is still open"),
            n => format!(
                "{n} {} of {name} open",
                if n == 1 { "task" } else { "tasks" }
            ),
        };
        return Some(("close it", format!("{tag} is out with {left}")));
    }
    let due = m["dueIn"].as_i64()?;
    let days = |n: i64| format!("{n} {}", if n == 1 { "day" } else { "days" });
    let when = match due {
        ..0 => format!("was due {} ago", days(-due)),
        0 => "is due today".to_owned(),
        _ if due <= DUE_SOON && open > 0 => format!("is due in {}", days(due)),
        _ => return None,
    };
    let left = match open {
        0 => "no tasks in it".to_owned(),
        1 => "1 task open".to_owned(),
        n => format!("{n} tasks open"),
    };
    Some((
        "move the date, cut scope or push on",
        format!("{name} {when} with {left}"),
    ))
}

/// A milestone by id or name within a project. Null when there is none.
pub async fn find_milestone(db: &Db, ctx: Ctx, project: Uuid, r: &str) -> Result<Option<Value>> {
    in_ws!(db, ctx, |tx| async {
        tx.query(
                "SELECT CAST(milestone_json(m) AS text) FROM milestones m WHERE m.project_id = CAST(:project AS uuid)
                   AND (CAST(m.id AS text) = :r OR lower(m.name) = lower(:r)) ORDER BY m.name = :r DESC LIMIT 1",
                &[("project", p(project)), ("r", p(r.trim()))],
            )
            .await?
            .map(|row| json(Some(row)))
            .transpose()
    })
}

/// What a milestone leaves behind when it closes: the tasks still open in it, and the artifacts filed under it.
pub async fn milestone_left(db: &Db, ctx: Ctx, id: Uuid) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "SELECT CAST(jsonb_build_object(
                   'openTasks', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', i.key, 'summary', i.summary,
                       'status', i.status) ORDER BY i.rank)
                     FROM issues i WHERE i.milestone_id = CAST(:id AS uuid) AND i.status NOT IN ('done', 'dropped')), '[]'),
                   'artifacts', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', a.name, 'kind', a.kind,
                       'location', a.location) ORDER BY a.created_at DESC)
                     FROM artifacts a WHERE a.milestone_id = CAST(:id AS uuid)), '[]')) AS text)",
                &[("id", p(id))],
            )
            .await?,
        )
    })
}

/// The names of a project's milestones, open ones first.
pub async fn milestone_names(db: &Db, ctx: Ctx, project: Uuid) -> Result<Vec<String>> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "SELECT CAST(COALESCE(jsonb_agg(m.name ORDER BY m.state = 'open' DESC, m.due NULLS LAST, m.name), '[]') AS text)
                 FROM milestones m WHERE m.project_id = CAST(:project AS uuid)",
                &[("project", p(project))],
            )
            .await?,
        )
    })
}

/// A milestone by id or name within a project, created when missing. True when it was.
pub async fn resolve_milestone(db: &Db, ctx: Ctx, project: Uuid, r: &str) -> Result<(Uuid, bool)> {
    in_ws!(db, ctx, |tx| async {
        let v: Value = json(
            tx.query(
                "WITH found AS (SELECT id FROM milestones WHERE project_id = CAST(:project AS uuid)
                   AND (CAST(id AS text) = :r OR lower(name) = lower(:r)) LIMIT 1),
                 made AS (INSERT INTO milestones (project_id, name)
                   SELECT CAST(:project AS uuid), :r WHERE NOT EXISTS (SELECT 1 FROM found) RETURNING id)
                 SELECT CAST(jsonb_build_object('id', COALESCE((SELECT id FROM found), (SELECT id FROM made)),
                   'made', EXISTS (SELECT 1 FROM made)) AS text)",
                &[("project", p(project)), ("r", p(r.trim()))],
            )
            .await?,
        )?;
        let id = v["id"].as_str().and_then(|s| s.parse().ok());
        Ok((
            id.ok_or_else(|| Error::Other("bad milestone id".into()))?,
            v["made"] == true,
        ))
    })
}
