//! Everything Stephen may ask GitHub. A [`Request`] can only be made for one of
//! these, and the transport takes nothing else. All of them read, but two:
//! trading the setup code for the new app's keys, and asking for the hour-long
//! token that reads. Neither changes anything in a repository, and the app has
//! no permission to. One read is a question in GraphQL ([`THREADS`]), because
//! GitHub's REST API doesn't say whether a review thread is resolved. Its text
//! is fixed: only the pull requests it asks about differ.

use crate::Error;
use serde_json::json;

/// `*` matches one path segment of letters, digits, `-`, `_` or `.`.
pub const READS: &[&str] = &[
    // Where the app is installed.
    "/app/installations",
    // Pull requests, listed and one by one.
    "/repos/*/*/pulls",
    "/repos/*/*/pulls/*",
    // Results of the checks on a commit.
    "/repos/*/*/commits/*/check-runs",
    // Runs of a workflow, one run, its jobs, and the names of what it made. Releases.
    "/repos/*/*/actions/workflows/*/runs",
    "/repos/*/*/actions/runs/*",
    "/repos/*/*/actions/runs/*/jobs",
    "/repos/*/*/actions/runs/*/artifacts",
    "/repos/*/*/releases",
    // Security alerts of three kinds. Lists only.
    "/repos/*/*/dependabot/alerts",
    "/repos/*/*/code-scanning/alerts",
    "/repos/*/*/secret-scanning/alerts",
    // The same by the repository's number: where GitHub sends requests for its old name.
    "/repositories/*/pulls",
    "/repositories/*/pulls/*",
    "/repositories/*/commits/*/check-runs",
    "/repositories/*/actions/workflows/*/runs",
    "/repositories/*/actions/runs/*",
    "/repositories/*/actions/runs/*/jobs",
    "/repositories/*/actions/runs/*/artifacts",
    "/repositories/*/releases",
    "/repositories/*/dependabot/alerts",
    "/repositories/*/code-scanning/alerts",
    "/repositories/*/secret-scanning/alerts",
];
pub const POSTS: &[&str] = &[
    "/app-manifests/*/conversions",
    "/app/installations/*/access_tokens",
];

/// The review threads of some pull requests: resolved or not, and what kind of
/// account began each. No words of theirs.
pub const THREADS: &str = "query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { \
    reviewThreads(first: 100) { nodes { isResolved \
    comments(first: 1) { nodes { authorAssociation author { __typename } } } } } } } }";

/// A listed request to api.github.com. `threads_of` are the pull requests that
/// [`THREADS`] is asked about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    post: bool,
    path: String,
    query: Vec<(&'static str, String)>,
    threads_of: Option<Vec<String>>,
}

impl Request {
    pub fn read(path: impl Into<String>) -> Result<Self, Error> {
        Self::listed(READS, false, path.into())
    }

    pub(crate) fn post(path: impl Into<String>) -> Result<Self, Error> {
        Self::listed(POSTS, true, path.into())
    }

    fn listed(list: &[&str], post: bool, path: String) -> Result<Self, Error> {
        if !list.iter().any(|p| matches(p, &path)) {
            return Err(Error::NotAllowed(path));
        }
        Ok(Self {
            post,
            path,
            query: Vec::new(),
            threads_of: None,
        })
    }

    /// [`THREADS`] about pull requests, by their `node_id`.
    pub(crate) fn threads(pulls: Vec<String>) -> Self {
        Self {
            post: true,
            path: "/graphql".into(),
            query: Vec::new(),
            threads_of: Some(pulls),
        }
    }

    /// The same read at the address GitHub redirects to, or None if that asks
    /// for anything else. `to` is a path on api.github.com.
    pub(crate) fn moved(&self, to: &str) -> Option<Self> {
        let path = to.split('?').next()?;
        if self.post || about(path)? != about(&self.path)? {
            return None;
        }
        let there = Self::read(path).ok()?;
        Some(self.query.iter().fold(there, |r, (k, v)| r.param(k, v)))
    }

    pub fn param(mut self, k: &'static str, v: impl ToString) -> Self {
        self.query.push((k, v.to_string()));
        self
    }

    pub fn is_post(&self) -> bool {
        self.post
    }

    pub fn path(&self) -> &str {
        &self.path
    }

    pub fn query(&self) -> &[(&'static str, String)] {
        &self.query
    }

    /// What to send along: nothing, but for [`THREADS`].
    pub fn body(&self) -> Option<String> {
        let ids = self.threads_of.as_ref()?;
        Some(json!({ "query": THREADS, "variables": { "ids": ids } }).to_string())
    }
}

/// What a path asks of a repository: the part after its name or number.
fn about(path: &str) -> Option<&str> {
    let (by_name, by_number) = (
        path.strip_prefix("/repos/"),
        path.strip_prefix("/repositories/"),
    );
    match by_name {
        Some(rest) => Some(rest.split_once('/')?.1.split_once('/')?.1),
        None => Some(by_number?.split_once('/')?.1),
    }
}

fn matches(pattern: &str, path: &str) -> bool {
    let (a, b): (Vec<_>, Vec<_>) = (pattern.split('/').collect(), path.split('/').collect());
    a.len() == b.len()
        && a.iter()
            .zip(&b)
            .all(|(p, s)| if *p == "*" { segment(s) } else { p == s })
}

fn segment(s: &str) -> bool {
    !s.is_empty()
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_requests_can_be_made() {
        for ok in [
            "/app/installations",
            "/repos/o/r.js/pulls",
            "/repos/o/r/pulls/12",
            "/repos/o/r/commits/abc/check-runs",
            "/repos/o/r/actions/workflows/ci.yml/runs",
            "/repos/o/r/actions/runs/1/jobs",
            "/repos/o/r/secret-scanning/alerts",
        ] {
            assert!(!Request::read(ok).unwrap().is_post(), "{ok}");
            assert!(Request::post(ok).is_err(), "{ok}");
        }
        for no in [
            "/user",
            "/repos/o/r",
            "/repos/o/r/contents/README.md",
            "/repos/o/r/issues",
            "/repos/o/r/pulls/12/merge",
            "/repos/o/r/actions/runs/1/rerun",
            "/repos/o/r/actions/runs/1/logs",
            "/repos/o/r/actions/artifacts/1/zip",
            "/repos/o/r/actions/workflows/ci.yml/dispatches",
            "/repos/o/r/actions/secrets",
            "/repos/o/r/secret-scanning/alerts/1",
            "/repos/o/r/secret-scanning/alerts/1/locations",
            "/repos/o/r/code-scanning/analyses",
            "/repos/o/../pulls",
            "/repos/o/r?x=/pulls",
            "/repos/o/r%2F/pulls",
            "/repos//r/pulls",
            "//evil.example/repos/o/r/pulls",
        ] {
            assert!(Request::read(no).is_err(), "{no}");
            assert!(Request::post(no).is_err(), "{no}");
        }
        assert!(
            Request::post("/app-manifests/abc/conversions")
                .unwrap()
                .is_post()
        );
        assert!(Request::post("/app/installations/1/access_tokens").is_ok());
        assert!(Request::read("/app/installations/1/access_tokens").is_err());
        assert!(Request::read("/graphql").is_err());
        assert!(Request::post("/graphql").is_err());
    }

    #[test]
    fn the_one_question_only_reads() {
        assert!(THREADS.starts_with("query("));
        assert!(!THREADS.contains("mutation") && !THREADS.contains("body"));
        // What is asked about can't change what is asked.
        let odd = "x\"}} mutation { a }";
        let r = Request::threads(vec![odd.into()]);
        let sent: serde_json::Value = serde_json::from_str(&r.body().unwrap()).unwrap();
        assert_eq!(sent["query"], THREADS);
        assert_eq!(sent["variables"]["ids"], json!([odd]));
        assert_eq!((r.path(), r.query()), ("/graphql", &[][..]));
        assert_eq!(r.moved("/graphql"), None);
        assert_eq!(Request::read("/app/installations").unwrap().body(), None);
    }

    #[test]
    fn a_redirect_may_only_change_the_repository() {
        let r = Request::read("/repos/o/old/pulls/12")
            .unwrap()
            .param("per_page", 50);
        for ok in [
            "/repositories/7/pulls/12",
            "/repositories/7/pulls/12?per_page=1",
            "/repos/o/new/pulls/12",
        ] {
            let to = r.moved(ok).unwrap();
            assert_eq!(to.path(), ok.split('?').next().unwrap());
            assert_eq!(to.query(), r.query());
        }
        for no in [
            "/repositories/7/pulls/13",
            "/repositories/7/pulls",
            "/repositories/7",
            "/repositories/7/contents/pulls/12",
            "/user",
            ".evil.example/repositories/7/pulls/12",
            "",
        ] {
            assert_eq!(r.moved(no), None, "{no}");
        }
        let post = Request::post("/app/installations/1/access_tokens").unwrap();
        assert_eq!(post.moved("/app/installations/1/access_tokens"), None);
    }
}
