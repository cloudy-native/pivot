//! Stephen worker: drains the domain-event SQS queue. Failed records are
//! reported individually so only they are retried (then dead-lettered).
use aws_lambda_events::event::sqs::{BatchItemFailure, SqsBatchResponse, SqsEvent, SqsMessage};
use lambda_runtime::{Error, LambdaEvent, service_fn};

async fn process(msg: &SqsMessage) -> Result<(), Error> {
    let body = msg.body.as_deref().ok_or("empty body")?;
    let event: serde_json::Value = serde_json::from_str(body)?;
    tracing::info!(
        message_id = msg.message_id.as_deref().unwrap_or_default(),
        detail_type = event["detail-type"].as_str().unwrap_or_default(),
        "event received"
    );
    Ok(())
}

async fn handler(event: LambdaEvent<SqsEvent>) -> Result<SqsBatchResponse, Error> {
    let mut failures = Vec::new();
    for msg in &event.payload.records {
        if let Err(err) = process(msg).await {
            tracing::error!(error = %err, "record failed");
            let mut f = BatchItemFailure::default();
            f.item_identifier = msg.message_id.clone().unwrap_or_default();
            failures.push(f);
        }
    }
    let mut res = SqsBatchResponse::default();
    res.batch_item_failures = failures;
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
    lambda_runtime::run(service_fn(handler)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(id: &str, body: &str) -> SqsMessage {
        let mut m = SqsMessage::default();
        m.message_id = Some(id.into());
        m.body = Some(body.into());
        m
    }

    #[tokio::test]
    async fn reports_only_bad_records() {
        let mut ev = SqsEvent::default();
        ev.records = vec![
            msg("good", r#"{"detail-type":"x"}"#),
            msg("bad", "not json"),
        ];
        let res = handler(LambdaEvent::new(ev, Default::default()))
            .await
            .unwrap();
        let ids: Vec<_> = res
            .batch_item_failures
            .iter()
            .map(|f| f.item_identifier.as_str())
            .collect();
        assert_eq!(ids, ["bad"]);
    }
}
