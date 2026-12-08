//! AWS wiring: the importer queue (SQS) and the sealing key (Secrets Manager).

use crate::{Error, JobMsg, Keys, Queue, Result};
use jira::seal::Sealer;
use std::sync::Arc;
use tokio::sync::OnceCell;

pub struct SqsQueue {
    client: aws_sdk_sqs::Client,
    url: String,
}

impl SqsQueue {
    /// From `IMPORT_QUEUE_URL`.
    pub fn new(conf: &aws_config::SdkConfig) -> Result<Self> {
        Ok(Self {
            client: aws_sdk_sqs::Client::new(conf),
            url: std::env::var("IMPORT_QUEUE_URL")
                .map_err(|_| Error::Other("IMPORT_QUEUE_URL is not set".into()))?,
        })
    }
}

#[async_trait::async_trait]
impl Queue for SqsQueue {
    async fn send(&self, msg: JobMsg, delay_s: u32) -> Result<()> {
        self.client
            .send_message()
            .queue_url(&self.url)
            .message_body(serde_json::to_string(&msg).expect("serializable"))
            .delay_seconds(delay_s.min(900) as i32)
            .send()
            .await
            .map_err(|e| {
                Error::Other(format!(
                    "queue: {}",
                    aws_sdk_sqs::error::DisplayErrorContext(e)
                ))
            })?;
        Ok(())
    }
}

/// The sealing secret from Secrets Manager (`JIRA_SEAL_SECRET_ARN`), read on
/// first use and cached for the life of the Lambda instance.
pub struct SecretKeys {
    client: aws_sdk_secretsmanager::Client,
    arn: String,
    cell: OnceCell<Arc<Sealer>>,
}

impl SecretKeys {
    pub fn new(conf: &aws_config::SdkConfig) -> Result<Self> {
        Ok(Self {
            client: aws_sdk_secretsmanager::Client::new(conf),
            arn: std::env::var("JIRA_SEAL_SECRET_ARN")
                .map_err(|_| Error::Other("JIRA_SEAL_SECRET_ARN is not set".into()))?,
            cell: OnceCell::new(),
        })
    }
}

#[async_trait::async_trait]
impl Keys for SecretKeys {
    async fn sealer(&self) -> Result<Arc<Sealer>> {
        self.cell
            .get_or_try_init(|| async {
                let out = self
                    .client
                    .get_secret_value()
                    .secret_id(&self.arn)
                    .send()
                    .await
                    .map_err(|e| {
                        Error::Other(format!(
                            "sealing key: {}",
                            aws_sdk_secretsmanager::error::DisplayErrorContext(e)
                        ))
                    })?;
                let s = out
                    .secret_string()
                    .ok_or_else(|| Error::Other("sealing key secret is empty".into()))?;
                Ok(Arc::new(Sealer::new(s)?))
            })
            .await
            .cloned()
    }
}

/// Queue and keys for a Lambda, from the environment.
pub async fn services_from_env() -> Result<crate::Services> {
    let conf = aws_config::load_from_env().await;
    Ok(crate::Services {
        keys: Arc::new(SecretKeys::new(&conf)?),
        queue: Arc::new(SqsQueue::new(&conf)?),
        connect: crate::http_connector(),
    })
}
