//! Connection and job rows. Everything runs in a transaction confined to one
//! workspace by row-level security (`Db::begin_ws`; `Db::begin_bulk` where the runner writes).

use crate::{Error, Result, rekey::Options};
use db::{Db, Tx, finish, json, p};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Clone, Deserialize)]
pub struct Connection {
    pub site: String,
    pub email: String,
    pub secret: String,
    pub account: Value,
}

pub async fn connection(db: &Db, ws: Uuid) -> Result<Option<Connection>> {
    let mut tx = db.begin_ws(ws).await?;
    let r = tx
        .query(
            "SELECT CAST(json_build_object('site', site, 'email', email, 'secret', secret, 'account', account) AS text)
             FROM jira_connections",
            &[],
        )
        .await;
    let r = finish(tx, r).await?;
    Ok(match r {
        Some(s) => Some(json(Some(s))?),
        None => None,
    })
}

/// The connection as the SPA sees it (never the secret).
pub async fn connection_public(db: &Db, ws: Uuid) -> Result<Value> {
    let mut tx = db.begin_ws(ws).await?;
    let r = tx
        .query(
            "SELECT CAST(COALESCE((SELECT json_build_object('site', site, 'email', email, 'account', account,
               'connectedAt', iso(created_at)) FROM jira_connections), 'null') AS text)",
            &[],
        )
        .await;
    Ok(json(finish(tx, r).await?)?)
}

pub async fn put_connection(
    db: &Db,
    ws: Uuid,
    me: Uuid,
    site: &str,
    email: &str,
    sealed: &str,
    account: &Value,
) -> Result<()> {
    let mut tx = db.begin_ws(ws).await?;
    let r = tx
        .exec(
            "INSERT INTO jira_connections (site, email, secret, account, created_by)
             VALUES (:site, :email, :secret, CAST(:account AS jsonb), CAST(:me AS uuid))
             ON CONFLICT (workspace_id) DO UPDATE SET site = EXCLUDED.site, email = EXCLUDED.email,
               secret = EXCLUDED.secret, account = EXCLUDED.account, created_by = EXCLUDED.created_by,
               created_at = now()",
            &[
                ("site", p(site)),
                ("email", p(email)),
                ("secret", p(sealed)),
                ("account", p(account)),
                ("me", p(me)),
            ],
        )
        .await;
    finish(tx, r).await?;
    Ok(())
}

/// Forget the stored token (Stephen side only; nothing is sent to Jira).
pub async fn delete_connection(db: &Db, ws: Uuid) -> Result<()> {
    let mut tx = db.begin_ws(ws).await?;
    let r = tx.exec("DELETE FROM jira_connections", &[]).await;
    finish(tx, r).await?;
    Ok(())
}

/// What an import does with what earlier imports brought in.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// Add new issues, refresh earlier imported ones; keep everything else.
    #[default]
    Update,
    /// Delete what earlier imports brought in from these Jira projects
    /// (and anything inside those projects), then import again.
    Fresh,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Update => "update",
            Mode::Fresh => "fresh",
        }
    }
}

const JOB_JSON: &str =
    "json_build_object('id', j.id, 'site', j.site, 'projects', to_json(j.projects),
  'dryRun', j.dry_run, 'mode', j.mode, 'options', j.options, 'status', j.status, 'phase', COALESCE(j.cursor->>'phase', 'setup'),
  'report', j.report, 'error', j.error, 'createdAt', iso(j.created_at),
  'updatedAt', iso(j.updated_at), 'finishedAt', iso(j.finished_at))";

#[allow(clippy::too_many_arguments)]
pub async fn create_job(
    db: &Db,
    ws: Uuid,
    me: Uuid,
    site: &str,
    projects: &[String],
    dry_run: bool,
    mode: Mode,
    options: &Options,
) -> Result<Value> {
    let sql = format!(
        "WITH j AS (
           INSERT INTO import_jobs (site, projects, dry_run, mode, options, created_by)
           VALUES (:site, ARRAY(SELECT jsonb_array_elements_text(CAST(:projects AS jsonb))),
             CAST(:dry AS boolean), :mode, CAST(:options AS jsonb), CAST(:me AS uuid))
           RETURNING *)
         SELECT CAST({JOB_JSON} AS text) FROM j"
    );
    let mut tx = db.begin_ws(ws).await?;
    let r = tx
        .query(
            &sql,
            &[
                ("site", p(site)),
                ("projects", p(serde_json::to_string(projects).unwrap())),
                ("dry", p(dry_run)),
                ("mode", p(mode.as_str())),
                ("options", p(serde_json::to_string(options).unwrap())),
                ("me", p(me)),
            ],
        )
        .await;
    Ok(json(finish(tx, r).await?)?)
}

pub async fn job(db: &Db, ws: Uuid, id: Uuid) -> Result<Value> {
    let sql = format!(
        "SELECT CAST({JOB_JSON} AS text) FROM import_jobs j WHERE j.id = CAST(:id AS uuid)"
    );
    let mut tx = db.begin_ws(ws).await?;
    let r = tx.query(&sql, &[("id", p(id))]).await;
    Ok(json(finish(tx, r).await?)?)
}

/// Recent jobs, newest first, without their reports (they can be large).
pub async fn jobs(db: &Db, ws: Uuid) -> Result<Value> {
    let sql = format!(
        "SELECT CAST(COALESCE(json_agg(x.j ORDER BY x.c DESC), '[]') AS text) FROM (
           SELECT {JOB_JSON} AS j, j.created_at AS c FROM import_jobs j ORDER BY j.created_at DESC LIMIT 20) x"
    );
    let sql = sql.replace("'report', j.report,", "");
    let mut tx = db.begin_ws(ws).await?;
    let r = tx.query(&sql, &[]).await;
    Ok(json(finish(tx, r).await?)?)
}

/// A job as the runner holds it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Claimed {
    pub site: String,
    pub projects: Vec<String>,
    pub dry_run: bool,
    #[serde(default)]
    pub mode: Mode,
    #[serde(default)]
    pub options: Options,
    pub cursor: Value,
    pub report: Value,
    pub created_by: Uuid,
}

/// Take the job for one step (about 6 minutes), unless another runner holds
/// it or it is finished. `None`: skip.
pub async fn claim(db: &Db, ws: Uuid, id: Uuid) -> Result<Option<Claimed>> {
    let mut tx = db.begin_ws(ws).await?;
    let r = tx
        .query(
            "UPDATE import_jobs SET status = 'running', lease_until = now() + interval '6 minutes',
               updated_at = now(), error = NULL
             WHERE id = CAST(:id AS uuid) AND status IN ('queued', 'running')
               AND (lease_until IS NULL OR lease_until < now())
             RETURNING CAST(json_build_object('site', site, 'projects', to_json(projects), 'dryRun', dry_run,
               'mode', mode, 'options', options, 'cursor', cursor, 'report', report, 'createdBy', created_by) AS text)",
            &[("id", p(id))],
        )
        .await;
    match finish(tx, r).await? {
        Some(s) => Ok(Some(json(Some(s))?)),
        None => Ok(None),
    }
}

/// Save progress (inside the step's data transaction).
pub async fn save(tx: &mut dyn Tx, id: Uuid, cursor: &Value, report: &Value) -> Result<()> {
    tx.exec(
        "UPDATE import_jobs SET cursor = CAST(:cursor AS jsonb), report = CAST(:report AS jsonb), updated_at = now()
         WHERE id = CAST(:id AS uuid)",
        &[("id", p(id)), ("cursor", p(cursor)), ("report", p(report))],
    )
    .await?;
    Ok(())
}

/// Let go of the job: `status` done/failed ends it; None leaves it running
/// for the next step.
pub async fn release(
    db: &Db,
    ws: Uuid,
    id: Uuid,
    status: Option<&str>,
    error: Option<&str>,
) -> Result<()> {
    let mut tx = db.begin_ws(ws).await?;
    let r = tx
        .exec(
            "UPDATE import_jobs SET lease_until = NULL, updated_at = now(),
               status = COALESCE(CAST(:status AS text), status),
               error = CAST(:error AS text),
               finished_at = CASE WHEN CAST(:status AS text) IS NULL THEN NULL ELSE now() END
             WHERE id = CAST(:id AS uuid)",
            &[
                ("id", p(id)),
                ("status", status.map(str::to_owned)),
                ("error", error.map(str::to_owned)),
            ],
        )
        .await;
    finish(tx, r).await?;
    Ok(())
}

/// Re-open a failed job so it continues from its cursor.
pub async fn reopen(db: &Db, ws: Uuid, id: Uuid) -> Result<Value> {
    let mut tx = db.begin_ws(ws).await?;
    let r = tx
        .exec(
            "UPDATE import_jobs SET status = 'queued', error = NULL, lease_until = NULL, finished_at = NULL,
               updated_at = now()
             WHERE id = CAST(:id AS uuid) AND status = 'failed'",
            &[("id", p(id))],
        )
        .await;
    if finish(tx, r).await? == 0 {
        return Err(Error::Db(db::Error::Conflict(
            "Only a failed import can be resumed".into(),
        )));
    }
    job(db, ws, id).await
}
