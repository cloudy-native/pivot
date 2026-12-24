//! Access tokens and the time zone.
use super::*;

pub const TOKEN_PREFIX: &str = "pvt_";

/// SHA-256 of a token, hex. Done in SQL (pgcrypto-free `sha256()`, PG 11+).
pub(super) const HASH: &str = "encode(sha256(convert_to(:token, 'UTF8')), 'hex')";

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
