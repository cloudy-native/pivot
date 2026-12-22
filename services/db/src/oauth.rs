//! OAuth grants for MCP clients: the one-time code, and the access and refresh
//! tokens it turns into. A grant is a row of `api_tokens`, written inside the
//! workspace of the person who allowed it; every token it ever yields finds
//! its workspace through that row and nothing in the request.

use crate::{Db, Result, Tx, finish, json, p, repo::Ctx};
use serde_json::Value;
use uuid::Uuid;

pub const ACCESS_PREFIX: &str = "pvto_";
const REFRESH_PREFIX: &str = "pvtr_";
const CODE_PREFIX: &str = "pvtc_";

/// Access token lifetime, in seconds.
pub const ACCESS_SECS: u32 = 3600;
/// A connection unused for this long has to be allowed again.
const REFRESH_DAYS: u32 = 90;
const CODE_MINUTES: u32 = 5;
/// How long the tokens before a refresh still work, so that a lost response
/// or a request already under way doesn't cut the client off.
pub const GRACE_SECS: u32 = 60;

fn secret(prefix: &str) -> String {
    format!(
        "{prefix}{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    )
}

/// SHA-256 of a parameter, hex, in SQL (as `pivot::HASH`).
fn hash(param: &str) -> String {
    format!("encode(sha256(convert_to(:{param}, 'UTF8')), 'hex')")
}

pub struct Approval<'a> {
    /// Shown in Settings.
    pub name: &'a str,
    /// "read" or "write".
    pub scope: &'a str,
    pub client_id: &'a str,
    pub redirect_uri: &'a str,
    /// PKCE S256 challenge.
    pub challenge: &'a str,
}

/// The caller lets an app in: returns the one-time code for it.
pub async fn approve(db: &Db, ctx: Ctx, a: &Approval<'_>) -> Result<String> {
    let code = secret(CODE_PREFIX);
    let mut tx = db.begin_ws(ctx.ws).await?;
    let r = async {
        // Approvals nobody came back for.
        tx.exec(
            "DELETE FROM api_tokens WHERE client_id IS NOT NULL AND token_hash IS NULL
               AND created_at < now() - interval '1 day'",
            &[],
        )
        .await?;
        tx.exec(
            &format!(
                "INSERT INTO api_tokens (member_id, name, scope, client_id, redirect_uri, code_challenge, code_hash)
                 VALUES (CAST(:me AS uuid), :name, :scope, :client, :redirect, :challenge, {})",
                hash("code")
            ),
            &[
                ("me", p(ctx.me)),
                ("name", p(a.name)),
                ("scope", p(a.scope)),
                ("client", p(a.client_id)),
                ("redirect", p(a.redirect_uri)),
                ("challenge", p(a.challenge)),
                ("code", p(&code)),
            ],
        )
        .await
    }
    .await;
    finish(tx, r).await?;
    Ok(code)
}

pub struct Tokens {
    pub access: String,
    pub refresh: String,
    /// "read" or "write".
    pub scope: String,
}

/// Which workspace a code or refresh token belongs to (owner lookup by hash).
/// Everything after it runs confined to that workspace.
async fn workspace_of(db: &Db, token: &str) -> Result<Option<Uuid>> {
    let ws = db
        .query(
            &format!(
                "SELECT CAST(workspace_id AS text) FROM api_tokens
                 WHERE {h} IN (code_hash, refresh_hash, prev_refresh_hash) AND revoked_at IS NULL",
                h = hash("token")
            ),
            &[("token", p(token))],
        )
        .await?;
    Ok(ws.and_then(|w| w.parse().ok()))
}

/// Exchange a one-time code. `None`: no such code, too old, used before, or
/// not this client's. A second use also ends what the first one started,
/// since one of the two was not the client.
pub async fn exchange(
    db: &Db,
    code: &str,
    client_id: &str,
    redirect_uri: &str,
    verifier: &str,
) -> Result<Option<Tokens>> {
    if !code.starts_with(CODE_PREFIX) {
        return Ok(None);
    }
    let Some(ws) = workspace_of(db, code).await? else {
        return Ok(None);
    };
    let mut tx = db.begin_ws(ws).await?;
    let r = async {
        let row = tx
            .query(
                &format!(
                    "SELECT CAST(jsonb_build_object('id', id, 'scope', scope, 'used', token_hash IS NOT NULL,
                       'ok', created_at > now() - interval '{CODE_MINUTES} minutes'
                         AND client_id = :client AND redirect_uri = :redirect
                         AND code_challenge = translate(encode(sha256(convert_to(:verifier, 'UTF8')), 'base64'), '+/=', '-_')) AS text)
                     FROM api_tokens WHERE code_hash = {} AND revoked_at IS NULL FOR UPDATE",
                    hash("code")
                ),
                &[
                    ("client", p(client_id)),
                    ("redirect", p(redirect_uri)),
                    ("verifier", p(verifier)),
                    ("code", p(code)),
                ],
            )
            .await?;
        let Some(row) = row else { return Ok(None) };
        let row: Value = json(Some(row))?;
        if row["used"] == true {
            revoke(&mut *tx, &row).await?;
            return Ok(None);
        }
        if row["ok"] != true {
            return Ok(None);
        }
        issue(&mut *tx, &row).await.map(Some)
    }
    .await;
    finish(tx, r).await
}

/// Exchange a refresh token for a new pair. The one before the latest still
/// works for `GRACE_SECS`; after that, using it ends the connection, because
/// two parties hold it.
pub async fn refresh(db: &Db, token: &str, client_id: &str) -> Result<Option<Tokens>> {
    if !token.starts_with(REFRESH_PREFIX) {
        return Ok(None);
    }
    let Some(ws) = workspace_of(db, token).await? else {
        return Ok(None);
    };
    let mut tx = db.begin_ws(ws).await?;
    let r = async {
        let row = tx
            .query(
                &format!(
                    "SELECT CAST(jsonb_build_object('id', id, 'scope', scope,
                       'stale', refresh_hash <> {h} AND refreshed_at < now() - interval '{GRACE_SECS} seconds',
                       'ok', client_id = :client AND refresh_expires_at > now()) AS text)
                     FROM api_tokens WHERE {h} IN (refresh_hash, prev_refresh_hash) AND revoked_at IS NULL FOR UPDATE",
                    h = hash("token")
                ),
                &[("client", p(client_id)), ("token", p(token))],
            )
            .await?;
        let Some(row) = row else { return Ok(None) };
        let row: Value = json(Some(row))?;
        if row["ok"] != true {
            return Ok(None);
        }
        if row["stale"] == true {
            revoke(&mut *tx, &row).await?;
            return Ok(None);
        }
        issue(&mut *tx, &row).await.map(Some)
    }
    .await;
    finish(tx, r).await
}

async fn revoke(tx: &mut dyn Tx, row: &Value) -> Result<()> {
    tracing::warn!(id = %row["id"], "OAuth code or refresh token used twice; connection revoked");
    tx.exec(
        "UPDATE api_tokens SET revoked_at = now() WHERE id = CAST(:id AS uuid)",
        &[("id", row["id"].as_str().map(str::to_owned))],
    )
    .await?;
    Ok(())
}

async fn issue(tx: &mut dyn Tx, row: &Value) -> Result<Tokens> {
    let t = Tokens {
        access: secret(ACCESS_PREFIX),
        refresh: secret(REFRESH_PREFIX),
        scope: row["scope"].as_str().unwrap_or("read").to_owned(),
    };
    tx.exec(
        &format!(
            "UPDATE api_tokens SET
               prev_token_hash = token_hash, prev_refresh_hash = refresh_hash, refreshed_at = now(),
               token_hash = {}, expires_at = now() + interval '{ACCESS_SECS} seconds',
               refresh_hash = {}, refresh_expires_at = now() + interval '{REFRESH_DAYS} days'
             WHERE id = CAST(:id AS uuid)",
            hash("access"),
            hash("refresh")
        ),
        &[
            ("access", p(&t.access)),
            ("refresh", p(&t.refresh)),
            ("id", row["id"].as_str().map(str::to_owned)),
        ],
    )
    .await?;
    Ok(t)
}
