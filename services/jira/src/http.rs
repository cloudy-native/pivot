//! The only HTTP client in Stephen that talks to Jira. It sends GET and nothing
//! else: there is one `.get(` call below, no other verb, no redirects.
//! `tests/read_only.rs` checks this file (and that no other file uses reqwest).

use crate::{Error, RawResponse, ReadRequest, Result, Transport, site};
use std::time::Duration;

pub struct HttpTransport {
    client: reqwest::Client,
    site: String,
    email: String,
    token: String,
}

impl HttpTransport {
    pub fn new(site_url: &str, email: &str, token: &str) -> Result<Self> {
        let client = reqwest::Client::builder()
            // A redirect could lead off the Jira site with our credentials.
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .user_agent("stephen-importer (read-only)")
            .build()
            .map_err(|e| Error::Http(e.to_string()))?;
        Ok(Self {
            client,
            site: site::normalize(site_url)?,
            email: email.to_owned(),
            token: token.to_owned(),
        })
    }
}

#[async_trait::async_trait]
impl Transport for HttpTransport {
    async fn get(&self, req: &ReadRequest) -> Result<RawResponse> {
        let mut url = url::Url::parse(&self.site).map_err(|e| Error::Http(e.to_string()))?;
        url.set_path(req.path());
        if !req.query().is_empty() {
            url.query_pairs_mut().extend_pairs(req.query());
        }
        let res = self
            .client
            .get(url)
            .basic_auth(&self.email, Some(&self.token))
            .header("accept", "application/json")
            .send()
            .await
            .map_err(|e| Error::Http(e.without_url().to_string()))?;
        let status = res.status().as_u16();
        let retry_after = res
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse().ok());
        let body = res.text().await.map_err(|e| Error::Http(e.to_string()))?;
        Ok(RawResponse {
            status,
            retry_after,
            body,
        })
    }
}
