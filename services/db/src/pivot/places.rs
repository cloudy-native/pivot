//! Where a project's work lives.
use super::*;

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
