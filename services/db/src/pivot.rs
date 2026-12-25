//! Stephen's model on top of the issue store: project lifecycle, tracks,
//! milestones, places, artifacts, sessions, the work log, Today and access
//! tokens. Shared by the REST routes and the MCP server.
//!
//! As in `repo`, every query returns JSON already in the SPA's shape
//! (web/src/data/types.ts) and patches change only the keys present.

use crate::{Db, Error, Result, Tx, finish, json, oauth, p, repo::Ctx};
use serde_json::{Value, json};
use uuid::Uuid;

macro_rules! in_ws {
    ($db:expr, $ctx:expr, |$tx:ident| $body:expr) => {{
        let mut tx = $db.begin_as($ctx).await?;
        let r = {
            let $tx: &mut dyn Tx = &mut *tx;
            $body.await
        };
        finish(tx, r).await
    }};
}

mod alerts;
mod artifacts;
mod builds;
mod home;
mod milestones;
mod places;
mod projects;
mod releases;
mod sessions;
mod tasks;
mod tokens;

pub(crate) use alerts::*;
pub use artifacts::*;
pub use builds::*;
pub use home::*;
pub use milestones::*;
pub use places::*;
pub use projects::*;
pub(crate) use releases::*;
pub use sessions::*;
pub use tasks::*;
pub use tokens::*;

fn bad(m: impl Into<String>) -> Error {
    Error::BadRequest(m.into())
}

fn object(v: &Value) -> Result<()> {
    if v.is_object() {
        Ok(())
    } else {
        Err(bad("body must be an object"))
    }
}

/// Reject keys a patch may not carry.
fn only(v: &Value, allowed: &[&str]) -> Result<()> {
    object(v)?;
    for k in v.as_object().into_iter().flatten().map(|(k, _)| k) {
        if !allowed.contains(&k.as_str()) {
            return Err(bad(format!("cannot set {k} here")));
        }
    }
    Ok(())
}

pub const STAGES: &[&str] = &[
    "spark",
    "exploring",
    "building",
    "shipped",
    "paused",
    "abandoned",
    "retired",
];
/// Stages whose work is set aside: their tasks stay out of Needs you,
/// Verify, Today and what's next until the project comes back.
pub const SHELVED: &str = "('paused', 'abandoned', 'retired')";

pub const STATUSES: &[&str] = &[
    "later",
    "ready",
    "doing",
    "needs_you",
    "verify",
    "done",
    "dropped",
];

async fn delete(db: &Db, ctx: Ctx, table: &'static str, id: Uuid) -> Result<()> {
    in_ws!(db, ctx, |tx| async {
        let n = tx
            .exec(
                &format!("DELETE FROM {table} WHERE id = CAST(:id AS uuid)"),
                &[("id", p(id))],
            )
            .await?;
        if n == 0 { Err(Error::NotFound) } else { Ok(()) }
    })
}

/// Pull `key` from a JSON object as a project/issue reference string.
pub fn str_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::normalize_remote;

    #[test]
    fn remotes_normalise() {
        for r in [
            "git@github.com:Cloudy-Native/lucid-harmony.git",
            "https://github.com/cloudy-native/lucid-harmony",
            "ssh://git@github.com/cloudy-native/lucid-harmony.git",
            "github.com/cloudy-native/lucid-harmony/",
        ] {
            assert_eq!(
                normalize_remote(r),
                "github.com/cloudy-native/lucid-harmony"
            );
        }
    }
}
