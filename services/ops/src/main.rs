//! Stephen DB ops Lambda. Invoked by the CDK Trigger when the stack updates
//! (empty payload: migrate), nightly by EventBridge (export), and by
//! `infra/scripts/ops.sh`:
//!   {"action": "migrate"}
//!   {"action": "reset", "email": "me@example.com"}   // only with ALLOW_DEMO_RESET=true; no email = every workspace
//!   {"action": "release", "email": "me@example.com"}  // or "all": true; see repo::release_workspaces
//!   {"action": "export"}                              // JSON of every table to the backup bucket
//!   {"action": "restore", "key": "exports/...json", "confirm": "<name>"}
//! Restore exports the current data to `pre-restore/` first, then replaces
//! every table with the export's rows in one transaction.
//! Waits out an Aurora auto-pause resume.
use aws_sdk_s3::{Client as S3, primitives::ByteStream};
use db::{DataApi, Db, backup, migrate, repo};
use lambda_runtime::{Error, LambdaEvent, service_fn};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
enum Action {
    Migrate,
    Reset {
        email: Option<String>,
    },
    Release {
        email: Option<String>,
        #[serde(default)]
        all: bool,
    },
    Export,
    Restore {
        key: String,
        confirm: String,
    },
}

struct Ops {
    db: Db,
    s3: S3,
    bucket: String,
    /// The stack's name in lower case, such as `pivot`: names exports, and is typed back to restore.
    name: String,
}

impl Ops {
    /// Export to `<prefix>/YYYY/MM/DD/<name>-<stamp>.json`.
    async fn export(&self, prefix: &str) -> Result<Value, Error> {
        let (doc, rows) = backup::export(&self.db).await?;
        let at = doc["exported_at"].as_str().unwrap_or_default().to_owned();
        let key = export_key(prefix, &self.name, &at);
        let body = serde_json::to_vec(&doc)?;
        let bytes = body.len();
        self.s3
            .put_object()
            .bucket(&self.bucket)
            .key(&key)
            .content_type("application/json")
            .body(ByteStream::from(body))
            .send()
            .await?;
        tracing::info!(key, bytes, "exported");
        Ok(json!({ "bucket": self.bucket, "key": key, "bytes": bytes, "rows": rows }))
    }

    async fn restore(&self, key: &str, confirm: &str) -> Result<Value, Error> {
        let want = &self.name;
        if confirm != want {
            return Err(format!("restore replaces all data: pass \"confirm\": \"{want}\"").into());
        }
        let obj = self
            .s3
            .get_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await?;
        let doc: Value = serde_json::from_slice(&obj.body.collect().await?.into_bytes())?;
        migrate::run(&self.db).await?;
        let before = self.export("pre-restore").await?;
        let rows = backup::restore(&self.db, &doc).await?;
        tracing::info!(key, "restored");
        Ok(json!({ "restored": key, "rows": rows, "pre_restore": before["key"] }))
    }
}

/// `exports/2026/12/21/pivot-20261221T030000Z.json` from `2026-12-21T03:00:00Z`.
fn export_key(prefix: &str, name: &str, at: &str) -> String {
    let day = at.get(..10).unwrap_or("unknown").replace('-', "/");
    let stamp: String = at.chars().filter(|c| *c != '-' && *c != ':').collect();
    format!("{prefix}/{day}/{name}-{stamp}.json")
}

async fn handle(ops: &Ops, event: Value) -> Result<Value, Error> {
    // The CDK Trigger sends no payload (null or {}): that means migrate.
    let action = match event {
        Value::Null => Action::Migrate,
        Value::Object(ref m) if !m.contains_key("action") => Action::Migrate,
        v => serde_json::from_value(v)?,
    };
    let db = &ops.db;
    match action {
        Action::Migrate => {
            let applied = migrate::run(db).await?;
            let plan = std::env::var("PIVOT_PLAN").unwrap_or_else(|_| "own".into());
            migrate::set_plan(db, &plan).await?;
            Ok(json!({ "migrated": applied, "plan": plan }))
        }
        Action::Reset { email } => {
            migrate::run(db).await?;
            let reset = repo::reset_by_email(db, email.as_deref()).await?;
            Ok(json!({ "reset": reset.len() }))
        }
        Action::Release { email, all } => {
            let email = email.filter(|e| !e.trim().is_empty());
            if email.is_some() == all {
                return Err("release needs an email, or \"all\": true".into());
            }
            let n = repo::release_workspaces(db, email.as_deref().map(str::trim)).await?;
            Ok(json!({ "released": n }))
        }
        Action::Export => ops.export("exports").await,
        Action::Restore { key, confirm } => ops.restore(&key, &confirm).await,
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Error> {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_target(false)
        .without_time()
        .init();
    let conf = aws_config::load_from_env().await;
    let ops = Arc::new(Ops {
        db: Db(Arc::new(DataApi::from_env(true).await?)),
        s3: S3::new(&conf),
        bucket: std::env::var("BACKUP_BUCKET").map_err(|_| "BACKUP_BUCKET is not set")?,
        name: std::env::var("PIVOT_NAME").map_err(|_| "PIVOT_NAME is not set")?,
    });
    lambda_runtime::run(service_fn(|e: LambdaEvent<Value>| {
        let ops = ops.clone();
        async move { handle(&ops, e.payload).await }
    }))
    .await
}

#[cfg(test)]
mod tests {
    use super::export_key;

    #[test]
    fn keys_sort_by_time() {
        assert_eq!(
            export_key("exports", "pivot", "2026-12-21T03:00:05Z"),
            "exports/2026/12/21/pivot-20261221T030005Z.json"
        );
    }
}
