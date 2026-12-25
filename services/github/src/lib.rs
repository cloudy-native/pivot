//! What Stephen knows of GitHub: which pull requests a workspace's repositories
//! have, how each stands, and how its checks went. It only reads (guard.rs).
//!
//! Each workspace registers a GitHub App of its own, private to its owner, so
//! deployments and workspaces share no key. The app signs a short-lived token
//! with its private key, trades it for one that lasts an hour, and reads with
//! that. No Stephen types here, and nothing of Jira.

pub mod builds;
#[cfg(feature = "fixtures")]
pub mod fixtures;
pub mod guard;
pub mod http;
pub mod releases;

use aws_lc_rs::{
    hmac,
    rand::SystemRandom,
    signature::{RSA_PKCS1_SHA256, RsaKeyPair},
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD as B64},
};
use futures_util::future::join_all;
pub use guard::Request;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// A request that isn't listed. Never sent.
    #[error("not a listed GitHub request: {0}")]
    NotAllowed(String),
    #[error("GitHub refused the app's key")]
    Auth,
    #[error("not found on GitHub, or the app can't see it")]
    NotFound,
    #[error("GitHub is limiting requests")]
    Limited,
    #[error("GitHub request failed: {0}")]
    Http(String),
    #[error("{0}")]
    Invalid(&'static str),
}
pub type Result<T> = std::result::Result<T, Error>;

pub struct Reply {
    pub status: u16,
    /// Refused for asking too often.
    pub limited: bool,
    /// Where a redirect leads, as a path on api.github.com.
    pub moved: Option<String>,
    pub body: String,
}

#[async_trait::async_trait]
pub trait Transport: Send + Sync {
    async fn send(&self, req: &Request, bearer: Option<&str>) -> Result<Reply>;
}

/// The app GitHub made from our registration form. The keys are shown once.
#[derive(Deserialize)]
pub struct Registered {
    pub id: u64,
    pub slug: String,
    pub name: String,
    pub html_url: String,
    pub owner: Login,
    pub pem: String,
    pub webhook_secret: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Login {
    pub login: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Pull {
    pub number: u64,
    /// What the review threads are asked by.
    pub node_id: String,
    pub html_url: String,
    pub title: String,
    state: String,
    #[serde(default)]
    pub draft: bool,
    pub merged_at: Option<String>,
    pub updated_at: String,
    user: Option<Login>,
    #[serde(default)]
    assignees: Vec<Login>,
    #[serde(default)]
    requested_reviewers: Vec<Login>,
    head: Side,
    base: Side,
}

#[derive(Debug, Clone, Deserialize)]
struct Side {
    #[serde(rename = "ref")]
    name: String,
    sha: String,
    /// None once a fork is deleted.
    repo: Option<Repo>,
}

#[derive(Debug, Clone, Deserialize)]
struct Repo {
    id: u64,
}

impl Pull {
    pub fn state(&self) -> &'static str {
        match (&self.merged_at, self.state.as_str()) {
            (Some(_), _) => "merged",
            (_, "open") => "open",
            _ => "closed",
        }
    }

    /// Its repository as GitHub calls it now, `Owner/Repo`. Not the name it was
    /// asked for by, if that has changed since.
    pub fn repo(&self) -> Option<&str> {
        let rest = self.html_url.strip_prefix("https://github.com/")?;
        rest.strip_suffix(&format!("/pull/{}", self.number))
            .filter(|r| r.split('/').count() == 2)
    }

    pub fn commit(&self) -> &str {
        &self.head.sha
    }

    /// Its branch is in the repository itself, so someone with write access
    /// made it. Anyone can open one from a fork.
    pub fn from_inside(&self) -> bool {
        matches!((&self.head.repo, &self.base.repo), (Some(h), Some(b)) if h.id == b.id)
    }

    /// Whether it is `login`'s turn: asked to review it or assigned to it, or
    /// it was opened in their name (as agents do) and nobody else was asked.
    pub fn waits_for(&self, login: &str) -> bool {
        let me = |l: &Login| l.login.eq_ignore_ascii_case(login);
        self.state() == "open"
            && !self.draft
            && (self.requested_reviewers.iter().any(me)
                || self.assignees.iter().any(me)
                || (self.requested_reviewers.is_empty() && self.user.as_ref().is_some_and(me)))
    }

    /// Whether it is up to `login` to see to what reviewers said: it was
    /// opened in their name, and isn't a draft.
    pub fn answers(&self, login: &str) -> bool {
        self.state() == "open"
            && !self.draft
            && self
                .user
                .as_ref()
                .is_some_and(|u| u.login.eq_ignore_ascii_case(login))
    }

    /// Task keys in its title and branch, for projects with these keys. Not in
    /// the description, which often mentions other tasks.
    pub fn keys(&self, projects: &[String]) -> Vec<String> {
        let mut out = Vec::new();
        for text in [&self.title, &self.head.name] {
            // "PIVO-79", "pivo-79-github", "feat/PIVO-79_x"
            let words: Vec<&str> = text.split(|c: char| !c.is_ascii_alphanumeric()).collect();
            for w in words.windows(2) {
                let (p, n) = (w[0].to_ascii_uppercase(), w[1]);
                let number = !n.is_empty() && n.len() < 10 && n.bytes().all(|b| b.is_ascii_digit());
                let key = format!("{p}-{n}");
                if number
                    && projects.contains(&p)
                    && text.to_ascii_uppercase().contains(&key)
                    && !out.contains(&key)
                {
                    out.push(key);
                }
            }
        }
        out
    }
}

/// How the checks on a commit stand, together.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Checks {
    None,
    Running,
    Passed,
    Failed,
}

impl Checks {
    pub fn name(self) -> &'static str {
        match self {
            Checks::None => "none",
            Checks::Running => "running",
            Checks::Passed => "passed",
            Checks::Failed => "failed",
        }
    }

    fn of(runs: &[Run]) -> Self {
        let bad = |r: &Run| {
            matches!(
                r.conclusion.as_deref(),
                Some(
                    "failure"
                        | "timed_out"
                        | "cancelled"
                        | "action_required"
                        | "startup_failure"
                        | "stale"
                )
            )
        };
        if runs.is_empty() {
            Checks::None
        } else if runs.iter().any(bad) {
            Checks::Failed
        } else if runs.iter().any(|r| r.status != "completed") {
            Checks::Running
        } else {
            Checks::Passed
        }
    }
}

#[derive(Deserialize)]
struct Run {
    status: String,
    conclusion: Option<String>,
}
#[derive(Deserialize)]
struct Runs {
    total_count: usize,
    check_runs: Vec<Run>,
}

/// Answers to [`guard::THREADS`]: one for each pull request, in order, null
/// where it can't be seen.
#[derive(Deserialize)]
struct Asked {
    data: Option<Nodes<Option<Threads>>>,
}
#[derive(Deserialize)]
struct Nodes<T> {
    nodes: Vec<T>,
}
#[derive(Deserialize)]
struct Threads {
    #[serde(rename = "reviewThreads")]
    threads: Option<Nodes<Thread>>,
}
#[derive(Deserialize)]
struct Thread {
    #[serde(rename = "isResolved")]
    resolved: bool,
    comments: Nodes<Comment>,
}
#[derive(Deserialize)]
struct Comment {
    #[serde(rename = "authorAssociation")]
    association: String,
    /// None once the account is deleted.
    author: Option<Author>,
}
#[derive(Deserialize)]
struct Author {
    #[serde(rename = "__typename")]
    kind: String,
}

/// Someone who belongs to the repository, or a bot. Anyone can comment on a
/// public pull request, and that shouldn't hand its owner work.
fn insider(association: &str, kind: &str) -> bool {
    matches!(association, "OWNER" | "MEMBER" | "COLLABORATOR") || kind == "Bot"
}

impl Threads {
    fn open(&self) -> usize {
        let all = self.threads.iter().flat_map(|t| &t.nodes);
        all.filter(|t| {
            let by = |c: &Comment| {
                insider(
                    &c.association,
                    c.author.as_ref().map_or("", |a| a.kind.as_str()),
                )
            };
            !t.resolved && t.comments.nodes.first().is_some_and(by)
        })
        .count()
    }
}

#[derive(Clone)]
pub struct Client(Arc<dyn Transport>);

/// Reads as the app, where it is installed.
pub struct Reader {
    client: Client,
    token: String,
    /// Of [`PERMISSIONS`], those it wasn't given.
    pub lacks: Vec<&'static str>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

impl Client {
    pub fn new(t: Arc<dyn Transport>) -> Self {
        Self(t)
    }

    async fn call<T: serde::de::DeserializeOwned>(
        &self,
        req: Request,
        bearer: Option<&str>,
    ) -> Result<T> {
        let mut r = self.0.send(&req, bearer).await?;
        // A renamed repository. Once: GitHub leads straight to it.
        if (300..400).contains(&r.status) {
            let to = r.moved.as_deref().and_then(|to| req.moved(to));
            r = self.0.send(&to.ok_or(Error::NotFound)?, bearer).await?;
        }
        match r.status {
            _ if r.limited => Err(Error::Limited),
            200..=299 => serde_json::from_str(&r.body)
                .map_err(|e| Error::Http(format!("unexpected answer from {}: {e}", req.path()))),
            401 => Err(Error::Auth),
            300..=399 | 403 | 404 => Err(Error::NotFound),
            s => Err(Error::Http(format!("HTTP {s} from {}", req.path()))),
        }
    }

    /// Trade the code GitHub sent back for the app and its keys. Works once, within an hour.
    pub async fn register(&self, code: &str) -> Result<Registered> {
        self.call(
            Request::post(format!("/app-manifests/{code}/conversions"))?,
            None,
        )
        .await
    }

    /// Sign in where the app is installed; None if it isn't yet.
    pub async fn sign_in(&self, app: u64, pem: &str) -> Result<Option<Reader>> {
        #[derive(Deserialize)]
        struct Installation {
            id: u64,
            suspended_at: Option<String>,
            #[serde(default)]
            permissions: BTreeMap<String, String>,
        }
        #[derive(Deserialize)]
        struct Token {
            token: String,
        }
        let jwt = signed(app, pem, now())?;
        // The app's own list, not the id in the address GitHub sends people
        // back to: anyone can type that. A private app has one at most.
        let all: Vec<Installation> = self
            .call(Request::read("/app/installations")?, Some(&jwt))
            .await?;
        let Some(at) = all.iter().find(|i| i.suspended_at.is_none()) else {
            return Ok(None);
        };
        let path = format!("/app/installations/{}/access_tokens", at.id);
        let t: Token = self.call(Request::post(path)?, Some(&jwt)).await?;
        Ok(Some(Reader {
            client: self.clone(),
            token: t.token,
            lacks: PERMISSIONS
                .iter()
                .copied()
                .filter(|p| !at.permissions.contains_key(*p))
                .collect(),
        }))
    }
}

impl Reader {
    async fn read<T: serde::de::DeserializeOwned>(&self, req: Request) -> Result<T> {
        self.client.call(req, Some(&self.token)).await
    }

    /// The pull requests of `owner/repo` that changed last.
    pub async fn pulls(&self, repo: &str) -> Result<Vec<Pull>> {
        self.read(
            Request::read(format!("/repos/{repo}/pulls"))?
                .param("state", "all")
                .param("sort", "updated")
                .param("direction", "desc")
                .param("per_page", 50),
        )
        .await
    }

    pub async fn pull(&self, repo: &str, number: u64) -> Result<Pull> {
        self.read(Request::read(format!("/repos/{repo}/pulls/{number}"))?)
            .await
    }

    pub async fn checks(&self, repo: &str, commit: &str) -> Result<Checks> {
        let r: Runs = self
            .read(
                Request::read(format!("/repos/{repo}/commits/{commit}/check-runs"))?
                    .param("per_page", 100),
            )
            .await?;
        let all = Checks::of(&r.check_runs);
        // More than a page: what wasn't read may still be running or have failed.
        Ok(
            if all == Checks::Passed && r.total_count > r.check_runs.len() {
                Checks::Running
            } else {
                all
            },
        )
    }

    /// `checks` for several commits at once, in order; None where it can't be read.
    pub async fn checks_of(&self, commits: &[(String, String)]) -> Vec<Option<Checks>> {
        join_all(
            commits
                .iter()
                .map(async |(repo, sha)| self.checks(repo, sha).await.ok()),
        )
        .await
    }

    /// How many review threads on each pull request are unresolved, in order;
    /// None where that can't be read. Of the first 100 threads.
    pub async fn threads_of(&self, pulls: Vec<String>) -> Vec<Option<usize>> {
        let n = pulls.len();
        if n == 0 {
            return Vec::new();
        }
        let asked: Result<Asked> = self.read(Request::threads(pulls)).await;
        match asked {
            Ok(Asked { data: Some(d) }) if d.nodes.len() == n => d
                .nodes
                .iter()
                .map(|t| t.as_ref().map(Threads::open))
                .collect(),
            _ => vec![None; n],
        }
    }
}

/// `owner/repo` (lower case) and number of a pull request's address.
pub fn parse_url(url: &str) -> Option<(String, u64)> {
    let rest = url
        .strip_prefix("https://github.com/")
        .or_else(|| url.strip_prefix("http://github.com/"))?;
    let mut parts = rest.split(['/', '?', '#']);
    let (owner, repo, kind, n) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    (kind == "pull").then_some(())?;
    Some((
        format!("{owner}/{repo}").to_ascii_lowercase(),
        n.parse().ok()?,
    ))
}

// ---------- Registration, keys, webhooks ----------

/// What the app may read. GitHub has no permission for releases alone:
/// `contents` covers code too, which no listed request asks for.
pub const PERMISSIONS: &[&str] = &[
    "metadata",
    "pull_requests",
    "checks",
    // Workflow runs, their jobs and artifacts.
    "actions",
    // Releases.
    "contents",
    // Alerts: Dependabot, code scanning, secret scanning.
    "vulnerability_alerts",
    "security_events",
    "secret_scanning_alerts",
];

/// What GitHub sends a webhook for. Events that mean nothing here yet are
/// dropped ([`matters`]).
const EVENTS: &[&str] = &[
    "pull_request",
    "pull_request_review",
    "pull_request_review_thread",
    "check_suite",
    "workflow_run",
    "release",
    "dependabot_alert",
    "code_scanning_alert",
    "secret_scanning_alert",
];

/// The form that registers a read-only app. GitHub shows it filled in.
pub fn manifest(home: &str, hook: &str, name: &str) -> Value {
    json!({
        "name": name,
        "url": home,
        "description": "Shows Stephen how your pull requests, builds, releases and alerts stand. It only reads.",
        "public": false,
        "redirect_url": format!("{home}/github/registered"),
        "setup_url": format!("{home}/github/installed"),
        "hook_attributes": { "url": format!("{home}/hooks/github/{hook}"), "active": true },
        "default_permissions": PERMISSIONS.iter().map(|p| (*p, "read")).collect::<BTreeMap<_, _>>(),
        "default_events": EVENTS,
    })
}

/// The key's DER bytes, from the PEM GitHub gives (PKCS#1) or PKCS#8.
fn key(pem: &str) -> Result<RsaKeyPair> {
    let body: String = pem
        .lines()
        .filter(|l| !l.starts_with("-----"))
        .map(str::trim)
        .collect();
    let der = STANDARD
        .decode(body)
        .map_err(|_| Error::Invalid("the app's private key can't be read"))?;
    RsaKeyPair::from_der(&der)
        .or_else(|_| RsaKeyPair::from_pkcs8(&der))
        .map_err(|_| Error::Invalid("the app's private key can't be read"))
}

/// A token that says "I am this app", good for nine minutes.
fn signed(app: u64, pem: &str, now: u64) -> Result<String> {
    let part = |v: Value| B64.encode(v.to_string());
    let text = format!(
        "{}.{}",
        part(json!({ "alg": "RS256", "typ": "JWT" })),
        // A minute back, for clocks that differ.
        part(json!({ "iat": now - 60, "exp": now + 540, "iss": app.to_string() }))
    );
    let key = key(pem)?;
    let mut sig = vec![0; key.public_modulus_len()];
    key.sign(
        &RSA_PKCS1_SHA256,
        &SystemRandom::new(),
        text.as_bytes(),
        &mut sig,
    )
    .map_err(|_| Error::Invalid("signing failed"))?;
    Ok(format!("{text}.{}", B64.encode(sig)))
}

/// Whether GitHub sent `body`: `X-Hub-Signature-256` is made with the webhook secret.
pub fn genuine(secret: &str, signature: &str, body: &[u8]) -> bool {
    let Some(tag) = signature.strip_prefix("sha256=").and_then(unhex) else {
        return false;
    };
    // An empty secret would let anyone sign.
    !secret.is_empty()
        && hmac::verify(
            &hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()),
            body,
            &tag,
        )
        .is_ok()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) || !s.is_ascii() {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}

/// Whether an event can change what Stephen shows. Strangers' pull requests
/// (from forks) can't, so they make nobody's Stephen do any work.
pub fn matters(event: &str, body: &Value) -> bool {
    let inside = || {
        let repo = |side: &str| body["pull_request"][side]["repo"]["id"].as_u64();
        repo("head").is_some() && repo("head") == repo("base")
    };
    match event {
        // Threads are resolved by who may write there or opened it.
        "pull_request" | "pull_request_review_thread" => inside(),
        // Anyone can review a public one.
        "pull_request_review" => {
            let text = |v: &Value| v.as_str().unwrap_or("").to_owned();
            let review = &body["review"];
            inside()
                && insider(
                    &text(&review["author_association"]),
                    &text(&review["user"]["type"]),
                )
        }
        "check_suite" => {
            body["action"] == "completed"
                && body["check_suite"]["pull_requests"]
                    .as_array()
                    .is_some_and(|p| !p.is_empty())
        }
        "release" => releases::came_out(body),
        "installation" | "installation_repositories" => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_lc_rs::{
        encoding::AsDer,
        rsa::KeySize,
        signature::{KeyPair, RSA_PKCS1_2048_8192_SHA256, UnparsedPublicKey},
    };

    fn pull(title: &str, branch: &str) -> Pull {
        serde_json::from_value(fixtures::pull(1, title, branch)).unwrap()
    }

    #[test]
    fn signs_in_with_githubs_key_format() {
        // Made here, so that no key sits in the source.
        let pair = RsaKeyPair::generate(KeySize::Rsa2048).unwrap();
        let der: aws_lc_rs::encoding::Pkcs8V1Der = pair.as_der().unwrap();
        // PKCS#8 is a 26-byte header around the PKCS#1 that GitHub gives.
        for bytes in [&der.as_ref()[26..], der.as_ref()] {
            let pem = format!(
                "-----BEGIN X-----\n{}\n-----END X-----\n",
                STANDARD.encode(bytes)
            );
            let jwt = signed(7, &pem, 1_000).unwrap();
            let (text, sig) = jwt.rsplit_once('.').unwrap();
            UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA256, pair.public_key())
                .verify(text.as_bytes(), &B64.decode(sig).unwrap())
                .unwrap();
            let claims: Value =
                serde_json::from_slice(&B64.decode(text.split_once('.').unwrap().1).unwrap())
                    .unwrap();
            assert_eq!(claims, json!({ "iat": 940, "exp": 1540, "iss": "7" }));
        }
        assert!(signed(7, "nonsense", 1_000).is_err());
    }

    #[test]
    fn webhooks_need_the_secret() {
        let sign = |k: &str| fixtures::sign(k, b"{}");
        assert!(genuine("s3cret", &sign("s3cret"), b"{}"));
        assert!(!genuine("s3cret", &sign("s3cret"), b"{ }"));
        assert!(!genuine("s3cret", &sign("other"), b"{}"));
        assert!(!genuine("", &sign(""), b"{}"));
        for junk in ["", "sha256=", "sha256=zz", "sha256=é", "sha1=00"] {
            assert!(!genuine("s3cret", junk, b"{}"), "{junk}");
        }
    }

    #[test]
    fn keys_come_from_the_title_and_the_branch() {
        let ours = ["PIVO".to_owned(), "LA".to_owned()];
        for (title, branch, want) in [
            ("Fix it (PIVO-79)", "feat/x", vec!["PIVO-79"]),
            ("Fix it", "feat/pivo-79-github", vec!["PIVO-79"]),
            ("PIVO-1, PIVO-2", "la-3", vec!["PIVO-1", "PIVO-2", "LA-3"]),
            ("PIVO-1 again", "PIVO-1", vec!["PIVO-1"]),
            // Another project's key, a longer word, no number, not joined by a dash.
            ("UTF-8 and XPIVO-7", "PIVO-x", vec![]),
            ("PIVO 79", "pivo/79", vec![]),
        ] {
            assert_eq!(pull(title, branch).keys(&ours), want, "{title} {branch}");
        }
    }

    #[test]
    fn whose_turn_it_is() {
        let with = |k: &str, v: Value| {
            let mut p = fixtures::pull(1, "t", "b");
            p["user"] = json!({ "login": "agent" });
            p[k] = v;
            serde_json::from_value::<Pull>(p).unwrap()
        };
        let me = json!([{ "login": "Me" }]);
        assert!(with("requested_reviewers", me.clone()).waits_for("me"));
        assert!(with("assignees", me).waits_for("me"));
        assert!(with("user", json!({ "login": "me" })).waits_for("me"));
        assert!(!with("title", json!("x")).waits_for("me"));
        // Mine, but someone else was asked, or it isn't ready.
        for (k, v) in [
            ("requested_reviewers", json!([{ "login": "you" }])),
            ("draft", json!(true)),
            ("state", json!("closed")),
        ] {
            let mut p = fixtures::pull(1, "t", "b");
            p["user"] = json!({ "login": "me" });
            p[k] = v;
            let p: Pull = serde_json::from_value(p).unwrap();
            assert!(!p.waits_for("me"), "{k}");
        }
    }

    #[test]
    fn threads_that_count() {
        let thread = |resolved: bool, who: &str, author: Value| {
            json!({ "isResolved": resolved, "comments": { "nodes": [
                { "authorAssociation": who, "author": author }] } })
        };
        let user = json!({ "__typename": "User" });
        let t: Threads = serde_json::from_value(json!({ "reviewThreads": { "nodes": [
            thread(false, "OWNER", user.clone()),
            thread(false, "NONE", json!({ "__typename": "Bot" })),
            thread(false, "MEMBER", Value::Null),
            // Resolved, a stranger's, and one whose comments are gone.
            thread(true, "OWNER", user.clone()),
            thread(false, "CONTRIBUTOR", user),
            { "isResolved": false, "comments": { "nodes": [] } },
        ] } }))
        .unwrap();
        assert_eq!(t.open(), 3);
        // Not a pull request, or not one it may see.
        let a: Asked =
            serde_json::from_value(json!({ "data": { "nodes": [null, {}] }, "errors": [{}] }))
                .unwrap();
        let open: Vec<_> = a
            .data
            .unwrap()
            .nodes
            .iter()
            .map(|t| t.as_ref().map(Threads::open))
            .collect();
        assert_eq!(open, [None, Some(0)]);
    }

    #[test]
    fn checks_together() {
        let runs = |list: &[(&str, Option<&str>)]| {
            let r: Vec<Run> = list
                .iter()
                .map(|(s, c)| Run {
                    status: s.to_string(),
                    conclusion: c.map(str::to_owned),
                })
                .collect();
            Checks::of(&r)
        };
        let ok = ("completed", Some("success"));
        assert_eq!(runs(&[]), Checks::None);
        assert_eq!(runs(&[ok, ("completed", Some("skipped"))]), Checks::Passed);
        assert_eq!(runs(&[ok, ("in_progress", None)]), Checks::Running);
        assert_eq!(
            runs(&[("queued", None), ("completed", Some("failure"))]),
            Checks::Failed
        );
    }

    #[test]
    fn addresses() {
        assert_eq!(
            parse_url("https://github.com/Me/App/pull/12/files#x"),
            Some(("me/app".into(), 12))
        );
        for no in [
            "https://github.com/me/app/issues/12",
            "https://gitlab.com/me/app/pull/12",
            "https://github.com/me/app/pull/new",
            "https://github.com.evil.example/me/app/pull/1",
        ] {
            assert_eq!(parse_url(no), None, "{no}");
        }
    }

    #[test]
    fn the_app_asks_only_to_read() {
        let m = manifest("https://pivot.example.com", "h", "Stephen");
        assert_eq!(m["public"], false);
        let asked = m["default_permissions"].as_object().unwrap();
        assert_eq!(asked.len(), PERMISSIONS.len());
        for (k, v) in asked {
            assert_eq!(v, "read", "{k}");
        }
        // It could read code. Nothing can ask for it (guard.rs).
        for code in [
            "contents/a.rs",
            "git/blobs/abc",
            "git/trees/main",
            "zipball/main",
            "tarball/main",
            "commits/abc",
        ] {
            let path = format!("/repos/o/r/{code}");
            assert!(Request::read(path.as_str()).is_err(), "{code}");
        }
    }

    #[test]
    fn strangers_make_no_work() {
        let pr = |head: u64| json!({ "pull_request": { "head": { "repo": { "id": head } }, "base": { "repo": { "id": 1 } } } });
        assert!(matters("pull_request", &pr(1)));
        assert!(!matters("pull_request", &pr(2)));
        assert!(!matters("pull_request", &json!({})));
        assert!(matters("pull_request_review_thread", &pr(1)));
        assert!(!matters("pull_request_review_thread", &pr(2)));
        let review = |head: u64, who: &str, kind: &str| {
            let mut b = pr(head);
            b["review"] = json!({ "author_association": who, "user": { "type": kind } });
            matters("pull_request_review", &b)
        };
        assert!(review(1, "COLLABORATOR", "User") && review(1, "NONE", "Bot"));
        assert!(!review(1, "NONE", "User") && !review(2, "OWNER", "User"));
        let suite = |action: &str, prs: Value| json!({ "action": action, "check_suite": { "pull_requests": prs } });
        assert!(matters("check_suite", &suite("completed", json!([{}]))));
        assert!(!matters("check_suite", &suite("completed", json!([]))));
        assert!(!matters("check_suite", &suite("requested", json!([{}]))));
        assert!(!matters("ping", &json!({})));
    }
}
