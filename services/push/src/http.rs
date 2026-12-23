//! The only way out: one `POST` to a push service. Anything else is refused
//! here, whatever the caller checked (see jira/tests/read_only.rs).

use crate::{Message, Sender, allowed};
use std::time::Duration;

/// An undelivered message is dropped after a day: Home still has the step.
const KEEP_S: u64 = 24 * 3600;

pub struct Http(reqwest::Client);

impl Http {
    pub fn new() -> Result<Self, reqwest::Error> {
        Ok(Self(
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(4))
                .build()?,
        ))
    }
}

#[async_trait::async_trait]
impl Sender for Http {
    async fn send(&self, m: Message) -> Result<u16, String> {
        if !allowed(&m.endpoint) {
            return Err("not a push service".into());
        }
        let res = self
            .0
            .post(&m.endpoint)
            .header("authorization", m.authorization)
            .header("content-encoding", "aes128gcm")
            .header("content-type", "application/octet-stream")
            .header("ttl", KEEP_S.to_string())
            .header("urgency", "high")
            // A newer step on the same task replaces one not delivered yet.
            .header("topic", m.topic)
            .body(m.body)
            .send()
            .await
            // The address is a secret of the device: keep it out of the logs.
            .map_err(|e| e.without_url().to_string())?;
        Ok(res.status().as_u16())
    }
}
