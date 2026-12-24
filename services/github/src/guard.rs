//! Everything Stephen may ask GitHub. A [`Request`] can only be made for one of
//! these, and the transport takes nothing else. All of them read, but two:
//! trading the setup code for the new app's keys, and asking for the hour-long
//! token that reads. Neither changes anything in a repository, and the app has
//! no permission to.

use crate::Error;

/// `*` matches one path segment of letters, digits, `-`, `_` or `.`.
pub const READS: &[&str] = &[
    // Where the app is installed.
    "/app/installations",
    // Pull requests, listed and one by one.
    "/repos/*/*/pulls",
    "/repos/*/*/pulls/*",
    // Results of the checks on a commit.
    "/repos/*/*/commits/*/check-runs",
];
pub const POSTS: &[&str] = &[
    "/app-manifests/*/conversions",
    "/app/installations/*/access_tokens",
];

/// A listed request to api.github.com.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    post: bool,
    path: String,
    query: Vec<(&'static str, String)>,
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
        })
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
    }
}
