//! Stephen data layer: Aurora PostgreSQL over the RDS Data API.
//!
//! Every query returns at most one text value (usually JSON built in SQL), so
//! the backend interface stays tiny and the HTTP layer passes JSON through.
//! Parameters are named (`:name`) text values; SQL casts them with `CAST`.
//!
//! Request traffic runs in a transaction as role `pivot_app` with `app.ws` set,
//! so row-level security confines it to one workspace (see `Db::begin_ws`).
//! Admin work (migrations, provisioning, seeding) runs as the owner.

use async_trait::async_trait;
use std::sync::Arc;
use uuid::Uuid;

pub mod backup;
pub mod changes;
mod data_api;
pub mod github;
pub mod migrate;
pub mod oauth;
#[cfg(feature = "pg")]
pub mod pg;
pub mod pivot;
pub mod repo;
pub mod seed;
pub mod sessions;
pub mod sqlsplit;
pub mod tracked;

pub use data_api::DataApi;
use repo::{Agent, Ctx};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// Aurora is resuming from auto-pause (~15 s). Retry shortly.
    #[error("database is resuming")]
    Resuming,
    #[error("not found")]
    NotFound,
    #[error("{0}")]
    BadRequest(String),
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    Forbidden(String),
    #[error("{0}")]
    Other(String),
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    /// Classify a Postgres error by SQLSTATE (class 22/23: the caller's fault).
    pub fn from_sqlstate(state: &str, message: String) -> Self {
        let message = plain(&message);
        match state {
            "23505" => Error::Conflict(message),
            // pivot_merge: a project that isn't in this workspace.
            "P0002" => Error::NotFound,
            // A plan's quota (0020_limits): the message says which and what to do.
            "53400" => Error::Forbidden(message),
            // A write aimed at another workspace's row: as if it weren't there.
            "42501" if message.contains("row-level security") => Error::NotFound,
            s if s.starts_with("22") || s.starts_with("23") => Error::BadRequest(message),
            _ => Error::Other(message),
        }
    }
}

/// The human part of a Postgres message: no "ERROR: " prefix, no trailing
/// context or "; SQLState: ..." (the Data API appends it).
fn plain(m: &str) -> String {
    let m = m.strip_prefix("ERROR:").unwrap_or(m).trim_start();
    let m = m.split("; SQLState:").next().unwrap_or(m);
    friendly(m.lines().next().unwrap_or(m).trim())
}

/// Constraint violations name tables and constraints, which mean nothing to
/// a caller: say which field was wrong instead.
fn friendly(m: &str) -> String {
    let quoted = |after: &str| -> Option<&str> {
        let rest = &m[m.find(after)? + after.len()..];
        Some(&rest[..rest.find('"')?])
    };
    if m.contains("violates check constraint") {
        let table = quoted("relation \"").unwrap_or("");
        let field = quoted("check constraint \"").map(|c| {
            let c = c.strip_suffix("_check").unwrap_or(c);
            c.strip_prefix(table)
                .and_then(|c| c.strip_prefix('_'))
                .unwrap_or(c)
                .replace('_', " ")
        });
        return match field {
            Some(f) if f.ends_with(" size") => {
                format!("{} is too long", f.trim_end_matches(" size"))
            }
            Some(f) if !f.is_empty() => format!("invalid {f}"),
            _ => "invalid value".to_owned(),
        };
    }
    if m.starts_with("duplicate key value violates unique constraint") {
        let field = quoted("unique constraint \"").map(|c| {
            let c = c
                .strip_suffix("_key")
                .or(c.strip_suffix("_unique"))
                .unwrap_or(c);
            // "<table>_[workspace_id_|project_id_]<field>"
            let c = c.split_once('_').map_or(c, |(_, f)| f);
            let c = ["workspace_id_", "project_id_"]
                .iter()
                .fold(c, |c, p| c.strip_prefix(p).unwrap_or(c));
            c.replace('_', " ")
        });
        return match field {
            Some(f) if !f.is_empty() && !f.contains("pkey") => format!("{f} is already taken"),
            _ => "that already exists".to_owned(),
        };
    }
    m.to_owned()
}

/// Named text parameters; `None` binds SQL NULL.
pub type Params<'a> = &'a [(&'a str, Option<String>)];

/// `Some(v.to_string())`, for building params.
pub fn p(v: impl ToString) -> Option<String> {
    Some(v.to_string())
}

#[async_trait]
pub trait Tx: Send {
    /// First column of the first row as text (`None`: no row, or NULL).
    async fn query(&mut self, sql: &str, params: Params<'_>) -> Result<Option<String>>;
    /// Run a statement; returns rows affected.
    async fn exec(&mut self, sql: &str, params: Params<'_>) -> Result<u64>;
    async fn commit(self: Box<Self>) -> Result<()>;
    async fn rollback(self: Box<Self>) -> Result<()>;
}

#[async_trait]
pub trait Backend: Send + Sync {
    async fn begin(&self) -> Result<Box<dyn Tx>>;
    /// One autocommit statement (first column of first row, as text).
    async fn query(&self, sql: &str, params: Params<'_>) -> Result<Option<String>>;
}

/// Shared handle to a backend.
#[derive(Clone)]
pub struct Db(pub Arc<dyn Backend>);

impl Db {
    /// Owner transaction: bypasses row-level security. Admin paths only.
    pub async fn begin_admin(&self) -> Result<Box<dyn Tx>> {
        self.0.begin().await
    }

    /// Transaction confined to one workspace by row-level security. What it
    /// changes is recorded in the history as done by the system; use
    /// `begin_as` where someone is asking.
    pub async fn begin_ws(&self, ws: Uuid) -> Result<Box<dyn Tx>> {
        self.confined(ws, None, "system", None).await
    }

    /// `begin_ws` for a caller, whose name goes on the history of what it changes.
    pub async fn begin_as(&self, ctx: Ctx) -> Result<Box<dyn Tx>> {
        let via = match ctx.agent {
            Some(_) => "agent",
            None => "app",
        };
        self.confined(ctx.ws, Some(ctx.me), via, ctx.agent).await
    }

    /// `begin_ws` for what GitHub said, which the history puts down to GitHub.
    pub(crate) async fn begin_github(&self, ws: Uuid) -> Result<Box<dyn Tx>> {
        self.confined(ws, None, "github", None).await
    }

    /// `begin_ws` for an import's bulk writes: they stay out of the history,
    /// which gets one entry for the whole import (`changes::imported`).
    pub async fn begin_bulk(&self, ws: Uuid) -> Result<Box<dyn Tx>> {
        let mut tx = self.confined(ws, None, "import", None).await?;
        match changes::pause(&mut *tx).await {
            Ok(()) => Ok(tx),
            Err(e) => {
                let _ = tx.rollback().await;
                Err(e)
            }
        }
    }

    async fn confined(
        &self,
        ws: Uuid,
        me: Option<Uuid>,
        via: &str,
        agent: Option<Agent>,
    ) -> Result<Box<dyn Tx>> {
        let mut tx = self.0.begin().await?;
        let id = |u: Option<Uuid>| p(u.map(|u| u.to_string()).unwrap_or_default());
        let set = tx
            .query(
                "SELECT set_config('role', 'pivot_app', true) || set_config('app.ws', :ws, true)
                   || set_config('app.me', :me, true) || set_config('app.via', :via, true)
                   || set_config('app.token', :token, true) || set_config('app.session', :session, true)",
                &[
                    ("ws", p(ws)),
                    ("me", id(me)),
                    ("via", p(via)),
                    ("token", id(agent.map(|a| a.token))),
                    ("session", id(agent.and_then(|a| a.session))),
                ],
            )
            .await;
        match set {
            Ok(_) => Ok(tx),
            Err(e) => {
                let _ = tx.rollback().await;
                Err(e)
            }
        }
    }

    pub async fn query(&self, sql: &str, params: Params<'_>) -> Result<Option<String>> {
        self.0.query(sql, params).await
    }
}

/// Commit on success, roll back on error.
pub async fn finish<T>(tx: Box<dyn Tx>, r: Result<T>) -> Result<T> {
    match r {
        Ok(v) => {
            tx.commit().await?;
            Ok(v)
        }
        Err(e) => {
            let _ = tx.rollback().await;
            Err(e)
        }
    }
}

/// Parse a JSON text result.
pub fn json<T: serde::de::DeserializeOwned>(s: Option<String>) -> Result<T> {
    let s = s.ok_or(Error::NotFound)?;
    serde_json::from_str(&s).map_err(|e| Error::Other(format!("bad JSON from database: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_messages() {
        let e = Error::from_sqlstate(
            "23514",
            "ERROR: A task's parent must be a story\n  Where: PL/pgSQL function check_hierarchy(); SQLState: 23514".into(),
        );
        assert!(
            matches!(e, Error::BadRequest(ref m) if m == "A task's parent must be a story"),
            "{e:?}"
        );
    }

    #[test]
    fn constraint_names_become_fields() {
        let e = Error::from_sqlstate(
            "23514",
            "ERROR: new row for relation \"projects\" violates check constraint \"projects_stage_check\"; SQLState: 23514".into(),
        );
        assert!(
            matches!(e, Error::BadRequest(ref m) if m == "invalid stage"),
            "{e:?}"
        );
        let e = Error::from_sqlstate(
            "23505",
            "ERROR: duplicate key value violates unique constraint \"projects_short_unique\"\n  Detail: Key (workspace_id, short)=(x, AB) already exists.".into(),
        );
        assert!(
            matches!(e, Error::Conflict(ref m) if m == "short is already taken"),
            "{e:?}"
        );
        let e = Error::from_sqlstate(
            "23505",
            "ERROR: duplicate key value violates unique constraint \"milestones_project_id_name_key\"".into(),
        );
        assert!(
            matches!(e, Error::Conflict(ref m) if m == "name is already taken"),
            "{e:?}"
        );
    }
}
