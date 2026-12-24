//! The only way to GitHub's and Linear's issues: a [`Request`], to the one
//! address it belongs to, with no redirects.

use crate::{Error, Reply, Request, Result, Transport};
use std::time::Duration;

const GITHUB: &str = "https://api.github.com";
const LINEAR: &str = "https://api.linear.app/graphql";

pub struct Http(reqwest::Client);

impl Http {
    pub fn new() -> Result<Self> {
        reqwest::Client::builder()
            // A redirect could lead elsewhere with the token.
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(12))
            .user_agent("stephen (read-only)")
            .build()
            .map(Self)
            .map_err(|e| Error::Http(e.to_string()))
    }
}

#[async_trait::async_trait]
impl Transport for Http {
    async fn send(&self, req: &Request, token: &str) -> Result<Reply> {
        let r = match req.query() {
            // GraphQL reads are POSTs. The text is one of two fixed queries.
            Some(query) => self
                .0
                .post(LINEAR)
                .header("content-type", "application/json")
                .header("authorization", token)
                .body(query),
            None => {
                let r = self
                    .0
                    .get(format!("{GITHUB}{}", req.path()))
                    .header("accept", "application/vnd.github+json")
                    .header("x-github-api-version", "2022-11-28");
                if token.is_empty() {
                    r
                } else {
                    r.bearer_auth(token)
                }
            }
        };
        let failed = |e: reqwest::Error| Error::Http(e.without_url().to_string());
        let res = r.send().await.map_err(failed)?;
        let status = res.status().as_u16();
        let none_left = res
            .headers()
            .get("x-ratelimit-remaining")
            .is_some_and(|v| v == "0");
        Ok(Reply {
            status,
            limited: status == 429 || status == 403 && none_left,
            body: res.text().await.map_err(failed)?,
        })
    }
}
