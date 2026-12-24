//! Live updates. After a write, every open tab of that workspace gets a
//! "something changed" message over a WebSocket and fetches the new state
//! through the API like any other read. The message holds a version number and
//! who caused it, never data.
//!
//! The state lives in one small DynamoDB table, not in Aurora, so open tabs
//! and reconnects never wake a sleeping database:
//!
//! | pk | sk | holds |
//! | --- | --- | --- |
//! | `t#<ticket>` | `t` | the workspace a ticket lets in; one use, 60 seconds |
//! | `w#<workspace>` | `c#<connection>` | an open connection |
//! | `w#<workspace>` | `v` | the version: a count of changes |
//! | `u#<sub>` | `w` | an account's workspace, for reconnects |
//!
//! Notifications and GitHub keep rows of their own here (api/src/push.rs and
//! api/src/github.rs).
//!
//! A browser can't send its sign-in with a WebSocket, so it asks the API for a
//! ticket first. The API decides the workspace from the sign-in; nothing the
//! browser sends names one.

pub mod aws;
#[cfg(feature = "fixtures")]
pub mod fixtures;

use futures_util::future::join_all;
use serde_json::json;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct Error(pub String);
pub type Result<T> = std::result::Result<T, Error>;

const TICKET_S: u64 = 60;
/// API Gateway closes a connection after 2 hours.
const CONNECTION_S: u64 = 2 * 3600 + 600;
const ACCOUNT_S: u64 = 7 * 24 * 3600;
/// Announcing a change may never hold up the change itself for longer.
const PATIENCE: Duration = Duration::from_secs(2);

/// A key-value table with expiring rows.
#[async_trait::async_trait]
pub trait Store: Send + Sync {
    async fn put(&self, pk: &str, sk: &str, value: &str, expires: u64) -> Result<()>;
    async fn get(&self, pk: &str, sk: &str) -> Result<Option<Row>>;
    /// Delete a row and return it; of two at once, only one gets it.
    async fn take(&self, pk: &str, sk: &str) -> Result<Option<Row>>;
    /// The sort keys under `pk` that start with `prefix`.
    async fn keys(&self, pk: &str, prefix: &str) -> Result<Vec<String>>;
    /// Add one to a counter and return it.
    async fn bump(&self, pk: &str, sk: &str) -> Result<u64>;
    async fn counter(&self, pk: &str, sk: &str) -> Result<u64>;
    /// Add one to a counter that the table deletes after `expires` (Unix seconds), and return it.
    async fn tally(&self, pk: &str, sk: &str, expires: u64) -> Result<u64>;
}

pub struct Row {
    pub value: String,
    pub expires: u64,
}

#[async_trait::async_trait]
pub trait Sockets: Send + Sync {
    /// Send to one connection; false if it is gone.
    async fn send(&self, connection: &str, body: &str) -> Result<bool>;
}

#[derive(Clone)]
pub struct Live {
    pub store: Arc<dyn Store>,
    pub sockets: Arc<dyn Sockets>,
    /// Where browsers connect (`wss://...`).
    pub url: Arc<str>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// DynamoDB deletes expired rows late, so check.
fn fresh(row: Option<Row>) -> Option<Uuid> {
    row.filter(|r| r.expires > now())
        .and_then(|r| r.value.parse().ok())
}

impl Live {
    /// A one-time pass for one connection to `ws`.
    pub async fn ticket(&self, ws: Uuid) -> Result<String> {
        let t = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        self.store
            .put(&format!("t#{t}"), "t", &ws.to_string(), now() + TICKET_S)
            .await?;
        Ok(t)
    }

    /// How many changes `ws` has seen.
    pub async fn version(&self, ws: Uuid) -> Result<u64> {
        self.store.counter(&format!("w#{ws}"), "v").await
    }

    /// The workspace remembered for an account.
    pub async fn workspace(&self, sub: &str) -> Result<Option<Uuid>> {
        Ok(fresh(self.store.get(&format!("u#{sub}"), "w").await?))
    }

    pub async fn remember(&self, sub: &str, ws: Uuid) -> Result<()> {
        self.store
            .put(&format!("u#{sub}"), "w", &ws.to_string(), now() + ACCOUNT_S)
            .await
    }

    /// Tell every open tab of `ws` that something changed. `from` is the tab
    /// that did it, if one did. Never fails: the change is already saved, and a
    /// tab that misses this one catches up from the version.
    pub async fn changed(&self, ws: Uuid, from: Option<&str>) {
        match tokio::time::timeout(PATIENCE, self.announce(ws, from)).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => tracing::warn!(error = %e, "live update not sent"),
            Err(_) => tracing::warn!("live update timed out"),
        }
    }

    async fn announce(&self, ws: Uuid, from: Option<&str>) -> Result<()> {
        let pk = format!("w#{ws}");
        // The version first: a tab that connects now reads it once it is
        // connected, so it either reads this change or is in the list below.
        let v = self.store.bump(&pk, "v").await?;
        self.send(&pk, &json!({ "v": v, "from": from }).to_string())
            .await
    }

    /// Tell every open tab of `ws` that GitHub has news. Nothing here changed
    /// yet: a tab asks the API to read it, and then this version goes up.
    pub async fn github(&self, ws: Uuid) -> Result<()> {
        let body = json!({ "github": true }).to_string();
        tokio::time::timeout(PATIENCE, self.send(&format!("w#{ws}"), &body))
            .await
            .map_err(|_| Error("timed out".into()))?
    }

    async fn send(&self, pk: &str, body: &str) -> Result<()> {
        let keys = self.store.keys(pk, "c#").await?;
        join_all(keys.iter().map(async |k| {
            match self.sockets.send(k.trim_start_matches("c#"), body).await {
                Ok(true) => {}
                Ok(false) => {
                    let _ = self.store.take(pk, k).await;
                }
                Err(e) => tracing::warn!(error = %e, "one tab not told"),
            }
        }))
        .await;
        Ok(())
    }
}

/// Let a new connection in if its ticket is good.
pub async fn connect(store: &dyn Store, ticket: &str, connection: &str) -> Result<bool> {
    let Some(ws) = fresh(store.take(&format!("t#{ticket}"), "t").await?) else {
        return Ok(false);
    };
    store
        .put(
            &format!("w#{ws}"),
            &format!("c#{connection}"),
            "",
            now() + CONNECTION_S,
        )
        .await?;
    Ok(true)
}
