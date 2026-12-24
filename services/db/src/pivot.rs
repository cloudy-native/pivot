//! Pivot's model on top of the issue store: project lifecycle, tracks,
//! milestones, places, artifacts, sessions, the work log, Today and access
//! tokens. Shared by the REST routes and the MCP server.
//!
//! As in `repo`, every query returns JSON already in the SPA's shape
//! (web/src/data/types.ts) and patches change only the keys present.

use crate::{Db, Error, Result, Tx, finish, json, oauth, p, repo::Ctx};
use serde_json::{Value, json};
use uuid::Uuid;

macro_rules! in_ws {
    ($db:expr, $ctx:expr, |$tx:ident| $body:expr) => {{
        let mut tx = $db.begin_as($ctx).await?;
        let r = {
            let $tx: &mut dyn Tx = &mut *tx;
            $body.await
        };
        finish(tx, r).await
    }};
}

fn bad(m: impl Into<String>) -> Error {
    Error::BadRequest(m.into())
}

fn object(v: &Value) -> Result<()> {
    if v.is_object() {
        Ok(())
    } else {
        Err(bad("body must be an object"))
    }
}

/// Reject keys a patch may not carry.
fn only(v: &Value, allowed: &[&str]) -> Result<()> {
    object(v)?;
    for k in v.as_object().into_iter().flatten().map(|(k, _)| k) {
        if !allowed.contains(&k.as_str()) {
            return Err(bad(format!("cannot set {k} here")));
        }
    }
    Ok(())
}

pub const STAGES: &[&str] = &[
    "spark",
    "exploring",
    "building",
    "shipped",
    "paused",
    "abandoned",
    "retired",
];
/// Stages whose work is set aside: their tasks stay out of Needs you,
/// Verify, Today and what's next until the project comes back.
pub const SHELVED: &str = "('paused', 'abandoned', 'retired')";

/// A plain message for a stage that isn't one (instead of the check constraint).
fn stage_ok(v: &Value) -> Result<()> {
    match v.get("stage") {
        None => Ok(()),
        Some(s) if s.as_str().is_some_and(|s| STAGES.contains(&s)) => Ok(()),
        Some(s) => Err(bad(format!(
            "no stage {}; use one of {}",
            s.as_str().map_or_else(|| s.to_string(), str::to_owned),
            STAGES.join(", ")
        ))),
    }
}

pub const STATUSES: &[&str] = &[
    "later",
    "ready",
    "doing",
    "needs_you",
    "verify",
    "done",
    "dropped",
];

// ---------- Projects ----------

/// `{name, key?, short?, color?, stage?, brief?, rules?, idleDays?}`. Key
/// and badge (`short`, two characters) default to ones derived from the name;
/// colour to the next in the palette (trigger in 0008_project_badge.sql).
pub async fn create_project(db: &Db, ctx: Ctx, body: &Value) -> Result<Value> {
    only(
        body,
        &[
            "id",
            "name",
            "key",
            "short",
            "color",
            "stage",
            "stageNote",
            "brief",
            "rules",
            "idleDays",
        ],
    )?;
    if body["name"]
        .as_str()
        .map(str::trim)
        .unwrap_or("")
        .is_empty()
    {
        return Err(bad("name is required"));
    }
    badge(body)?;
    stage_ok(body)?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:body AS jsonb) AS b)
                 INSERT INTO projects (id, key, short, color, name, stage, stage_note, brief, rules, idle_days)
                 SELECT COALESCE(CAST(b->>'id' AS uuid), gen_random_uuid()),
                   COALESCE(upper(b->>'key'), pivot_key(app_ws(), b->>'name')),
                   upper(b->>'short'), lower(b->>'color'), trim(b->>'name'),
                   COALESCE(b->>'stage', 'spark'), COALESCE(b->>'stageNote', ''),
                   COALESCE(b->>'brief', ''), COALESCE(b->>'rules', ''),
                   COALESCE(CAST(b->>'idleDays' AS integer), 14)
                 FROM j
                 RETURNING CAST(project_json(projects) AS text)",
                &[("body", p(body))],
            )
            .await?,
        )
    })
}

/// Name, badge (`short`, `color`), stage (with `stageNote`, `wakeOn`), idle
/// window, brief, rules, whether closing with unmet Done-when checks warns.
pub async fn update_project(db: &Db, ctx: Ctx, id: Uuid, patch: &Value) -> Result<Value> {
    only(
        patch,
        &[
            "name",
            "short",
            "color",
            "stage",
            "stageNote",
            "wakeOn",
            "idleDays",
            "brief",
            "rules",
            "checkWarnings",
            "notify",
        ],
    )?;
    badge(patch)?;
    stage_ok(patch)?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:patch AS jsonb) AS b)
                 UPDATE projects SET
                   name = CASE WHEN b ? 'name' THEN b->>'name' ELSE name END,
                   short = CASE WHEN b ? 'short' THEN upper(b->>'short') ELSE short END,
                   color = CASE WHEN b ? 'color' THEN lower(b->>'color') ELSE color END,
                   stage = CASE WHEN b ? 'stage' THEN b->>'stage' ELSE stage END,
                   stage_note = CASE WHEN b ? 'stageNote' THEN COALESCE(b->>'stageNote', '') ELSE stage_note END,
                   wake_on = CASE WHEN b ? 'wakeOn' THEN CAST(b->>'wakeOn' AS date) ELSE wake_on END,
                   idle_days = CASE WHEN b ? 'idleDays' THEN CAST(b->>'idleDays' AS integer) ELSE idle_days END,
                   brief = CASE WHEN b ? 'brief' THEN COALESCE(b->>'brief', '') ELSE brief END,
                   rules = CASE WHEN b ? 'rules' THEN COALESCE(b->>'rules', '') ELSE rules END,
                   check_warnings = CASE WHEN b ? 'checkWarnings' THEN CAST(b->>'checkWarnings' AS boolean) ELSE check_warnings END,
                   notify = CASE WHEN b ? 'notify' THEN CAST(b->>'notify' AS boolean) ELSE notify END
                 FROM j WHERE id = CAST(:id AS uuid)
                 RETURNING CAST(project_json(projects) AS text)",
                &[("patch", p(patch)), ("id", p(id))],
            )
            .await?,
        )
    })
}

/// Check `short` and `color` when present, so a bad one gets a plain message
/// (a clash still comes back from the unique constraint as a conflict).
fn badge(v: &Value) -> Result<()> {
    if let Some(s) = v.get("short") {
        let ok = s.as_str().is_some_and(|s| {
            let b = s.to_ascii_uppercase().into_bytes();
            b.len() == 2
                && b[0].is_ascii_uppercase()
                && (b[1].is_ascii_uppercase() || b[1].is_ascii_digit())
        });
        if !ok {
            return Err(bad(
                "short must be two characters: a letter, then a letter or digit",
            ));
        }
    }
    if let Some(c) = v.get("color") {
        let ok = c.as_str().is_some_and(|c| {
            c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
        });
        if !ok {
            return Err(bad("color must be #rrggbb"));
        }
    }
    Ok(())
}

/// Does this project warn when a task closes with unmet Done-when checks?
pub async fn check_warnings(db: &Db, ctx: Ctx, project: Uuid) -> Result<bool> {
    in_ws!(db, ctx, |tx| async {
        let v: Value = json(
            tx.query(
                "SELECT CAST(to_jsonb(check_warnings) AS text) FROM projects WHERE id = CAST(:id AS uuid)",
                &[("id", p(project))],
            )
            .await?,
        )?;
        Ok(v != Value::Bool(false))
    })
}

/// Do its Needs you steps send notifications? Not if it's muted or shelved.
pub async fn notifies(db: &Db, ctx: Ctx, project: Uuid) -> Result<bool> {
    in_ws!(db, ctx, |tx| async {
        let v: Value = json(
            tx.query(
                &format!(
                    "SELECT CAST(to_jsonb(notify AND stage NOT IN {SHELVED}) AS text)
                     FROM projects WHERE id = CAST(:id AS uuid)"
                ),
                &[("id", p(project))],
            )
            .await?,
        )?;
        Ok(v == Value::Bool(true))
    })
}

/// Delete a project and everything in it (binning a spark).
pub async fn delete_project(db: &Db, ctx: Ctx, id: Uuid) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        let n = tx
            .exec(
                "DELETE FROM projects WHERE id = CAST(:id AS uuid)",
                &[("id", p(id))],
            )
            .await?;
        if n == 0 { Err(Error::NotFound) } else { Ok(()) }
    })
}

/// Fold `src` into `dst` (see `pivot_merge` in 0005_pivot.sql).
pub async fn merge_projects(db: &Db, ctx: Ctx, src: Uuid, dst: Uuid) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        let real: bool = json(
            tx.query(
                "SELECT CAST(EXISTS (SELECT 1 FROM projects WHERE id = CAST(:src AS uuid) AND NOT demo) AS text)",
                &[("src", p(src))],
            )
            .await?,
        )?;
        // The history says "merged into", not "deleted".
        tx.query(
            "SELECT set_config('app.merge_into', :dst, true)",
            &[("dst", p(dst))],
        )
        .await?;
        tx.query(
            "SELECT CAST(pivot_merge(app_ws(), CAST(:src AS uuid), CAST(:dst AS uuid)) AS text)",
            &[("src", p(src)), ("dst", p(dst))],
        )
        .await?;
        // Real work merged into a demo project must survive removing the demo.
        if real {
            tx.exec(
                "UPDATE projects SET demo = false WHERE id = CAST(:dst AS uuid)",
                &[("dst", p(dst))],
            )
            .await?;
        }
        json(
            tx.query(
                "SELECT CAST(project_json(p) AS text) FROM projects p WHERE id = CAST(:dst AS uuid)",
                &[("dst", p(dst))],
            )
            .await?,
        )
    })
}

/// Convert legacy epics and stories in the caller's workspace.
pub async fn convert(tx: &mut dyn Tx, ws: Uuid) -> Result<u64> {
    let n: Option<String> = tx
        .query(
            "SELECT CAST(pivot_convert(CAST(:ws AS uuid)) AS text)",
            &[("ws", p(ws))],
        )
        .await?;
    Ok(n.and_then(|s| s.parse().ok()).unwrap_or(0))
}

// ---------- Tracks and milestones ----------

pub async fn create_track(db: &Db, ctx: Ctx, body: &Value) -> Result<Value> {
    only(body, &["id", "projectId", "name", "description", "order"])?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:body AS jsonb) AS b)
                 INSERT INTO tracks (id, project_id, name, description, ord)
                 SELECT COALESCE(CAST(b->>'id' AS uuid), gen_random_uuid()), CAST(b->>'projectId' AS uuid),
                   b->>'name', COALESCE(b->>'description', ''),
                   COALESCE(CAST(b->>'order' AS float8),
                     (SELECT COALESCE(max(t.ord) + 1, 0) FROM tracks t WHERE t.project_id = CAST(b->>'projectId' AS uuid)))
                 FROM j
                 RETURNING CAST(track_json(tracks) AS text)",
                &[("body", p(body))],
            )
            .await?,
        )
    })
}

pub async fn update_track(db: &Db, ctx: Ctx, id: Uuid, patch: &Value) -> Result<Value> {
    only(
        patch,
        &["name", "description", "state", "supersededBy", "order"],
    )?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:patch AS jsonb) AS b)
                 UPDATE tracks SET
                   name = CASE WHEN b ? 'name' THEN b->>'name' ELSE name END,
                   description = CASE WHEN b ? 'description' THEN COALESCE(b->>'description', '') ELSE description END,
                   state = CASE WHEN b ? 'state' THEN b->>'state'
                     WHEN b->>'supersededBy' IS NOT NULL THEN 'superseded' ELSE state END,
                   superseded_by = CASE WHEN b ? 'supersededBy' THEN CAST(b->>'supersededBy' AS uuid) ELSE superseded_by END,
                   ord = CASE WHEN b ? 'order' THEN CAST(b->>'order' AS float8) ELSE ord END
                 FROM j WHERE id = CAST(:id AS uuid)
                 RETURNING CAST(track_json(tracks) AS text)",
                &[("patch", p(patch)), ("id", p(id))],
            )
            .await?,
        )
    })
}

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

// ---------- Places and artifacts ----------

pub async fn create_place(db: &Db, ctx: Ctx, body: &Value) -> Result<Value> {
    only(
        body,
        &[
            "id",
            "projectId",
            "kind",
            "location",
            "description",
            "paths",
        ],
    )?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:body AS jsonb) AS b)
                 INSERT INTO places (id, project_id, kind, location, description, paths)
                 SELECT COALESCE(CAST(b->>'id' AS uuid), gen_random_uuid()), CAST(b->>'projectId' AS uuid),
                   b->>'kind', b->>'location', COALESCE(b->>'description', ''), COALESCE(b->'paths', '{}')
                 FROM j
                 ON CONFLICT (project_id, kind, location) DO UPDATE SET
                   description = CASE WHEN EXCLUDED.description = '' THEN places.description ELSE EXCLUDED.description END,
                   paths = places.paths || EXCLUDED.paths
                 RETURNING CAST(place_json(places) AS text)",
                &[("body", p(body))],
            )
            .await?,
        )
    })
}

pub async fn update_place(db: &Db, ctx: Ctx, id: Uuid, patch: &Value) -> Result<Value> {
    only(patch, &["kind", "location", "description", "paths"])?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:patch AS jsonb) AS b)
                 UPDATE places SET
                   kind = CASE WHEN b ? 'kind' THEN b->>'kind' ELSE kind END,
                   location = CASE WHEN b ? 'location' THEN b->>'location' ELSE location END,
                   description = CASE WHEN b ? 'description' THEN COALESCE(b->>'description', '') ELSE description END,
                   paths = CASE WHEN b ? 'paths' THEN COALESCE(b->'paths', '{}') ELSE paths END
                 FROM j WHERE id = CAST(:id AS uuid)
                 RETURNING CAST(place_json(places) AS text)",
                &[("patch", p(patch)), ("id", p(id))],
            )
            .await?,
        )
    })
}

pub async fn delete_place(db: &Db, ctx: Ctx, id: Uuid) -> Result<()> {
    delete(db, ctx, "places", id).await
}

pub async fn create_artifact(db: &Db, ctx: Ctx, body: &Value) -> Result<Value> {
    only(
        body,
        &[
            "id",
            "projectId",
            "issueId",
            "sessionId",
            "placeId",
            "milestoneId",
            "name",
            "kind",
            "location",
            "description",
            "status",
            "expiresAt",
        ],
    )?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:body AS jsonb) AS b)
                 INSERT INTO artifacts (id, project_id, issue_id, session_id, place_id, milestone_id,
                   name, kind, location, description, status, expires_at)
                 SELECT COALESCE(CAST(b->>'id' AS uuid), gen_random_uuid()),
                   COALESCE(CAST(b->>'projectId' AS uuid),
                     (SELECT i.project_id FROM issues i WHERE i.id = CAST(b->>'issueId' AS uuid))),
                   CAST(b->>'issueId' AS uuid), CAST(b->>'sessionId' AS uuid), CAST(b->>'placeId' AS uuid),
                   CAST(b->>'milestoneId' AS uuid), b->>'name', COALESCE(b->>'kind', 'other'), b->>'location',
                   COALESCE(b->>'description', ''), COALESCE(b->>'status', 'draft'),
                   CAST(b->>'expiresAt' AS timestamptz)
                 FROM j
                 RETURNING CAST(artifact_json(artifacts) AS text)",
                &[("body", p(body))],
            )
            .await?,
        )
    })
}

pub async fn update_artifact(db: &Db, ctx: Ctx, id: Uuid, patch: &Value) -> Result<Value> {
    only(
        patch,
        &[
            "name",
            "kind",
            "location",
            "description",
            "status",
            "expiresAt",
            "milestoneId",
            "placeId",
            "issueId",
        ],
    )?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:patch AS jsonb) AS b)
                 UPDATE artifacts SET
                   name = CASE WHEN b ? 'name' THEN b->>'name' ELSE name END,
                   kind = CASE WHEN b ? 'kind' THEN b->>'kind' ELSE kind END,
                   location = CASE WHEN b ? 'location' THEN b->>'location' ELSE location END,
                   description = CASE WHEN b ? 'description' THEN COALESCE(b->>'description', '') ELSE description END,
                   status = CASE WHEN b ? 'status' THEN b->>'status' ELSE status END,
                   expires_at = CASE WHEN b ? 'expiresAt' THEN CAST(b->>'expiresAt' AS timestamptz) ELSE expires_at END,
                   milestone_id = CASE WHEN b ? 'milestoneId' THEN CAST(b->>'milestoneId' AS uuid) ELSE milestone_id END,
                   place_id = CASE WHEN b ? 'placeId' THEN CAST(b->>'placeId' AS uuid) ELSE place_id END,
                   issue_id = CASE WHEN b ? 'issueId' THEN CAST(b->>'issueId' AS uuid) ELSE issue_id END
                 FROM j WHERE id = CAST(:id AS uuid)
                 RETURNING CAST(artifact_json(artifacts) AS text)",
                &[("patch", p(patch)), ("id", p(id))],
            )
            .await?,
        )
    })
}

pub async fn delete_artifact(db: &Db, ctx: Ctx, id: Uuid) -> Result<()> {
    delete(db, ctx, "artifacts", id).await
}

async fn delete(db: &Db, ctx: Ctx, table: &'static str, id: Uuid) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        let n = tx
            .exec(
                &format!("DELETE FROM {table} WHERE id = CAST(:id AS uuid)"),
                &[("id", p(id))],
            )
            .await?;
        if n == 0 { Err(Error::NotFound) } else { Ok(()) }
    })
}

// ---------- Issue detail, refs, blocks, work log ----------

/// An issue with its notes and work log, references, blocks and artifacts.
pub async fn issue_detail(db: &Db, ctx: Ctx, id: Uuid) -> Result<Value> {
    in_ws!(db, ctx, |tx| async { detail(tx, id).await })
}

async fn detail(tx: &mut dyn Tx, id: Uuid) -> Result<Value> {
    json(
        tx.query(
            "SELECT CAST(issue_json(i) || jsonb_build_object(
               'comments', COALESCE((SELECT jsonb_agg(comment_json(c) ORDER BY c.created_at) FROM comments c WHERE c.issue_id = i.id), '[]'),
               'refs', COALESCE((SELECT jsonb_agg(ref_json(r) ORDER BY r.created_at) FROM issue_refs r WHERE r.issue_id = i.id), '[]'),
               'artifacts', COALESCE((SELECT jsonb_agg(artifact_json(a) ORDER BY a.created_at) FROM artifacts a WHERE a.issue_id = i.id), '[]'),
               'blocks', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'key', o.key, 'summary', o.summary, 'status', o.status))
                 FROM issue_links l JOIN issues o ON o.id = l.to_id WHERE l.from_id = i.id AND l.kind = 'blocks'), '[]'),
               'blockedBy', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'key', o.key, 'summary', o.summary, 'status', o.status))
                 FROM issue_links l JOIN issues o ON o.id = l.from_id WHERE l.to_id = i.id AND l.kind = 'blocks'), '[]')
             ) AS text)
             FROM issues i WHERE i.id = CAST(:id AS uuid)",
            &[("id", p(id))],
        )
        .await?,
    )
}

/// `{kind, url, title?, sessionId?}`; a repeat of the same kind and URL is a no-op.
pub async fn add_ref(db: &Db, ctx: Ctx, issue: Uuid, body: &Value) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        let r = insert_ref(tx, issue, body).await?;
        touch_issue(tx, issue).await?;
        Ok(r)
    })
}

pub(crate) async fn insert_ref(tx: &mut dyn Tx, issue: Uuid, body: &Value) -> Result<Value> {
    only(body, &["kind", "url", "title", "sessionId"])?;
    json(
        tx.query(
            "WITH j AS (SELECT CAST(:body AS jsonb) AS b)
             INSERT INTO issue_refs (issue_id, kind, url, title, session_id)
             SELECT CAST(:issue AS uuid), COALESCE(b->>'kind', 'url'), b->>'url', COALESCE(b->>'title', ''),
               CAST(b->>'sessionId' AS uuid)
             FROM j
             ON CONFLICT (issue_id, kind, url) DO UPDATE SET
               title = CASE WHEN EXCLUDED.title = '' THEN issue_refs.title ELSE EXCLUDED.title END
             RETURNING CAST(ref_json(issue_refs) AS text)",
            &[("body", p(body)), ("issue", p(issue))],
        )
        .await?,
    )
}

/// A log entry, note or link is activity on its task, as an edit is.
pub(crate) async fn touch_issue(tx: &mut dyn Tx, issue: Uuid) -> Result<()> {
    tx.exec(
        "UPDATE issues SET updated_at = now() WHERE id = CAST(:issue AS uuid)",
        &[("issue", p(issue))],
    )
    .await?;
    Ok(())
}

/// `from` blocks `to` (or clears it).
pub async fn set_block(db: &Db, ctx: Ctx, from: Uuid, to: Uuid, on: bool) -> Result<()> {
    if from == to {
        return Err(bad("an issue can't block itself"));
    }
    in_ws!(db, ctx, |tx| async {
        if on {
            return insert_block(tx, from, to).await;
        }
        tx.exec(
            "DELETE FROM issue_links WHERE from_id = CAST(:a AS uuid) AND to_id = CAST(:b AS uuid) AND kind = 'blocks'",
            &[("a", p(from)), ("b", p(to))],
        )
        .await?;
        Ok(())
    })
}

pub(crate) async fn insert_block(tx: &mut dyn Tx, from: Uuid, to: Uuid) -> Result<()> {
    tx.exec(
        "INSERT INTO issue_links (from_id, to_id, kind) VALUES (CAST(:a AS uuid), CAST(:b AS uuid), 'blocks')
         ON CONFLICT DO NOTHING",
        &[("a", p(from)), ("b", p(to))],
    )
    .await?;
    Ok(())
}

/// An agent's work-log entry on an issue.
pub async fn add_log(
    db: &Db,
    ctx: Ctx,
    issue: Uuid,
    body: &str,
    session: Option<Uuid>,
) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        let c = json(
            tx.query(
                "INSERT INTO comments (issue_id, author_id, body, kind, session_id)
                 VALUES (CAST(:issue AS uuid), CAST(:me AS uuid), :body, 'log', CAST(:session AS uuid))
                 RETURNING CAST(comment_json(comments) AS text)",
                &[
                    ("issue", p(issue)),
                    ("me", p(ctx.me)),
                    ("body", p(body)),
                    ("session", session.map(|s| s.to_string())),
                ],
            )
            .await?,
        )?;
        touch_issue(tx, issue).await?;
        Ok(c)
    })
}

// ---------- Sessions ----------

/// The newest session on the connection a client names with its `Mcp-Session-Id`:
/// the one `initialize` opened, or a later check-in's.
pub async fn live_session(db: &Db, ctx: Ctx, connection: Uuid) -> Result<Option<Uuid>> {
    in_ws!(db, ctx, |tx| async {
        let v: Value = json(
            tx.query(
                "SELECT CAST(jsonb_build_object('id', (SELECT id FROM sessions
                   WHERE (id = CAST(:c AS uuid) OR connection = CAST(:c AS uuid)) AND member_id = CAST(:me AS uuid)
                   ORDER BY started_at DESC LIMIT 1)) AS text)",
                &[("c", p(connection)), ("me", p(ctx.me))],
            )
            .await?,
        )?;
        Ok(v["id"].as_str().and_then(|s| s.parse().ok()))
    })
}

/// `{agent, model, repo, branch, device, projectId, connection}` (all optional).
/// On a connection's later sessions the agent is the first one's.
pub async fn start_session(db: &Db, ctx: Ctx, body: &Value) -> Result<Value> {
    only(
        body,
        &[
            "agent",
            "model",
            "repo",
            "branch",
            "device",
            "projectId",
            "connection",
        ],
    )?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:body AS jsonb) AS b)
                 INSERT INTO sessions (member_id, project_id, connection, agent, model, repo, branch, device)
                 SELECT CAST(:me AS uuid), CAST(b->>'projectId' AS uuid), CAST(b->>'connection' AS uuid),
                   COALESCE(b->>'agent', (SELECT agent FROM sessions WHERE id = CAST(b->>'connection' AS uuid)), ''),
                   COALESCE(b->>'model', ''), COALESCE(b->>'repo', ''), COALESCE(b->>'branch', ''),
                   COALESCE(b->>'device', '')
                 FROM j
                 RETURNING CAST(session_json(sessions) AS text)",
                &[("body", p(body)), ("me", p(ctx.me))],
            )
            .await?,
        )
    })
}

/// Close a session with a summary and its cost. An empty summary (the client
/// only hung up) keeps what a wrap-up saved.
pub async fn end_session(
    db: &Db,
    ctx: Ctx,
    id: Uuid,
    summary: &str,
    cost_usd: Option<f64>,
) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "UPDATE sessions SET ended_at = CASE WHEN :summary = '' THEN COALESCE(ended_at, now()) ELSE now() END,
                   summary = CASE WHEN :summary = '' THEN summary ELSE :summary END,
                   cost_usd = COALESCE(CAST(:cost AS numeric), cost_usd)
                 WHERE id = CAST(:id AS uuid)
                 RETURNING CAST(session_json(sessions) AS text)",
                &[
                    ("id", p(id)),
                    ("summary", p(summary)),
                    ("cost", cost_usd.map(|c| c.to_string())),
                ],
            )
            .await?,
        )
    })
}

pub async fn sessions(db: &Db, ctx: Ctx, project: Option<Uuid>) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "SELECT CAST(COALESCE(jsonb_agg(session_json(s) ORDER BY s.started_at DESC), '[]') AS text)
                 FROM (SELECT * FROM sessions
                   WHERE CAST(:project AS uuid) IS NULL OR project_id = CAST(:project AS uuid)
                   ORDER BY started_at DESC LIMIT 50) s",
                &[("project", project.map(|u| u.to_string()))],
            )
            .await?,
        )
    })
}

// ---------- Today ----------

/// The member's local date, from their time zone.
const TODAY: &str =
    "CAST(now() AT TIME ZONE (SELECT time_zone FROM members WHERE id = CAST(:me AS uuid)) AS date)";

/// Today's plan (or `day`'s). The first look at a day with no plan carries
/// over the unfinished items of the last planned day.
pub async fn day_plan(db: &Db, ctx: Ctx, day: Option<&str>) -> Result<Value> {
    in_ws!(db, ctx, |tx| async { plan(tx, ctx, day).await })
}

async fn plan(tx: &mut dyn Tx, ctx: Ctx, day: Option<&str>) -> Result<Value> {
    let params = [("me", p(ctx.me)), ("day", day.map(str::to_owned))];
    tx.exec(
        &format!(
            "WITH d AS (SELECT COALESCE(CAST(:day AS date), {TODAY}) AS day),
               last AS (SELECT max(dp.day) AS day FROM day_plan dp, d WHERE dp.day < d.day)
             INSERT INTO day_plan (day, issue_id, slot, ord, carried)
             SELECT d.day, dp.issue_id, dp.slot, dp.ord, dp.carried + 1
             FROM day_plan dp JOIN issues i ON i.id = dp.issue_id
               JOIN projects pr ON pr.id = i.project_id, d, last
             WHERE dp.day = last.day AND i.status NOT IN ('done', 'dropped')
               AND pr.stage NOT IN {SHELVED}
               AND NOT EXISTS (SELECT 1 FROM day_plan x WHERE x.day = d.day)"
        ),
        &params,
    )
    .await?;
    json(
        tx.query(
            &format!(
                "WITH d AS (SELECT COALESCE(CAST(:day AS date), {TODAY}) AS day)
                 SELECT CAST(jsonb_build_object('day', d.day, 'items', COALESCE((
                   SELECT jsonb_agg(jsonb_build_object('issueId', dp.issue_id, 'slot', dp.slot,
                     'carried', dp.carried, 'key', i.key, 'summary', i.summary, 'status', i.status,
                     'projectId', i.project_id) ORDER BY dp.slot, dp.ord)
                   FROM day_plan dp JOIN issues i ON i.id = dp.issue_id
                     JOIN projects pr ON pr.id = i.project_id
                   WHERE dp.day = d.day AND pr.stage NOT IN {SHELVED}), '[]')) AS text)
                 FROM d"
            ),
            &params,
        )
        .await?,
    )
}

/// Replace `day`'s plan with `items` (`[{issueId, slot}]`, in order). Items
/// already planned keep their carried count.
pub async fn set_day_plan(db: &Db, ctx: Ctx, day: Option<&str>, items: &Value) -> Result<Value> {
    let Some(list) = items.as_array() else {
        return Err(bad("items must be an array"));
    };
    for it in list {
        only(it, &["issueId", "slot"])?;
    }
    in_ws!(db, ctx, |tx| async {
        let params = [
            ("me", p(ctx.me)),
            ("day", day.map(str::to_owned)),
            ("items", p(items)),
        ];
        tx.exec(
            &format!(
                "WITH d AS (SELECT COALESCE(CAST(:day AS date), {TODAY}) AS day),
                   x AS (SELECT CAST(e->>'issueId' AS uuid) AS issue_id, COALESCE(e->>'slot', 'must') AS slot,
                     CAST(n AS integer) AS ord
                     FROM jsonb_array_elements(CAST(:items AS jsonb)) WITH ORDINALITY AS t(e, n)),
                   gone AS (DELETE FROM day_plan dp USING d
                     WHERE dp.day = d.day AND dp.issue_id NOT IN (SELECT issue_id FROM x))
                 INSERT INTO day_plan (day, issue_id, slot, ord)
                 SELECT d.day, x.issue_id, x.slot, x.ord FROM x, d
                 ON CONFLICT (workspace_id, day, issue_id) DO UPDATE SET slot = EXCLUDED.slot, ord = EXCLUDED.ord"
            ),
            &params,
        )
        .await?;
        plan(tx, ctx, day).await
    })
}

// ---------- Home, standup, brief ----------

/// What needs the human, today's plan, and the active projects with their
/// pulse (idle days against each project's own window).
pub async fn home(db: &Db, ctx: Ctx, day: Option<&str>) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        let today = plan(tx, ctx, day).await?;
        let mut v: Value = json(
            tx.query(
                &format!(
                    "WITH d AS (SELECT COALESCE(CAST(:day AS date), {TODAY}) AS day)
                 SELECT CAST(jsonb_build_object(
                   'needsYou', COALESCE((SELECT jsonb_agg(jsonb_build_object('issueId', i.id, 'key', i.key,
                       'summary', i.summary, 'step', i.needs_step, 'choices', i.needs_choices,
                       'where', COALESCE(i.needs_where, ''), 'since', iso(waiting_since(i)), 'projectId', i.project_id,
                       'project', p.name) ORDER BY COALESCE(i.needs_where, ''), i.rank)
                     FROM issues i JOIN projects p ON p.id = i.project_id
                     WHERE i.status = 'needs_you' AND p.stage NOT IN {SHELVED}), '[]'),
                   'verify', COALESCE((SELECT jsonb_agg(jsonb_build_object('issueId', i.id, 'key', i.key,
                       'summary', i.summary, 'projectId', i.project_id, 'project', p.name) ORDER BY i.updated_at)
                     FROM issues i JOIN projects p ON p.id = i.project_id
                     WHERE i.status = 'verify' AND p.stage NOT IN {SHELVED}), '[]'),
                   'reviews', COALESCE((SELECT jsonb_agg(review_json(g) ORDER BY g.ref) FROM github_prs g WHERE g.waits), '[]'),
                   'doing', COALESCE((SELECT jsonb_agg(doing_json(i) || jsonb_build_object('project', p.name)
                       ORDER BY i.updated_at)
                     FROM issues i JOIN projects p ON p.id = i.project_id
                     WHERE i.status = 'doing' AND p.stage NOT IN {SHELVED}), '[]'),
                   'projects', COALESCE((SELECT jsonb_agg(project_json(p) || jsonb_build_object(
                       'idle', (d.day - CAST(p.active_at AS date)),
                       'stale', (d.day - CAST(p.active_at AS date)) >= p.idle_days,
                       'open', (SELECT count(*) FROM issues i WHERE i.project_id = p.id AND i.status NOT IN ('done', 'dropped')),
                       'sessionsToday', (SELECT count(*) FROM sessions s WHERE s.project_id = p.id AND CAST(s.started_at AS date) = d.day),
                       'nextMilestone', (SELECT milestone_json(m) FROM milestones m WHERE m.project_id = p.id AND m.state = 'open'
                         ORDER BY m.due NULLS LAST, m.name LIMIT 1))
                     ORDER BY p.active_at DESC)
                     FROM projects p WHERE p.stage IN ('exploring', 'building', 'shipped')), '[]'),
                   'milestones', COALESCE((SELECT jsonb_agg(x.v ORDER BY x.due NULLS LAST, x.name)
                     FROM (SELECT milestone_json(m) || jsonb_build_object('project', p.name, 'dueIn', m.due - d.day,
                         'progress', milestone_progress(m.id)) AS v, m.due, m.name
                       FROM milestones m JOIN projects p ON p.id = m.project_id
                       WHERE m.state = 'open' AND p.stage IN ('exploring', 'building', 'shipped')
                       ORDER BY m.due NULLS LAST, m.name LIMIT 30) x), '[]'),
                   'waking', COALESCE((SELECT jsonb_agg(project_json(p)) FROM projects p
                     WHERE p.stage = 'paused' AND p.wake_on <= d.day), '[]'),
                   'ideas', (SELECT count(*) FROM projects p WHERE p.stage = 'spark'),
                   'shelf', jsonb_build_object(
                     'paused', (SELECT count(*) FROM projects p WHERE p.stage = 'paused'),
                     'abandoned', (SELECT count(*) FROM projects p WHERE p.stage = 'abandoned'),
                     'retired', (SELECT count(*) FROM projects p WHERE p.stage = 'retired'))
                 ) AS text) FROM d"
                ),
                &[("me", p(ctx.me)), ("day", day.map(str::to_owned))],
            )
            .await?,
        )?;
        v["today"] = today;
        Ok(v)
    })
}

/// Pull requests as agents get them: without the title, which anyone who can
/// open one writes.
fn untitled(reviews: &mut Value) {
    for r in reviews.as_array_mut().into_iter().flatten() {
        if let Some(r) = r.as_object_mut() {
            r.remove("title");
        }
    }
}

/// A milestone due within this many days with open work gets a word in the standup, and its tasks come sooner in
/// `whats_next`. rules.ts uses the same number.
const DUE_SOON: i64 = 7;

/// What to do about an open milestone, and why, when there is something to decide.
fn milestone_advice(m: &Value) -> Option<(&'static str, String)> {
    let name = m["name"].as_str().unwrap_or("");
    let total = m["progress"]["total"].as_i64().unwrap_or(0);
    let open = total - m["progress"]["done"].as_i64().unwrap_or(0);
    if total > 0 && open == 0 {
        return Some(("close it", format!("every task of {name} is done")));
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

/// What the standup says about each project.
const STANDUP_PROJECT: &[&str] = &[
    "id",
    "key",
    "name",
    "stage",
    "stageNote",
    "wakeOn",
    "activeAt",
    "idle",
    "idleDays",
    "stale",
    "open",
    "sessionsToday",
    "nextMilestone",
];

/// What the daily standup reads: home, plus a recommendation for each
/// milestone that needs a decision, each stale project and each paused project
/// due to wake.
pub async fn standup(db: &Db, ctx: Ctx, day: Option<&str>) -> Result<Value> {
    let mut h = home(db, ctx, day).await?;
    let mut recs = Vec::new();
    for m in h["milestones"].as_array().into_iter().flatten() {
        if let Some((action, why)) = milestone_advice(m) {
            recs.push(json!({
                "projectId": m["projectId"], "project": m["project"], "milestone": m["name"], "due": m["due"],
                "recommend": action, "why": why,
            }));
        }
    }
    for p in h["projects"].as_array().into_iter().flatten() {
        if p["stale"] == true {
            let open = p["open"].as_i64().unwrap_or(0);
            let (action, why) = if open == 0 {
                ("retire or ship", "nothing open")
            } else if p["stage"] == "exploring" {
                ("abandon or pause", "an idle experiment")
            } else {
                ("pause", "idle past its window with open work")
            };
            recs.push(json!({
                "projectId": p["id"], "project": p["name"], "idleDays": p["idle"],
                "window": p["idleDays"], "recommend": action, "why": why,
            }));
        }
    }
    for p in h["waking"].as_array().into_iter().flatten() {
        recs.push(json!({
            "projectId": p["id"], "project": p["name"], "recommend": "revive or re-pause",
            "why": format!("wake date {} reached", p["wakeOn"].as_str().unwrap_or("")),
        }));
    }
    h["recommendations"] = Value::Array(recs);
    untitled(&mut h["reviews"]);
    // Briefs and rules come with checkin; here they would grow with every project.
    for list in ["projects", "waking"] {
        for p in h[list].as_array_mut().into_iter().flatten() {
            if let Some(p) = p.as_object_mut() {
                p.retain(|k, _| STANDUP_PROJECT.contains(&k.as_str()));
            }
        }
    }
    Ok(h)
}

/// A project's brief for an agent: what it is, stage, rules, places,
/// milestones, tracks, where the last session stopped, what needs the human,
/// what they answered, what is in Doing and the next ready work.
pub async fn brief(db: &Db, ctx: Ctx, project: Uuid) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        let mut v: Value = json(
            tx.query(
                &format!("WITH d AS (SELECT {TODAY} AS day)
                 SELECT CAST(jsonb_build_object(
                   'project', jsonb_build_object('id', p.id, 'key', p.key, 'name', p.name, 'stage', p.stage,
                     'stageNote', p.stage_note, 'brief', p.brief, 'rules', p.rules),
                   'places', COALESCE((SELECT jsonb_agg(place_json(x)) FROM places x WHERE x.project_id = p.id), '[]'),
                   'milestones', COALESCE((SELECT jsonb_agg(milestone_json(m) || jsonb_build_object('dueIn', m.due - d.day,
                       'progress', milestone_progress(m.id)) ORDER BY m.due NULLS LAST, m.name)
                     FROM milestones m WHERE m.project_id = p.id AND m.state = 'open'), '[]'),
                   'tracks', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) ORDER BY t.ord)
                     FROM tracks t WHERE t.project_id = p.id AND t.state = 'active'), '[]'),
                   'lastSession', (SELECT jsonb_build_object('agent', s.agent, 'model', s.model, 'branch', s.branch,
                       'device', s.device, 'endedAt', iso(s.ended_at), 'summary', left(s.summary, 2000))
                     FROM sessions s WHERE s.project_id = p.id AND s.ended_at IS NOT NULL AND s.summary <> ''
                     ORDER BY s.ended_at DESC LIMIT 1),
                   'needsYou', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', i.key, 'summary', i.summary,
                     'step', i.needs_step, 'choices', i.needs_choices, 'where', i.needs_where,
                     'since', iso(waiting_since(i))) ORDER BY i.rank)
                     FROM issues i WHERE i.project_id = p.id AND i.status = 'needs_you'), '[]'),
                   'answered', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', i.key, 'summary', i.summary)
                     || i.answered ORDER BY i.answered->>'at')
                     FROM issues i WHERE i.project_id = p.id AND i.answered IS NOT NULL), '[]'),
                   'doing', COALESCE((SELECT jsonb_agg(doing_json(i) ORDER BY i.updated_at DESC)
                     FROM issues i WHERE i.project_id = p.id AND i.status = 'doing'), '[]'),
                   'reviews', COALESCE((SELECT jsonb_agg(v ORDER BY v->>'url')
                     FROM github_prs g, review_json(g) v WHERE g.waits AND v->>'projectId' = CAST(p.id AS text)), '[]')
                 ) AS text)
                 FROM projects p, d WHERE p.id = CAST(:id AS uuid)"),
                &[("id", p(project)), ("me", p(ctx.me))],
            )
            .await?,
        )?;
        let next = ready(tx, ctx, Some(project), 5, true).await?;
        untitled(&mut v["reviews"]);
        v["next"] = next["items"].clone();
        v["blocked"] = next["blocked"].clone();
        Ok(v)
    })
}

/// Normalise a git remote: `git@github.com:o/r.git`, `https://github.com/o/r`
/// and `ssh://git@github.com/o/r.git` all become `github.com/o/r`.
pub fn normalize_remote(r: &str) -> String {
    let r = r.trim().trim_end_matches('/');
    let r = r.strip_suffix(".git").unwrap_or(r);
    let r = r.split_once("://").map(|(_, rest)| rest).unwrap_or(r);
    let r = r.rsplit_once('@').map(|(_, rest)| rest).unwrap_or(r);
    // scp-like "host:owner/repo"
    let r = match r.split_once(':') {
        Some((host, path)) if !path.starts_with('/') && !host.contains('/') => {
            format!("{host}/{path}")
        }
        _ => r.to_owned(),
    };
    r.to_ascii_lowercase()
}

/// Find the project for a repo: by git remote first (the same on every
/// device), then by local path on this device.
pub async fn find_project(
    db: &Db,
    ctx: Ctx,
    remote: Option<&str>,
    path: Option<&str>,
    device: Option<&str>,
) -> Result<Option<Uuid>> {
    let remote = remote.map(normalize_remote);
    in_ws!(db, ctx, |tx| async {
        let id = tx
            .query(
                "SELECT CAST(x.project_id AS text) FROM places x
                 WHERE (x.kind = 'git' AND lower(x.location) = :remote)
                    OR (x.kind = 'local' AND (x.location = :path OR x.paths->>CAST(:device AS text) = :path))
                 ORDER BY (x.kind = 'git') DESC LIMIT 1",
                &[
                    ("remote", remote.clone()),
                    ("path", path.map(str::to_owned)),
                    ("device", device.map(str::to_owned)),
                ],
            )
            .await?;
        Ok(id.and_then(|s| s.parse().ok()))
    })
}

/// A project by id, key or name (case-insensitive).
pub async fn resolve_project(db: &Db, ctx: Ctx, r: &str) -> Result<Uuid> {
    in_ws!(db, ctx, |tx| async {
        let id = tx
            .query(
                "SELECT CAST(id AS text) FROM projects
                 WHERE CAST(id AS text) = :r OR upper(key) = upper(:r) OR lower(name) = lower(:r)
                 ORDER BY (CAST(id AS text) = :r) DESC, (upper(key) = upper(:r)) DESC LIMIT 1",
                &[("r", p(r.trim()))],
            )
            .await?;
        id.and_then(|s| s.parse().ok())
            .ok_or_else(|| bad(format!("no project called {r}")))
    })
}

/// An issue by id, key or an earlier key (a re-keyed import's Jira key).
pub async fn resolve_issue(db: &Db, ctx: Ctx, r: &str) -> Result<Uuid> {
    in_ws!(db, ctx, |tx| async {
        let id = tx
            .query(
                "SELECT CAST(id AS text) FROM issues
                 WHERE CAST(id AS text) = :r OR upper(key) = upper(:r) OR aliases @> ARRAY[upper(:r)]
                 ORDER BY (upper(key) = upper(:r)) DESC, updated_at DESC LIMIT 1",
                &[("r", p(r.trim()))],
            )
            .await?;
        id.and_then(|s| s.parse().ok())
            .ok_or_else(|| bad(format!("no task {r}")))
    })
}

/// A track by id or name within a project, created when `create` and missing.
pub async fn resolve_track(
    db: &Db,
    ctx: Ctx,
    project: Uuid,
    r: &str,
    create: bool,
) -> Result<Uuid> {
    in_ws!(db, ctx, |tx| async {
        let id = tx
            .query(
                "SELECT CAST(id AS text) FROM tracks WHERE project_id = CAST(:project AS uuid)
                   AND (CAST(id AS text) = :r OR lower(name) = lower(:r)) LIMIT 1",
                &[("project", p(project)), ("r", p(r.trim()))],
            )
            .await?;
        if let Some(id) = id.and_then(|s| s.parse().ok()) {
            return Ok(id);
        }
        if !create {
            return Err(bad(format!("no track called {r}")));
        }
        let id: Value = json(
            tx.query(
                "INSERT INTO tracks (project_id, name, ord)
                 VALUES (CAST(:project AS uuid), :r,
                   (SELECT COALESCE(max(ord) + 1, 0) FROM tracks WHERE project_id = CAST(:project AS uuid)))
                 RETURNING CAST(to_json(id) AS text)",
                &[("project", p(project)), ("r", p(r.trim()))],
            )
            .await?,
        )?;
        id.as_str()
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| Error::Other("bad track id".into()))
    })
}

/// Ready work with nothing in its way, best first: today's plan, then
/// high priority, then a milestone due soon or late, then rank. `{items, blocked}`, where `blocked` counts the ready
/// tasks left out because another task must finish first.
pub async fn whats_next(db: &Db, ctx: Ctx, project: Option<Uuid>, limit: i64) -> Result<Value> {
    in_ws!(db, ctx, |tx| ready(tx, ctx, project, limit, false))
}

/// `whats_next`, optionally on a shelved project too (someone checked in to it).
async fn ready(
    tx: &mut dyn Tx,
    ctx: Ctx,
    project: Option<Uuid>,
    limit: i64,
    shelved: bool,
) -> Result<Value> {
    json(
        tx.query(
            &format!(
                "WITH d AS (SELECT {TODAY} AS day),
                   r AS (SELECT i.*, p.name AS project, EXISTS (SELECT 1 FROM issue_links l JOIN issues o ON o.id = l.from_id
                       WHERE l.to_id = i.id AND l.kind = 'blocks' AND o.status NOT IN ('done', 'dropped')) AS blocked
                     FROM issues i JOIN projects p ON p.id = i.project_id
                     WHERE i.status = 'ready' AND (CAST(:shelved AS boolean) OR p.stage IN ('exploring', 'building', 'shipped'))
                       AND (CAST(:project AS uuid) IS NULL OR i.project_id = CAST(:project AS uuid)))
                 SELECT CAST(jsonb_build_object(
                   'items', COALESCE((SELECT jsonb_agg(x) FROM (
                     SELECT jsonb_build_object('key', r.key, 'type', r.type, 'summary', r.summary, 'priority', r.priority,
                       'project', r.project, 'track', t.name, 'milestone', ms.name, 'due', ms.due,
                       'planned', dp.slot, 'answered', r.answered) AS x
                     FROM r LEFT JOIN tracks t ON t.id = r.track_id
                       LEFT JOIN milestones ms ON ms.id = r.milestone_id AND ms.state = 'open'
                       LEFT JOIN day_plan dp ON dp.issue_id = r.id AND dp.day = (SELECT day FROM d)
                     WHERE NOT r.blocked
                     ORDER BY (dp.slot = 'must') DESC NULLS LAST, (dp.slot IS NOT NULL) DESC,
                       (r.priority IN ('highest', 'high')) DESC,
                       CASE WHEN ms.due <= (SELECT day FROM d) + {DUE_SOON} THEN ms.due END NULLS LAST, r.rank
                     LIMIT CAST(:limit AS integer)) n), '[]'),
                   'blocked', (SELECT count(*) FROM r WHERE r.blocked)) AS text)"
            ),
            &[
                ("me", p(ctx.me)),
                ("project", project.map(|u| u.to_string())),
                ("shelved", p(shelved)),
                ("limit", p(limit.clamp(1, 50))),
            ],
        )
        .await?,
    )
}

/// Words in a task's title, description, notes or work log, or its key (an
/// earlier one too); optional project, milestone (by name or id) and statuses. `{total, items}`: `total`
/// counts every match, `items` holds the first `limit`.
pub async fn search(
    db: &Db,
    ctx: Ctx,
    text: &str,
    project: Option<Uuid>,
    milestone: Option<&str>,
    statuses: &[String],
    limit: i64,
) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH m AS (
                   SELECT i.*, p.name AS project, ms.name AS milestone,
                     (upper(i.key) = upper(:text)) AS is_key, (i.aliases @> ARRAY[upper(:text)]) AS was_key
                   FROM issues i JOIN projects p ON p.id = i.project_id LEFT JOIN milestones ms ON ms.id = i.milestone_id
                   WHERE (CAST(:project AS uuid) IS NULL OR i.project_id = CAST(:project AS uuid))
                     AND (CAST(:milestone AS text) IS NULL OR CAST(ms.id AS text) = :milestone OR lower(ms.name) = lower(:milestone))
                     AND (jsonb_array_length(CAST(:statuses AS jsonb)) = 0
                       OR i.status IN (SELECT jsonb_array_elements_text(CAST(:statuses AS jsonb))))
                     AND (:text = '' OR upper(i.key) = upper(:text) OR i.aliases @> ARRAY[upper(:text)]
                       OR (SELECT bool_and(position(w IN said) > 0)
                         FROM (SELECT lower(i.summary || ' ' || i.description || ' ' || array_to_string(i.labels, ' ') || ' ' || COALESCE(
                             (SELECT string_agg(c.body, ' ') FROM comments c WHERE c.issue_id = i.id), '')) AS said) s,
                           regexp_split_to_table(lower(:text), '\\s+') w)))
                 SELECT CAST(jsonb_build_object('total', (SELECT count(*) FROM m), 'items', COALESCE((
                   SELECT jsonb_agg(x) FROM (
                     SELECT jsonb_build_object('key', m.key, 'type', m.type, 'summary', m.summary,
                       'status', m.status, 'project', m.project, 'milestone', m.milestone)
                       || CASE WHEN m.aliases = '{}' THEN '{}' ELSE jsonb_build_object('aliases', to_jsonb(m.aliases)) END AS x
                     FROM m ORDER BY is_key DESC, was_key DESC, m.updated_at DESC
                     LIMIT CAST(:limit AS integer)) n), '[]')) AS text)",
                &[
                    ("text", p(text.trim())),
                    ("project", project.map(|u| u.to_string())),
                    ("milestone", milestone.map(|m| m.trim().to_owned())),
                    ("statuses", p(json!(statuses))),
                    ("limit", p(limit.clamp(1, 50))),
                ],
            )
            .await?,
        )
    })
}

// ---------- Access tokens ----------

pub const TOKEN_PREFIX: &str = "pvt_";

/// SHA-256 of a token, hex. Done in SQL (pgcrypto-free `sha256()`, PG 11+).
const HASH: &str = "encode(sha256(convert_to(:token, 'UTF8')), 'hex')";

/// A new token for the caller; the secret is returned once.
pub async fn create_token(db: &Db, ctx: Ctx, name: &str, scope: &str) -> Result<Value> {
    let secret = format!(
        "{TOKEN_PREFIX}{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    );
    in_ws!(db, ctx, |tx| async {
        let mut v: Value = json(
            tx.query(
                &format!(
                    "INSERT INTO api_tokens (member_id, name, scope, token_hash)
                 VALUES (CAST(:me AS uuid), :name, :scope, {HASH})
                 RETURNING CAST(jsonb_build_object('id', id, 'name', name, 'scope', scope,
                   'createdAt', iso(created_at)) AS text)"
                ),
                &[
                    ("me", p(ctx.me)),
                    ("name", p(name)),
                    ("scope", p(scope)),
                    ("token", p(&secret)),
                ],
            )
            .await?,
        )?;
        v["token"] = Value::String(secret.clone());
        Ok(v)
    })
}

pub async fn list_tokens(db: &Db, ctx: Ctx) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "SELECT CAST(COALESCE(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'scope', scope,
                   'createdAt', iso(created_at), 'lastUsedAt', iso(last_used_at), 'signedIn', client_id IS NOT NULL)
                   ORDER BY created_at DESC), '[]') AS text)
                 FROM api_tokens WHERE revoked_at IS NULL AND token_hash IS NOT NULL
                   AND (refresh_expires_at IS NULL OR refresh_expires_at > now()) AND member_id = CAST(:me AS uuid)",
                &[("me", p(ctx.me))],
            )
            .await?,
        )
    })
}

pub async fn revoke_token(db: &Db, ctx: Ctx, id: Uuid) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        let n = tx
            .exec(
                "UPDATE api_tokens SET revoked_at = now()
                 WHERE id = CAST(:id AS uuid) AND member_id = CAST(:me AS uuid) AND revoked_at IS NULL",
                &[("id", p(id)), ("me", p(ctx.me))],
            )
            .await?;
        if n == 0 { Err(Error::NotFound) } else { Ok(()) }
    })
}

/// Who a bearer token belongs to (admin lookup: the token picks the
/// workspace), whether made in Settings or by OAuth sign-in. Returns the
/// context, whether it may write, and whether this is its first use.
pub async fn token_ctx(db: &Db, token: &str) -> Result<Option<(Ctx, bool, bool)>> {
    if !token.starts_with(TOKEN_PREFIX) && !token.starts_with(oauth::ACCESS_PREFIX) {
        return Ok(None);
    }
    let row = db
        .query(
            &format!(
                "UPDATE api_tokens SET last_used_at = now()
             WHERE (token_hash = {HASH} OR (prev_token_hash = {HASH} AND refreshed_at > now() - interval '{} seconds'))
               AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
             RETURNING CAST(json_build_object('ws', workspace_id, 'me', member_id, 'agent', json_build_object('token', id),
               'write', scope = 'write',
               'first', (SELECT o.last_used_at IS NULL FROM api_tokens o WHERE o.id = api_tokens.id)) AS text)",
                oauth::GRACE_SECS
            ),
            &[("token", p(token))],
        )
        .await?;
    let Some(row) = row else { return Ok(None) };
    let v: Value = json(Some(row))?;
    let ctx: Ctx = serde_json::from_value(v.clone())
        .map_err(|e| Error::Other(format!("bad token row: {e}")))?;
    Ok(Some((ctx, v["write"] == true, v["first"] == true)))
}

/// The caller's time zone (IANA name), e.g. `Asia/Bangkok`.
pub async fn set_time_zone(db: &Db, ctx: Ctx, tz: &str) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        // Validate against Postgres' list so `now() AT TIME ZONE` can't fail later.
        let ok = tx
            .query(
                "SELECT CAST(EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = :tz) AS text)",
                &[("tz", p(tz))],
            )
            .await?;
        if ok.as_deref() != Some("true") {
            return Err(bad(format!("unknown time zone {tz}")));
        }
        tx.exec(
            "UPDATE members SET time_zone = :tz WHERE id = CAST(:me AS uuid)",
            &[("tz", p(tz)), ("me", p(ctx.me))],
        )
        .await?;
        Ok(())
    })
}

/// Pull `key` from a JSON object as a project/issue reference string.
pub fn str_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// An `issue_detail` inside an existing transaction (for MCP replies).
pub async fn detail_in(tx: &mut dyn Tx, id: Uuid) -> Result<Value> {
    detail(tx, id).await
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

/// Fill in a session's project and where it runs (at check-in).
pub async fn update_session(db: &Db, ctx: Ctx, id: Uuid, patch: &Value) -> Result<Value> {
    only(
        patch,
        &["agent", "model", "repo", "branch", "device", "projectId"],
    )?;
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "WITH j AS (SELECT CAST(:patch AS jsonb) AS b)
                 UPDATE sessions SET
                   agent = COALESCE(NULLIF(b->>'agent', ''), agent),
                   model = COALESCE(NULLIF(b->>'model', ''), model),
                   repo = COALESCE(NULLIF(b->>'repo', ''), repo),
                   branch = COALESCE(NULLIF(b->>'branch', ''), branch),
                   device = COALESCE(NULLIF(b->>'device', ''), device),
                   project_id = COALESCE(CAST(b->>'projectId' AS uuid), project_id)
                 FROM j WHERE id = CAST(:id AS uuid) AND member_id = CAST(:me AS uuid) AND ended_at IS NULL
                 RETURNING CAST(session_json(sessions) AS text)",
                &[("patch", p(patch)), ("id", p(id)), ("me", p(ctx.me))],
            )
            .await?,
        )
    })
}

/// Projects in a few words each, for agents choosing one.
pub async fn project_list(db: &Db, ctx: Ctx, stages: &[&str]) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "SELECT CAST(COALESCE(jsonb_agg(jsonb_build_object('key', p.key, 'name', p.name, 'stage', p.stage)
                   ORDER BY p.active_at DESC), '[]') AS text)
                 FROM projects p WHERE jsonb_array_length(CAST(:stages AS jsonb)) = 0
                   OR p.stage IN (SELECT jsonb_array_elements_text(CAST(:stages AS jsonb)))",
                &[("stages", p(json!(stages)))],
            )
            .await?,
        )
    })
}

// ---------- Ranking and clean-up (MCP) ----------

/// A rank above every open task in `project`, so new work an agent captures
/// lands at the top of its column instead of under imported tasks.
pub async fn top_rank(db: &Db, ctx: Ctx, project: Uuid) -> Result<f64> {
    in_ws!(db, ctx, |tx| async {
        let v: Value = json(
            tx.query(
                "SELECT CAST(to_jsonb(COALESCE(min(rank), 1000) - 1000) AS text) FROM issues
                 WHERE project_id = CAST(:project AS uuid) AND status NOT IN ('done', 'dropped')",
                &[("project", p(project))],
            )
            .await?,
        )?;
        v.as_f64().ok_or_else(|| Error::Other("bad rank".into()))
    })
}

/// A rank just before (or after) `target` in its project: halfway to its
/// neighbour, or 1000 past it at the end.
pub async fn rank_beside(db: &Db, ctx: Ctx, target: Uuid, before: bool) -> Result<f64> {
    let (cmp, agg, step) = if before {
        ("<", "max", "-")
    } else {
        (">", "min", "+")
    };
    in_ws!(db, ctx, |tx| async {
        let v: Value = json(
            tx.query(
                &format!(
                    "SELECT CAST(to_jsonb(COALESCE(
                       (SELECT ({agg}(o.rank) + t.rank) / 2 FROM issues o
                        WHERE o.project_id = t.project_id AND o.id <> t.id AND o.rank {cmp} t.rank),
                       t.rank {step} 1000)) AS text)
                     FROM issues t WHERE t.id = CAST(:id AS uuid)"
                ),
                &[("id", p(target))],
            )
            .await?,
        )?;
        v.as_f64().ok_or_else(|| Error::Other("bad rank".into()))
    })
}

/// Remove one reference from a task.
pub async fn remove_ref(db: &Db, ctx: Ctx, issue: Uuid, id: Uuid) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        let n = tx
            .exec(
                "DELETE FROM issue_refs WHERE id = CAST(:id AS uuid) AND issue_id = CAST(:issue AS uuid)",
                &[("id", p(id)), ("issue", p(issue))],
            )
            .await?;
        if n == 0 { Err(Error::NotFound) } else { Ok(()) }
    })
}

/// Remove a reference from a task by its URL (any kind).
pub async fn delete_ref(db: &Db, ctx: Ctx, issue: Uuid, url: &str) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        let n = tx
            .exec(
                "DELETE FROM issue_refs WHERE issue_id = CAST(:issue AS uuid) AND url = :url",
                &[("issue", p(issue)), ("url", p(url.trim()))],
            )
            .await?;
        if n == 0 {
            Err(bad(format!("no link {url} on that task")))
        } else {
            Ok(())
        }
    })
}

/// Remove a project's place by its location (path, URL or remote), or just
/// one device's path from a local or synced place.
pub async fn remove_place(
    db: &Db,
    ctx: Ctx,
    project: Uuid,
    location: &str,
    device: Option<&str>,
) -> Result<Value> {
    let git = normalize_remote(location);
    in_ws!(db, ctx, |tx| async {
        let params = [
            ("project", p(project)),
            ("loc", p(location.trim())),
            ("git", p(&git)),
            ("device", device.map(str::to_owned)),
        ];
        let matches = "project_id = CAST(:project AS uuid)
            AND (location = :loc OR (kind = 'git' AND lower(location) = :git))";
        let n = match device {
            // Drop this device's path; drop the place too when no path is left.
            Some(_) => {
                let n = tx
                    .exec(
                        &format!(
                            "UPDATE places SET paths = paths - CAST(:device AS text)
                             WHERE {matches} AND paths ? CAST(:device AS text)"
                        ),
                        &params,
                    )
                    .await?;
                tx.exec(
                    &format!(
                        "DELETE FROM places WHERE {matches} AND kind IN ('local', 'synced')
                         AND paths = '{{}}' AND location = :loc"
                    ),
                    &params,
                )
                .await?;
                n
            }
            None => {
                tx.exec(&format!("DELETE FROM places WHERE {matches}"), &params)
                    .await?
            }
        };
        if n == 0 {
            return Err(bad(format!("no place {location} in that project")));
        }
        Ok(json!({ "removed": n }))
    })
}

/// Remove an artifact by id or name within a project.
pub async fn remove_artifact(db: &Db, ctx: Ctx, project: Uuid, r: &str) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        let n = tx
            .exec(
                "DELETE FROM artifacts WHERE project_id = CAST(:project AS uuid)
                   AND (CAST(id AS text) = :r OR lower(name) = lower(:r))",
                &[("project", p(project)), ("r", p(r.trim()))],
            )
            .await?;
        if n == 0 {
            Err(bad(format!("no artifact {r} in that project")))
        } else {
            Ok(())
        }
    })
}

/// A project's key and stage (for guarding a delete).
pub async fn project_head(db: &Db, ctx: Ctx, id: Uuid) -> Result<Value> {
    in_ws!(db, ctx, |tx| async {
        json(
            tx.query(
                "SELECT CAST(jsonb_build_object('key', key, 'name', name, 'stage', stage,
                   'tasks', (SELECT count(*) FROM issues i WHERE i.project_id = p.id)) AS text)
                 FROM projects p WHERE id = CAST(:id AS uuid)",
                &[("id", p(id))],
            )
            .await?,
        )
    })
}

#[cfg(test)]
mod tests {
    use super::normalize_remote;

    #[test]
    fn remotes_normalise() {
        for r in [
            "git@github.com:Cloudy-Native/lucid-harmony.git",
            "https://github.com/cloudy-native/lucid-harmony",
            "ssh://git@github.com/cloudy-native/lucid-harmony.git",
            "github.com/cloudy-native/lucid-harmony/",
        ] {
            assert_eq!(
                normalize_remote(r),
                "github.com/cloudy-native/lucid-harmony"
            );
        }
    }
}
