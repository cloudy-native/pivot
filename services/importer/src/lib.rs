//! Jira import jobs. Read-only against Jira (all Jira access goes through
//! `jira::Jira`, which can only GET allowlisted read endpoints).
//!
//! Flow: the API stores a sealed connection and creates a job (dry run or
//! real); the importer Lambda, fed by SQS, runs it in steps. Each step loads
//! pages until its time budget runs out, saving the cursor and report with
//! every page in the same transaction as the data, then re-queues itself.
//! Imported rows get deterministic ids, so re-runs update instead of
//! duplicating, and a crashed step resumes from the last saved page.

pub mod aws;
#[cfg(feature = "fixtures")]
pub mod fixtures;
pub mod rekey;
pub mod report;
pub mod run;
pub mod store;

use jira::{Jira, seal::Sealer};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use uuid::Uuid;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Db(#[from] db::Error),
    #[error(transparent)]
    Jira(#[from] jira::Error),
    #[error("{0}")]
    Other(String),
}

pub type Result<T> = std::result::Result<T, Error>;

/// What the importer queue carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct JobMsg {
    pub ws: Uuid,
    pub job: Uuid,
}

#[async_trait::async_trait]
pub trait Queue: Send + Sync {
    async fn send(&self, msg: JobMsg, delay_s: u32) -> Result<()>;
}

#[async_trait::async_trait]
pub trait Keys: Send + Sync {
    async fn sealer(&self) -> Result<Arc<Sealer>>;
}

/// A fixed key (tests, local runs).
pub struct StaticKeys(pub Arc<Sealer>);

#[async_trait::async_trait]
impl Keys for StaticKeys {
    async fn sealer(&self) -> Result<Arc<Sealer>> {
        Ok(self.0.clone())
    }
}

/// Builds a read-only client from site, email and token.
pub type Connector = Arc<dyn Fn(&str, &str, &str) -> jira::Result<Jira> + Send + Sync>;

/// The real thing: HTTPS to the Jira site.
pub fn http_connector() -> Connector {
    Arc::new(|site, email, token| {
        Ok(Jira::new(jira::http::HttpTransport::new(
            site, email, token,
        )?))
    })
}

/// What the API and the importer need besides the database.
#[derive(Clone)]
pub struct Services {
    pub keys: Arc<dyn Keys>,
    pub queue: Arc<dyn Queue>,
    pub connect: Connector,
}

/// Deterministic id for an imported row: same workspace, site and Jira id,
/// same Stephen id. `kind` keeps issues, comments, users ... apart.
pub fn stable_id(ws: Uuid, site: &str, kind: &str, jira_id: &str) -> Uuid {
    const NS: Uuid = Uuid::from_u128(0x6a1d_57c3_0b0e_4f4e_9a51_7e1a_5e00_0358);
    Uuid::new_v5(&NS, format!("{ws}/{site}/{kind}/{jira_id}").as_bytes())
}

/// Open the workspace's Jira connection.
pub async fn open_jira(db: &db::Db, svc: &Services, ws: Uuid) -> Result<(store::Connection, Jira)> {
    let conn = store::connection(db, ws)
        .await?
        .ok_or_else(|| Error::Other("Connect Jira first".into()))?;
    let token = svc
        .keys
        .sealer()
        .await?
        .open(&conn.secret, &ws.to_string())?;
    let jira = (svc.connect)(&conn.site, &conn.email, &token)?;
    Ok((conn, jira))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_ids() {
        let ws = Uuid::from_u128(1);
        let a = stable_id(ws, "https://x.atlassian.net", "issue", "10001");
        assert_eq!(
            a,
            stable_id(ws, "https://x.atlassian.net", "issue", "10001")
        );
        assert_ne!(
            a,
            stable_id(ws, "https://x.atlassian.net", "comment", "10001")
        );
        assert_ne!(
            a,
            stable_id(
                Uuid::from_u128(2),
                "https://x.atlassian.net",
                "issue",
                "10001"
            )
        );
    }
}
