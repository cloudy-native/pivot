//! Outputs worth finding again.
use super::*;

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
