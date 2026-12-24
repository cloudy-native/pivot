//! The read-only guarantee, part 1: the only request the transport can send is
//! a [`ReadRequest`], which has no method (it is always GET) and can only be
//! built for an allowlisted read endpoint. Part 2 is `tests/read_only.rs`,
//! which fails the build's tests if any code could send anything else.

use crate::Error;

/// Every Jira endpoint Stephen may call. All are documented GET (read) endpoints.
/// `*` matches one path segment of letters, digits, `-` or `_`.
pub const ALLOWED: &[&str] = &[
    // Who the token belongs to (connection check).
    "/rest/api/3/myself",
    // Field ids for sprint and story points.
    "/rest/api/3/field",
    // Projects.
    "/rest/api/3/project/search",
    "/rest/api/3/project/*",
    // Issues: the enhanced JQL search, GET form (nextPageToken paging).
    "/rest/api/3/search/jql",
    // Comments beyond the ones the search returns inline.
    "/rest/api/3/issue/*/comment",
    // Boards and sprints (Jira Software agile API).
    "/rest/agile/1.0/board",
    "/rest/agile/1.0/board/*/sprint",
];

/// A GET request to an allowlisted Jira endpoint. There is deliberately no way
/// to give it a method or a body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadRequest {
    path: String,
    query: Vec<(String, String)>,
}

impl ReadRequest {
    pub fn new(path: impl Into<String>) -> Result<Self, Error> {
        let path = path.into();
        if !is_allowed(&path) {
            return Err(Error::NotAllowed(path));
        }
        Ok(Self {
            path,
            query: Vec::new(),
        })
    }

    pub fn param(mut self, k: &str, v: impl ToString) -> Self {
        self.query.push((k.to_owned(), v.to_string()));
        self
    }

    pub fn path(&self) -> &str {
        &self.path
    }

    pub fn query(&self) -> &[(String, String)] {
        &self.query
    }

    /// `path?k=v&...` (unencoded), for logs and test fakes.
    pub fn display(&self) -> String {
        let mut s = self.path.clone();
        for (i, (k, v)) in self.query.iter().enumerate() {
            s.push(if i == 0 { '?' } else { '&' });
            s.push_str(k);
            s.push('=');
            s.push_str(v);
        }
        s
    }
}

fn segment_ok(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn is_allowed(path: &str) -> bool {
    let got: Vec<&str> = path.split('/').collect();
    ALLOWED.iter().any(|pattern| {
        let want: Vec<&str> = pattern.split('/').collect();
        want.len() == got.len()
            && want
                .iter()
                .zip(&got)
                .all(|(w, g)| if *w == "*" { segment_ok(g) } else { w == g })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_only_listed_reads() {
        for ok in [
            "/rest/api/3/myself",
            "/rest/api/3/project/DIN",
            "/rest/api/3/search/jql",
            "/rest/api/3/issue/10001/comment",
            "/rest/agile/1.0/board/12/sprint",
        ] {
            assert!(ReadRequest::new(ok).is_ok(), "{ok}");
        }
        for bad in [
            // Writes (these are POST/PUT/DELETE in Jira, and not listed anyway).
            "/rest/api/3/issue",
            "/rest/api/3/issue/DIN-1",
            "/rest/api/3/issue/DIN-1/transitions",
            "/rest/api/3/issue/DIN-1/comment/1",
            "/rest/api/3/issue/bulk",
            "/rest/api/3/search",
            "/rest/api/3/search/approximate-count",
            "/rest/agile/1.0/sprint/1/issue",
            "/rest/api/3/project",
            // Tricks.
            "/rest/api/3/project/../issue",
            "/rest/api/3/project/DIN?x=1",
            "/rest/api/3/project/",
            "/rest/api/3/myself/",
            "rest/api/3/myself",
            "https://evil.example/rest/api/3/myself",
            "",
        ] {
            assert!(
                matches!(ReadRequest::new(bad), Err(Error::NotAllowed(_))),
                "{bad}"
            );
        }
    }

    #[test]
    fn every_allowed_endpoint_is_a_read() {
        // Jira's write endpoints all live under paths that are absent here;
        // keep this list in step with the docs if ALLOWED grows.
        for p in ALLOWED {
            assert!(
                ![
                    "transitions",
                    "bulk",
                    "attachments",
                    "worklog",
                    "properties",
                    "watchers",
                    "votes"
                ]
                .iter()
                .any(|w| p.contains(w)),
                "{p}"
            );
        }
    }
}
