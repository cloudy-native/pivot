//! Projects and their tracks.
use super::*;

/// A plain message for a stage that isn't one (instead of the check constraint).
pub(super) fn stage_ok(v: &Value) -> Result<()> {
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
pub(super) fn badge(v: &Value) -> Result<()> {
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
