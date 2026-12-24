//! Issues from GitHub and Linear, a page at a time. Read-only: the four
//! requests below are all this crate can send. The token comes with each
//! call and is kept nowhere.

#[cfg(feature = "fixtures")]
pub mod fixtures;
pub mod http;

use serde_json::{Value, json};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// Something to tell the person, in their words.
    #[error("{0}")]
    Refused(String),
    #[error("Can't reach it: {0}")]
    Http(String),
}

pub type Result<T> = std::result::Result<T, Error>;

fn refused<T>(m: impl Into<String>) -> Result<T> {
    Err(Error::Refused(m.into()))
}

/// A GitHub repository's "owner/name", checked, so it can go in a path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Repo(String);

impl Repo {
    /// Takes "owner/name" or the repository's address.
    pub fn parse(s: &str) -> Result<Self> {
        let s = s.trim().trim_end_matches('/');
        let s = s.strip_prefix("https://").unwrap_or(s);
        let s = s.strip_prefix("github.com/").unwrap_or(s);
        let s = s.strip_suffix(".git").unwrap_or(s);
        let part = |p: &str| {
            (1..=100).contains(&p.len())
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                && p.bytes().any(|b| b != b'.')
        };
        match s.split('/').collect::<Vec<_>>()[..] {
            [owner, name] if part(owner) && part(name) => Ok(Self(format!("{owner}/{name}"))),
            _ => refused("Give the repository as owner/name"),
        }
    }
}

/// Everything that can be asked. Private: the functions of [`Client`] make them.
#[derive(Debug, Clone)]
enum Ask {
    Repo(Repo),
    RepoIssues {
        repo: Repo,
        closed: bool,
        page: u32,
    },
    Teams,
    TeamIssues {
        team: String,
        closed: bool,
        after: Option<String>,
    },
}

#[derive(Debug, Clone)]
pub struct Request(Ask);

/// Issues in one page. For Linear this also keeps a query's cost well under its limit.
const PAGE: usize = 100;

const TEAMS: &str = "query { teams(first: 250) { nodes { id key name } } }";
const TEAM_ISSUES: &str = "query($filter: IssueFilter, $after: String, $closed: Boolean) { \
    issues(filter: $filter, after: $after, includeArchived: $closed, first: 100) { \
    nodes { id identifier url title description priority createdAt updatedAt \
    state { type } team { id key name } labels(first: 20) { nodes { name } } } \
    pageInfo { hasNextPage endCursor } } }";

impl Request {
    /// For GitHub: path and query.
    pub fn path(&self) -> String {
        match &self.0 {
            Ask::Repo(r) => format!("/repos/{}", r.0),
            Ask::RepoIssues { repo, closed, page } => format!(
                "/repos/{}/issues?state={}&sort=created&direction=asc&per_page={PAGE}&page={page}",
                repo.0,
                if *closed { "all" } else { "open" },
            ),
            Ask::Teams | Ask::TeamIssues { .. } => String::new(),
        }
    }

    /// For Linear: a fixed query, with what varies in its variables.
    pub fn query(&self) -> Option<String> {
        match &self.0 {
            Ask::Repo(_) | Ask::RepoIssues { .. } => None,
            Ask::Teams => Some(json!({ "query": TEAMS }).to_string()),
            Ask::TeamIssues {
                team,
                closed,
                after,
            } => {
                let mut filter = json!({ "team": { "id": { "eq": team } } });
                if !closed {
                    filter["state"] =
                        json!({ "type": { "nin": ["completed", "canceled", "duplicate"] } });
                }
                Some(
                    json!({ "query": TEAM_ISSUES,
                        "variables": { "filter": filter, "after": after, "closed": closed } })
                    .to_string(),
                )
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct Reply {
    pub status: u16,
    /// Out of requests for now.
    pub limited: bool,
    pub body: String,
}

#[async_trait::async_trait]
pub trait Transport: Send + Sync {
    /// An empty token sends none (public repositories).
    async fn send(&self, req: &Request, token: &str) -> Result<Reply>;
}

/// Where issues come from: becomes a project.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    /// Stays the same when it is renamed.
    pub id: String,
    /// "owner/name", or a Linear team's key.
    pub key: String,
    pub name: String,
}

/// An issue as a Stephen task.
#[derive(Debug, Clone, PartialEq)]
pub struct Issue {
    pub id: String,
    /// "owner/name#12" or "ENG-12".
    pub key: String,
    pub number: i64,
    pub url: String,
    pub title: String,
    pub text: String,
    pub bug: bool,
    pub status: &'static str,
    pub priority: &'static str,
    pub labels: Vec<String>,
    pub created: Option<String>,
    pub updated: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Page {
    /// None: a page of Linear issues with none in it.
    pub source: Option<Source>,
    pub issues: Vec<Issue>,
    /// Pass it back for the next page.
    pub next: Option<String>,
}

pub struct Client(Box<dyn Transport>);

impl Client {
    pub fn new(t: impl Transport + 'static) -> Self {
        Self(Box::new(t))
    }

    async fn github(&self, ask: Ask, token: &str) -> Result<Value> {
        let r = self.0.send(&Request(ask), token).await?;
        match r.status {
            _ if r.limited && token.is_empty() => refused(
                "GitHub allows only a few requests an hour without a token. Add one, or try again later",
            ),
            _ if r.limited => {
                refused("GitHub's limit on requests is reached. Try again in an hour")
            }
            200 => serde_json::from_str(&r.body)
                .or_else(|_| refused("GitHub's answer wasn't readable. Try again")),
            401 => refused("GitHub didn't accept that token"),
            301 | 302 | 307 | 308 => refused("That repository has moved. Use its new name"),
            403 | 404 if token.is_empty() => refused(
                "GitHub shows no such repository to the public. For a private one, add a token",
            ),
            403 | 404 => refused(
                "That token can't read this repository's issues. Check the name, and that the token has Issues: read",
            ),
            410 => refused("Issues are turned off in that repository"),
            s => refused(format!("GitHub answered {s}. Try again")),
        }
    }

    async fn linear(&self, ask: Ask, token: &str) -> Result<Value> {
        let r = self.0.send(&Request(ask), token).await?;
        let v: Value = serde_json::from_str(&r.body).unwrap_or_default();
        let code = v["errors"][0]["extensions"]["code"].as_str().unwrap_or("");
        if r.limited || code == "RATELIMITED" {
            return refused("Linear's limit on requests is reached. Try again in an hour");
        }
        if matches!(r.status, 401 | 403) || code == "AUTHENTICATION_ERROR" {
            return refused("Linear didn't accept that key");
        }
        if r.status != 200 || v["errors"].is_array() || !v["data"].is_object() {
            return refused(format!("Linear answered {}. Try again", r.status));
        }
        Ok(v["data"].clone())
    }

    /// The Linear teams a key can see.
    pub async fn teams(&self, token: &str) -> Result<Vec<Source>> {
        let v = self.linear(Ask::Teams, token).await?;
        Ok(list(&v["teams"]["nodes"]).map(team).collect())
    }

    pub async fn team_issues(
        &self,
        token: &str,
        id: &str,
        closed: bool,
        after: Option<String>,
    ) -> Result<Page> {
        let ask = Ask::TeamIssues {
            team: id.to_owned(),
            closed,
            after,
        };
        let v = self.linear(ask, token).await?;
        let (nodes, info) = (&v["issues"]["nodes"], &v["issues"]["pageInfo"]);
        Ok(Page {
            source: list(nodes).next().map(|i| team(&i["team"])),
            issues: list(nodes).filter_map(linear_issue).collect(),
            next: (info["hasNextPage"] == true)
                .then(|| text(&info["endCursor"]))
                .filter(|c| !c.is_empty()),
        })
    }

    /// `after`: the page number an earlier page gave as `next`.
    pub async fn repo_issues(
        &self,
        token: &str,
        repo: &Repo,
        closed: bool,
        after: Option<String>,
    ) -> Result<Page> {
        let page = match after.map(|a| a.parse::<u32>()) {
            None => 1,
            Some(Ok(n)) if n > 1 => n,
            _ => return refused("Start the import again"),
        };
        let r = self.github(Ask::Repo(repo.clone()), token).await?;
        let ask = Ask::RepoIssues {
            repo: repo.clone(),
            closed,
            page,
        };
        let v = self.github(ask, token).await?;
        let key = text(&r["full_name"]);
        Ok(Page {
            issues: list(&v)
                // GitHub counts pull requests as issues.
                .filter(|i| i["pull_request"].is_null())
                .filter_map(|i| github_issue(&key, i))
                .collect(),
            next: (list(&v).count() == PAGE).then(|| (page + 1).to_string()),
            source: Some(Source {
                id: r["id"].to_string(),
                name: text(&r["name"]),
                key,
            }),
        })
    }
}

fn list(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}

/// Text the database can hold: it refuses NUL.
fn text(v: &Value) -> String {
    v.as_str().unwrap_or("").replace('\0', "")
}

fn clip(s: String, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((i, _)) => s[..i].to_owned(),
        None => s,
    }
}

fn title(v: &Value) -> String {
    let t = text(v).trim().to_owned();
    if t.is_empty() {
        "Untitled".into()
    } else {
        clip(t, 500)
    }
}

/// The first 20, 50 characters each.
fn labels(v: &Value) -> Vec<String> {
    list(v)
        .map(|l| clip(text(&l["name"]).trim().to_owned(), 50))
        .filter(|l| !l.is_empty())
        .take(20)
        .collect()
}

fn is_bug(labels: &[String]) -> bool {
    labels.iter().any(|l| l.eq_ignore_ascii_case("bug"))
}

fn team(t: &Value) -> Source {
    Source {
        id: text(&t["id"]),
        key: text(&t["key"]),
        name: text(&t["name"]),
    }
}

fn github_issue(repo: &str, i: &Value) -> Option<Issue> {
    let number = i["number"].as_i64()?;
    let labels = labels(&i["labels"]);
    let ours = matches!(
        i["author_association"].as_str(),
        Some("OWNER" | "MEMBER" | "COLLABORATOR")
    );
    Some(Issue {
        id: i["id"].as_i64()?.to_string(),
        key: format!("{repo}#{number}"),
        number,
        url: text(&i["html_url"]),
        title: title(&i["title"]),
        text: clip(text(&i["body"]), 100_000),
        bug: is_bug(&labels) || i["type"]["name"] == "Bug",
        status: match (i["state"].as_str(), i["state_reason"].as_str()) {
            (Some("closed"), Some("not_planned" | "duplicate")) => "dropped",
            (Some("closed"), _) => "done",
            // Anyone can open an issue in a public repository, and an agent
            // reads what is Ready. A stranger's issue waits for the human.
            _ if ours => "ready",
            _ => "later",
        },
        priority: "medium",
        labels,
        created: i["created_at"].as_str().map(str::to_owned),
        updated: i["updated_at"].as_str().map(str::to_owned),
    })
}

fn linear_issue(i: &Value) -> Option<Issue> {
    let key = text(&i["identifier"]);
    let number = key.rsplit('-').next()?.parse().ok()?;
    let labels = labels(&i["labels"]["nodes"]);
    Some(Issue {
        id: i["id"].as_str()?.to_owned(),
        key,
        number,
        url: text(&i["url"]),
        title: title(&i["title"]),
        text: clip(text(&i["description"]), 100_000),
        bug: is_bug(&labels),
        status: match i["state"]["type"].as_str() {
            Some("unstarted") => "ready",
            Some("started") => "doing",
            Some("completed") => "done",
            Some("canceled" | "duplicate") => "dropped",
            // Triage and backlog.
            _ => "later",
        },
        priority: match i["priority"].as_f64().unwrap_or(0.0) as i64 {
            1 => "highest",
            2 => "high",
            4 => "low",
            // 3, and 0 for none.
            _ => "medium",
        },
        labels,
        created: i["createdAt"].as_str().map(str::to_owned),
        updated: i["updatedAt"].as_str().map(str::to_owned),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repositories() {
        for s in [
            "me/app.js",
            "https://github.com/me/app.js",
            " github.com/me/app.js.git ",
            "me/app.js/",
        ] {
            assert_eq!(Repo::parse(s).unwrap().0, "me/app.js", "{s}");
        }
        for s in [
            "",
            "app",
            "me/",
            "me/..",
            "../app",
            "me/app/issues",
            "me/a?b",
            "me/a b",
            "https://evil.com/me/app",
        ] {
            assert!(Repo::parse(s).is_err(), "{s}");
        }
    }

    #[test]
    fn linear_ids_travel_as_variables() {
        let q = Request(Ask::TeamIssues {
            team: "x\" } } evil".into(),
            closed: false,
            after: None,
        });
        let v: Value = serde_json::from_str(&q.query().unwrap()).unwrap();
        assert_eq!(v["query"], TEAM_ISSUES);
        assert_eq!(v["variables"]["filter"]["team"]["id"]["eq"], "x\" } } evil");
    }

    #[test]
    fn long_text_is_cut_between_characters() {
        assert_eq!(clip("ééé".into(), 2), "éé");
        assert_eq!(text(&json!("a\0b")), "ab");
    }
}
