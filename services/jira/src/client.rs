//! Typed read calls over a [`Transport`], with rate-limit handling: 429 and
//! 503 wait out `Retry-After` (or back off exponentially) up to a limit, and
//! longer waits surface as [`Error::RateLimited`] so the caller can re-queue.

use crate::model::*;
use crate::{Error, RawResponse, ReadRequest, Result, Transport};
use serde::de::DeserializeOwned;
use std::time::Duration;

/// Longest single wait done in-process; longer ones go back to the caller.
const MAX_INLINE_WAIT_S: u64 = 30;
const MAX_ATTEMPTS: u32 = 6;
pub const SEARCH_PAGE: u32 = 100;

pub struct Jira {
    t: Box<dyn Transport>,
}

impl Jira {
    pub fn new(t: impl Transport + 'static) -> Self {
        Self { t: Box::new(t) }
    }

    async fn send(&self, req: &ReadRequest) -> Result<RawResponse> {
        let mut attempt = 0;
        loop {
            attempt += 1;
            let res = self.t.get(req).await?;
            if res.status != 429 && res.status != 503 {
                return Ok(res);
            }
            // Exponential backoff when Jira gives no Retry-After: 1, 2, 4, 8 ... s.
            let wait = res.retry_after.unwrap_or(1 << (attempt - 1).min(5));
            if wait > MAX_INLINE_WAIT_S || attempt >= MAX_ATTEMPTS {
                return Err(Error::RateLimited(wait.max(1)));
            }
            tracing::info!(wait, path = req.path(), "jira rate limited; waiting");
            tokio::time::sleep(Duration::from_secs(wait)).await;
        }
    }

    pub async fn get_json<R: DeserializeOwned>(&self, req: ReadRequest) -> Result<R> {
        let res = self.send(&req).await?;
        let excerpt = || {
            let mut s: String = res.body.chars().take(300).collect();
            if s.is_empty() {
                s = format!("HTTP {}", res.status);
            }
            s
        };
        match res.status {
            200..=299 => serde_json::from_str(&res.body)
                .map_err(|e| Error::Decode(format!("{}: {e}", req.path()))),
            401 | 403 => Err(Error::Auth(excerpt())),
            404 => Err(Error::NotFound(req.path().to_owned())),
            400 => Err(Error::BadRequest(excerpt())),
            s => Err(Error::Http(format!("HTTP {s} from {}", req.path()))),
        }
    }

    pub async fn myself(&self) -> Result<User> {
        self.get_json(ReadRequest::new("/rest/api/3/myself")?).await
    }

    pub async fn fields(&self) -> Result<Vec<Field>> {
        self.get_json(ReadRequest::new("/rest/api/3/field")?).await
    }

    /// Every project the account can browse.
    pub async fn projects(&self) -> Result<Vec<ProjectSummary>> {
        let mut out = Vec::new();
        loop {
            let page: ProjectPage = self
                .get_json(
                    ReadRequest::new("/rest/api/3/project/search")?
                        .param("startAt", out.len())
                        .param("maxResults", 50)
                        .param("orderBy", "key"),
                )
                .await?;
            let n = page.values.len();
            out.extend(page.values);
            if n == 0 || page.is_last.unwrap_or(true) || out.len() >= 5000 {
                return Ok(out);
            }
        }
    }

    pub async fn project(&self, key: &str) -> Result<ProjectSummary> {
        self.get_json(ReadRequest::new(format!("/rest/api/3/project/{key}"))?)
            .await
    }

    /// One page of the enhanced JQL search (GET form).
    pub async fn search(
        &self,
        jql: &str,
        fields: &[String],
        token: Option<&str>,
    ) -> Result<SearchPage> {
        let mut req = ReadRequest::new("/rest/api/3/search/jql")?
            .param("jql", jql)
            .param("fields", fields.join(","))
            .param("maxResults", SEARCH_PAGE);
        if let Some(t) = token {
            req = req.param("nextPageToken", t);
        }
        self.get_json(req).await
    }

    /// All comments on an issue, oldest first.
    pub async fn comments(&self, issue_id: &str) -> Result<Vec<Comment>> {
        let mut out = Vec::new();
        loop {
            let page: CommentPage = self
                .get_json(
                    ReadRequest::new(format!("/rest/api/3/issue/{issue_id}/comment"))?
                        .param("startAt", out.len())
                        .param("maxResults", 100)
                        .param("orderBy", "created"),
                )
                .await?;
            let n = page.comments.len();
            out.extend(page.comments);
            if n == 0 || out.len() as u64 >= page.total.unwrap_or(0) || out.len() >= 10_000 {
                return Ok(out);
            }
        }
    }

    /// Boards that show a project.
    pub async fn boards(&self, project_key: &str) -> Result<Vec<Board>> {
        self.agile_pages(|start| {
            ReadRequest::new("/rest/agile/1.0/board").map(|r| {
                r.param("projectKeyOrId", project_key)
                    .param("startAt", start)
                    .param("maxResults", 50)
            })
        })
        .await
    }

    /// Sprints of a scrum board, all states.
    pub async fn sprints(&self, board_id: i64) -> Result<Vec<Sprint>> {
        self.agile_pages(|start| {
            ReadRequest::new(format!("/rest/agile/1.0/board/{board_id}/sprint"))
                .map(|r| r.param("startAt", start).param("maxResults", 50))
        })
        .await
    }

    async fn agile_pages<V: DeserializeOwned>(
        &self,
        req: impl Fn(usize) -> Result<ReadRequest>,
    ) -> Result<Vec<V>> {
        let mut out = Vec::new();
        loop {
            let page: AgilePage<V> = self.get_json(req(out.len())?).await?;
            let n = page.values.len();
            out.extend(page.values);
            if n == 0 || page.is_last.unwrap_or(true) || out.len() >= 5000 {
                return Ok(out);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Replies from a script, in order.
    struct Script(Mutex<Vec<RawResponse>>);

    #[async_trait::async_trait]
    impl Transport for Script {
        async fn get(&self, _: &ReadRequest) -> Result<RawResponse> {
            Ok(self.0.lock().unwrap().remove(0))
        }
    }

    fn r(status: u16, retry_after: Option<u64>, body: &str) -> RawResponse {
        RawResponse {
            status,
            retry_after,
            body: body.into(),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn waits_out_short_rate_limits() {
        let j = Jira::new(Script(Mutex::new(vec![
            r(429, Some(5), ""),
            r(503, None, ""),
            r(200, None, r#"{"accountId":"a1","displayName":"A"}"#),
        ])));
        let started = tokio::time::Instant::now();
        assert_eq!(j.myself().await.unwrap().account_id, "a1");
        // 5 s from Retry-After, then 2 s of backoff.
        assert_eq!(started.elapsed().as_secs(), 7);
    }

    #[tokio::test(start_paused = true)]
    async fn hands_long_waits_back() {
        let j = Jira::new(Script(Mutex::new(vec![r(429, Some(120), "")])));
        assert!(matches!(j.myself().await, Err(Error::RateLimited(120))));
    }

    #[tokio::test]
    async fn maps_errors() {
        let j = Jira::new(Script(Mutex::new(vec![
            r(401, None, "Unauthorized"),
            r(404, None, ""),
        ])));
        assert!(matches!(j.myself().await, Err(Error::Auth(_))));
        assert!(matches!(j.project("NOPE").await, Err(Error::NotFound(_))));
    }
}
