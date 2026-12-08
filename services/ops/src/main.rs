//! Relay DB ops Lambda. Invoked by the CDK Trigger when the stack updates
//! (empty payload: migrate) and by `infra/scripts/ops.sh`:
//!   {"action": "migrate"}
//!   {"action": "reset", "email": "me@example.com"}   // dev only; no email = every workspace
//! Waits out an Aurora auto-pause resume.
use db::{DataApi, Db, migrate, repo};
use lambda_runtime::{Error, LambdaEvent, service_fn};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
enum Action {
    Migrate,
    Reset { email: Option<String> },
}

async fn handle(db: &Db, event: Value) -> Result<Value, Error> {
    // The CDK Trigger sends no payload (null or {}): that means migrate.
    let action = match event {
        Value::Null => Action::Migrate,
        Value::Object(ref m) if !m.contains_key("action") => Action::Migrate,
        v => serde_json::from_value(v)?,
    };
    match action {
        Action::Migrate => {
            let applied = migrate::run(db).await?;
            Ok(json!({ "migrated": applied }))
        }
        Action::Reset { email } => {
            migrate::run(db).await?;
            let reset = repo::reset_by_email(db, email.as_deref()).await?;
            Ok(json!({ "reset": reset.len() }))
        }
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
    let db = Db(Arc::new(DataApi::from_env(true).await?));
    lambda_runtime::run(service_fn(|e: LambdaEvent<Value>| {
        let db = db.clone();
        async move { handle(&db, e.payload).await }
    }))
    .await
}
