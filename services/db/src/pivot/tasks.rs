//! A task with its links, blocks and work log; ranking and search.
use super::*;

/// An issue with its notes and work log, references, blocks, builds and artifacts.
pub async fn issue_detail(db: &Db, ctx: Ctx, id: Uuid) -> Result<Value> {
    in_ws!(db, ctx, |tx| async { detail(tx, id).await })
}

pub(super) async fn detail(tx: &mut dyn Tx, id: Uuid) -> Result<Value> {
    json(
        tx.query(
            "SELECT CAST(issue_json(i) || jsonb_build_object(
               'comments', COALESCE((SELECT jsonb_agg(comment_json(c) ORDER BY c.created_at) FROM comments c WHERE c.issue_id = i.id), '[]'),
               'refs', COALESCE((SELECT jsonb_agg(ref_json(r) ORDER BY r.created_at) FROM issue_refs r WHERE r.issue_id = i.id), '[]'),
               'artifacts', COALESCE((SELECT jsonb_agg(artifact_json(a) ORDER BY a.created_at) FROM artifacts a WHERE a.issue_id = i.id), '[]'),
               'blocks', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'key', o.key, 'summary', o.summary, 'status', o.status))
                 FROM issue_links l JOIN issues o ON o.id = l.to_id WHERE l.from_id = i.id AND l.kind = 'blocks'), '[]'),
               'blockedBy', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'key', o.key, 'summary', o.summary, 'status', o.status))
                 FROM issue_links l JOIN issues o ON o.id = l.from_id WHERE l.to_id = i.id AND l.kind = 'blocks'), '[]'),
               'builds', COALESCE((SELECT jsonb_agg(build_json(b) ORDER BY b.created_at) FROM builds b WHERE b.issue_id = i.id), '[]')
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

/// An `issue_detail` inside an existing transaction (for MCP replies).
pub async fn detail_in(tx: &mut dyn Tx, id: Uuid) -> Result<Value> {
    detail(tx, id).await
}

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
