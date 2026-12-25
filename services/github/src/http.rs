//! The only way to GitHub: a [`Request`] from the list in guard.rs, to
//! api.github.com, with the body it has, if any. A redirect isn't
//! taken here: where it leads is told, if that is on the same host.

use crate::{Error, Reply, Request, Result, Transport};
use std::time::Duration;

const API: &str = "https://api.github.com";

pub struct Http(reqwest::Client);

impl Http {
    pub fn new() -> Result<Self> {
        reqwest::Client::builder()
            // A redirect could lead elsewhere with the token.
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .user_agent("stephen (read-only)")
            .build()
            .map(Self)
            .map_err(|e| Error::Http(e.to_string()))
    }
}

#[async_trait::async_trait]
impl Transport for Http {
    async fn send(&self, req: &Request, bearer: Option<&str>) -> Result<Reply> {
        let url = format!("{API}{}", req.path());
        let r = if req.is_post() {
            self.0.post(url)
        } else {
            self.0.get(url)
        };
        let r = r
            .query(req.query())
            .header("accept", "application/vnd.github+json")
            .header("x-github-api-version", "2022-11-28");
        let r = match bearer {
            Some(t) => r.bearer_auth(t),
            None => r,
        };
        let r = match req.body() {
            Some(b) => r.body(b),
            None => r,
        };
        let failed = |e: reqwest::Error| Error::Http(e.without_url().to_string());
        let res = r.send().await.map_err(failed)?;
        let status = res.status().as_u16();
        let limited = status == 429
            || res
                .headers()
                .get("x-ratelimit-remaining")
                .is_some_and(|v| v == "0")
                && status == 403;
        let moved = res
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .and_then(|to| to.strip_prefix(API))
            .map(str::to_owned);
        Ok(Reply {
            status,
            limited,
            moved,
            body: res.text().await.map_err(failed)?,
        })
    }
}
