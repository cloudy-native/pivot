//! Agent sessions.
use super::*;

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
