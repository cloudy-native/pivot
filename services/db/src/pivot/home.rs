//! Today, Home, the standup and what is next.
use super::*;

/// The member's local date, from their time zone.
pub(super) const TODAY: &str =
    "CAST(now() AT TIME ZONE (SELECT time_zone FROM members WHERE id = CAST(:me AS uuid)) AS date)";

/// Today's plan (or `day`'s). The first look at a day with no plan carries
/// over the unfinished items of the last planned day.
pub async fn day_plan(db: &Db, ctx: Ctx, day: Option<&str>) -> Result<Value> {
    in_ws!(db, ctx, |tx| async { plan(tx, ctx, day).await })
}

pub(super) async fn plan(tx: &mut dyn Tx, ctx: Ctx, day: Option<&str>) -> Result<Value> {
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
pub(super) fn untitled(reviews: &mut Value) {
    for r in reviews.as_array_mut().into_iter().flatten() {
        if let Some(r) = r.as_object_mut() {
            r.remove("title");
        }
    }
}

/// What the standup says about each project.
pub(super) const STANDUP_PROJECT: &[&str] = &[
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

/// Ready work with nothing in its way, best first: today's plan, then
/// high priority, then a milestone due soon or late, then rank. `{items, blocked}`, where `blocked` counts the ready
/// tasks left out because another task must finish first, or a build must pass.
pub async fn whats_next(db: &Db, ctx: Ctx, project: Option<Uuid>, limit: i64) -> Result<Value> {
    in_ws!(db, ctx, |tx| ready(tx, ctx, project, limit, false))
}

/// `whats_next`, optionally on a shelved project too (someone checked in to it).
pub(super) async fn ready(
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
                       WHERE l.to_id = i.id AND l.kind = 'blocks' AND o.status NOT IN ('done', 'dropped')) OR {UNBUILT} AS blocked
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
