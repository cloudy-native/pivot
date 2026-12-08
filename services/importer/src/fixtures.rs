//! A fake Jira site for tests: serves `jira/fixtures/*.json` and records every
//! request. Like the real transport it only has `get`.

use jira::{RawResponse, ReadRequest, Transport};
use std::sync::{Arc, Mutex};

macro_rules! fixture {
    ($name:literal) => {
        include_str!(concat!("../../jira/fixtures/", $name))
    };
}

#[derive(Clone, Default)]
pub struct Fixtures {
    /// Every request, as `path?query`.
    pub log: Arc<Mutex<Vec<String>>>,
    /// Responses to return first for a path (e.g. a 429), in order.
    pub inject: Arc<Mutex<Vec<(String, RawResponse)>>>,
}

pub const SITE: &str = "https://example.atlassian.net";

impl Fixtures {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn requests(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }

    pub fn connector(&self) -> crate::Connector {
        let f = self.clone();
        std::sync::Arc::new(move |_site, _email, _token| Ok(jira::Jira::new(f.clone())))
    }

    fn body(req: &ReadRequest) -> Option<&'static str> {
        let q = |k: &str| {
            req.query()
                .iter()
                .find(|(n, _)| n == k)
                .map(|(_, v)| v.as_str())
        };
        Some(match req.path() {
            "/rest/api/3/myself" => fixture!("myself.json"),
            "/rest/api/3/field" => fixture!("field.json"),
            "/rest/api/3/project/search" => fixture!("project-search.json"),
            "/rest/api/3/project/DIN" => fixture!("project-DIN.json"),
            "/rest/api/3/search/jql" => match q("nextPageToken") {
                None if q("jql")?.starts_with("project = \"DIN\"") => fixture!("search-DIN-1.json"),
                Some("page-2") => fixture!("search-DIN-2.json"),
                _ => return None,
            },
            "/rest/api/3/issue/10002/comment" => fixture!("comments-10002.json"),
            "/rest/agile/1.0/board" if q("projectKeyOrId") == Some("DIN") => {
                fixture!("boards-DIN.json")
            }
            "/rest/agile/1.0/board/1/sprint" => fixture!("sprints-1.json"),
            _ => return None,
        })
    }
}

#[async_trait::async_trait]
impl Transport for Fixtures {
    async fn get(&self, req: &ReadRequest) -> jira::Result<RawResponse> {
        self.log.lock().unwrap().push(req.display());
        {
            let mut inject = self.inject.lock().unwrap();
            if let Some(i) = inject.iter().position(|(p, _)| p == req.path()) {
                return Ok(inject.remove(i).1);
            }
        }
        Ok(match Self::body(req) {
            Some(b) => RawResponse {
                status: 200,
                retry_after: None,
                body: b.into(),
            },
            None => RawResponse {
                status: 404,
                retry_after: None,
                body: r#"{"errorMessages":["Not found"]}"#.into(),
            },
        })
    }
}
