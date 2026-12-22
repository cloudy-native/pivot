//! Importer Lambda: drains the import queue. Each message is one step of one
//! job (see `importer::run`); a step re-queues the job when it runs out of
//! time or Jira rate-limits it. Only Aurora resume errors go back to SQS.
use aws_lambda_events::event::sqs::{BatchItemFailure, SqsBatchResponse, SqsEvent};
use db::{DataApi, Db};
use importer::{JobMsg, Services, run};
use lambda_runtime::{Error, LambdaEvent, service_fn};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Stop starting pages this long before the Lambda deadline.
const MARGIN: Duration = Duration::from_secs(60);

async fn handler(
    db: &Db,
    svc: &Services,
    live: Option<&live::Live>,
    event: LambdaEvent<SqsEvent>,
) -> Result<SqsBatchResponse, Error> {
    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
    let left = Duration::from_millis(event.context.deadline.saturating_sub(now_ms));
    let deadline = Instant::now() + left.saturating_sub(MARGIN);
    let mut res = SqsBatchResponse::default();
    for msg in &event.payload.records {
        let id = msg.message_id.clone().unwrap_or_default();
        let parsed: Result<JobMsg, _> = serde_json::from_str(msg.body.as_deref().unwrap_or(""));
        let Ok(job) = parsed else {
            tracing::error!(message_id = id, "not an import job message; dropped");
            continue;
        };
        let budget = run::Budget {
            deadline,
            max_pages: None,
        };
        match run::step(db, svc, job, budget).await {
            Ok(outcome) => {
                tracing::info!(job = %job.job, ?outcome, "step");
                if let Some(live) = live {
                    live.changed(job.ws, None).await;
                }
            }
            Err(e) => {
                tracing::warn!(job = %job.job, error = %e, "step will be retried");
                let mut f = BatchItemFailure::default();
                f.item_identifier = id;
                res.batch_item_failures.push(f);
            }
        }
    }
    Ok(res)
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
    let svc = importer::aws::services_from_env().await?;
    let live = live::aws::from_env().await?;
    lambda_runtime::run(service_fn(|e: LambdaEvent<SqsEvent>| {
        let (db, svc, live) = (db.clone(), svc.clone(), live.clone());
        async move { handler(&db, &svc, live.as_ref(), e).await }
    }))
    .await
}
