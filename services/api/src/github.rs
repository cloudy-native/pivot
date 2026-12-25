//! Pull request status from GitHub (the `github` crate reads, db/src/github.rs
//! decides what it means).
//!
//! Nothing runs on a timer. GitHub is read when the app opens, when an agent
//! checks in or runs the standup, and when a webhook says there is news and
//! someone has Stephen open; at most once a minute otherwise. A webhook never
//! touches Aurora: it leaves a mark in the live-updates table and tells open
//! tabs, and one of them asks for the read. With none open, whoever comes next
//! finds the mark.
//!
//! | pk | sk | holds |
//! | --- | --- | --- |
//! | `w#<workspace>` | `g#news` | GitHub said something since the last read |
//! | `w#<workspace>` | `g#alerts` | some of it was about security alerts |
//! | `w#<workspace>` | `g#read` | it was read within the minute |
//! | `w#<workspace>` | `g#builds` | the repositories with builds that tasks wait for |
//! | `g#<state>` | `s` | who is registering an app; one use, an hour |
//! | `g#<hook>` | `h` | a webhook's workspace and secret, sealed |
use super::*;
use ::github::{
    Client, Error as Refused, Pull, Reader,
    alerts::told,
    builds::{On, Outcome, ran},
    genuine, manifest, matters, parse_url,
};
use ::live::Live;
use axum::{body::Bytes, http::HeaderMap, routing::post};
use db::github as store;
use futures_util::future::join_all;
use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Clone)]
pub struct GitHub {
    pub client: Client,
    pub keys: Arc<dyn importer::Keys>,
    pub live: Live,
}

const MINUTE: u64 = 60;
const HOUR: u64 = 60 * MINUTE;
const DAY: u64 = 24 * HOUR;
/// An agent's check-in waits this long for GitHub, and then goes on without.
const PATIENCE: Duration = Duration::from_secs(3);
/// The app waits in the background.
const APP_PATIENCE: Duration = Duration::from_secs(15);
const MAX_REPOS: usize = 20;
/// Pull requests asked for one by one, and commits whose checks are read.
const MAX_SINGLE: usize = 30;
/// Builds asked about in one read, the longest waiting first.
const MAX_BUILDS: usize = 30;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/github", get(status).delete(disconnect))
        .route("/api/github/connect", post(connect))
        .route("/api/github/registered", post(registered))
        .route("/api/github/refresh", post(refresh))
        .route("/hooks/github/{hook}", post(webhook))
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn other(e: impl std::fmt::Display) -> Error {
    Error::Other(format!("github: {e}"))
}

fn service(app: &App) -> Result<&GitHub, Error> {
    app.github
        .as_ref()
        .ok_or_else(|| Error::BadRequest("GitHub isn't set up on this server".into()))
}

/// The app's private key and webhook secret, as they are sealed.
#[derive(serde::Serialize, Deserialize)]
struct Keys {
    pem: String,
    hook: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum When {
    /// Not in the last minute: the app opened, or an agent asks.
    #[default]
    Stale,
    /// Only if a webhook said so: this mustn't wake the database for nothing.
    News,
    /// Someone pressed a button, or just installed the app.
    Now,
}

impl GitHub {
    async fn seal(&self, plain: &str, aad: &str) -> Result<String, Error> {
        let sealer = self.keys.sealer().await.map_err(other)?;
        sealer.seal(plain, aad).map_err(other)
    }

    async fn open(&self, sealed: &str, aad: &str) -> Result<String, Error> {
        let sealer = self.keys.sealer().await.map_err(other)?;
        sealer.open(sealed, aad).map_err(other)
    }

    /// Let the webhook in. The table can be lost, so each read writes it again.
    async fn expect(&self, ws: Uuid, hook: &str, secret: &str) -> Result<(), Error> {
        let plain = json!({ "ws": ws, "secret": secret }).to_string();
        let sealed = self.seal(&plain, &format!("webhook {hook}")).await?;
        self.live
            .store
            .put(&format!("g#{hook}"), "h", &sealed, now() + 90 * DAY)
            .await
            .map_err(other)
    }

    async fn mark(&self, ws: Uuid, what: &str, seconds: u64) -> Result<(), Error> {
        self.live
            .store
            .put(&format!("w#{ws}"), what, "", now() + seconds)
            .await
            .map_err(other)
    }

    /// Note which repositories have builds that tasks wait for. Runs in any
    /// other mean nothing here, and most repositories have many.
    async fn await_builds(&self, ws: Uuid, repos: &BTreeSet<String>) -> Result<(), Error> {
        let list = json!(repos).to_string();
        self.live
            .store
            .put(&format!("w#{ws}"), "g#builds", &list, now() + 90 * DAY)
            .await
            .map_err(other)
    }

    async fn awaits(&self, ws: Uuid, repo: &str) -> Result<bool, Error> {
        let row = self
            .live
            .store
            .get(&format!("w#{ws}"), "g#builds")
            .await
            .map_err(other)?;
        let list: Vec<String> = row
            .and_then(|r| serde_json::from_str(&r.value).ok())
            .unwrap_or_default();
        Ok(list.iter().any(|r| r == repo))
    }

    /// Whether to read. Of several tabs that heard the same news, one is told yes.
    async fn due(&self, ws: Uuid, when: When) -> Result<bool, Error> {
        let pk = format!("w#{ws}");
        let news = self.live.store.take(&pk, "g#news").await.map_err(other)?;
        let read = self.live.store.get(&pk, "g#read").await.map_err(other)?;
        let fresh = |r: Option<::live::Row>| r.is_some_and(|r| r.expires > now());
        Ok(match when {
            _ if fresh(news) => true,
            When::Now => true,
            When::News => false,
            When::Stale => !fresh(read),
        })
    }

    /// Read GitHub if it is time to. True if anything changed.
    async fn read(&self, db: &Db, ws: Uuid, limit: Duration, when: When) -> Result<bool, Error> {
        if !self.due(ws, when).await? {
            return Ok(false);
        }
        // First, so that two at once don't both read.
        self.mark(ws, "g#read", MINUTE).await?;
        let alerts = self
            .live
            .store
            .take(&format!("w#{ws}"), "g#alerts")
            .await
            .map_err(other)?
            .is_some_and(|r| r.expires > now());
        let r = self.read_now(db, ws, limit, alerts).await;
        if r.is_err() {
            self.mark(ws, "g#news", 7 * DAY).await?;
            if alerts {
                self.mark(ws, "g#alerts", 7 * DAY).await?;
            }
        }
        r
    }

    /// `alerts`: GitHub said something about those. Otherwise they are read once a day.
    async fn read_now(
        &self,
        db: &Db,
        ws: Uuid,
        limit: Duration,
        alerts: bool,
    ) -> Result<bool, Error> {
        let mut plan: Value = store::plan(db, ws).await?;
        if alerts {
            plan["alerts"]["due"] = json!(true);
        }
        let Some(sealed) = plan["secret"].as_str() else {
            return Ok(false);
        };
        let keys: Keys =
            serde_json::from_str(&self.open(sealed, &ws.to_string()).await?).map_err(other)?;
        if let Some(hook) = plan["hook"].as_str() {
            self.expect(ws, hook, &keys.hook).await?;
        }
        // First, or a run that ends during the read would go unheard.
        let mut awaited: BTreeSet<String> = plan["builds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|b| b["repo"].as_str().map(str::to_owned))
            .collect();
        self.await_builds(ws, &awaited).await?;
        // The limit is on GitHub alone: cutting off a save would leave the database to clean up.
        let found = tokio::time::timeout(limit, look(&self.client, &plan, &keys.pem))
            .await
            .map_err(|_| other("GitHub took too long"))?;
        let found = match found {
            Ok(f) => f,
            Err(Refused::Auth) => store::Found {
                error: Some(
                    "GitHub no longer accepts this app. Disconnect and connect again.".into(),
                ),
                ..Default::default()
            },
            Err(e) => return Err(other(e)),
        };
        let before = awaited.len();
        for (old, new) in &found.moved {
            if awaited.contains(old) {
                awaited.insert(new.to_ascii_lowercase());
            }
        }
        if awaited.len() > before {
            self.await_builds(ws, &awaited).await?;
        }
        if alerts && found.installed && found.alerts.is_none() {
            self.mark(ws, "g#alerts", 7 * DAY).await?;
        }
        store::save(db, ws, &found).await
    }
}

/// The first release of each milestone that was heading for one, as
/// `db::pivot::released` takes them. A release that fits several is nobody's.
async fn releases(reader: &Reader, plan: &Value) -> ::github::Result<Vec<Value>> {
    // Repository -> the milestones it could release.
    let mut repos: BTreeMap<String, Vec<&Value>> = BTreeMap::new();
    for m in plan["milestones"].as_array().into_iter().flatten() {
        let places = m["places"].as_array().into_iter().flatten();
        let names: BTreeSet<String> = places
            .map(|l| db::pivot::normalize_remote(l.as_str().unwrap_or("")))
            .filter_map(|at| at.strip_prefix("github.com/").map(str::to_owned))
            .filter(|n| n.split('/').count() == 2)
            .collect();
        for name in names {
            if repos.contains_key(&name) || repos.len() < MAX_REPOS {
                repos.entry(name).or_default().push(m);
            }
        }
    }
    let read = join_all(repos.keys().map(|r| reader.releases(r))).await;
    let mut out: BTreeMap<&str, Value> = BTreeMap::new();
    for (ours, list) in repos.values().zip(read) {
        let list = match list {
            Ok(l) => l,
            Err(Refused::NotFound | Refused::NotAllowed(_)) => continue,
            Err(e) => return Err(e),
        };
        // Oldest first.
        for r in list.iter().rev() {
            let at = r.published_at.as_deref().unwrap_or("");
            let fits: Vec<&str> = ours
                .iter()
                .filter(|m| m["since"].as_str().and_then(|s| s.get(..19)) <= at.get(..19))
                .filter(|m| r.reaches(m["name"].as_str().unwrap_or("")))
                .filter_map(|m| m["id"].as_str())
                .collect();
            if let [one] = fits.as_slice() {
                out.entry(one)
                    .or_insert_with(|| json!({ "id": one, "tag": r.tag_name, "url": r.html_url }));
            }
        }
    }
    Ok(out.into_values().collect())
}

/// How the builds that tasks wait for stand, as `db::pivot::settle` takes them.
async fn builds(
    reader: &Reader,
    plan: &Value,
    moved: &mut BTreeMap<String, String>,
) -> ::github::Result<Vec<Value>> {
    let asked: Vec<&Value> = plan["builds"]
        .as_array()
        .into_iter()
        .flatten()
        .take(MAX_BUILDS)
        .collect();
    let said = join_all(asked.iter().map(|b| one_build(reader, b))).await;
    let mut out = Vec::new();
    for (b, r) in asked.into_iter().zip(said) {
        match r {
            Ok((name, found)) => {
                let repo = b["repo"].as_str().unwrap_or("");
                if let Some(now) = name.filter(|n| !n.eq_ignore_ascii_case(repo)) {
                    moved.insert(repo.to_owned(), now);
                }
                out.push(found);
            }
            Err(Refused::NotFound | Refused::NotAllowed(_)) => {
                out.push(json!({ "id": b["id"], "state": "unseen" }));
            }
            Err(e) => return Err(e),
        }
    }
    Ok(out)
}

/// One of them, and what its repository is called now, if a run says so.
async fn one_build(reader: &Reader, b: &Value) -> ::github::Result<(Option<String>, Value)> {
    let text = |k: &str| b[k].as_str().unwrap_or("");
    let repo = text("repo");
    let workflow = text("workflow").to_owned();
    let on = match text("kind") {
        "commit" => On::Commit {
            workflow,
            sha: text("target").to_owned(),
        },
        "ref" => On::Ref {
            workflow,
            name: text("target").to_owned(),
        },
        _ => On::Run(text("target").parse().map_err(|_| Refused::NotFound)?),
    };
    let Some(run) = reader.run_of(repo, &on, text("since")).await? else {
        return Ok((None, json!({ "id": b["id"], "state": "waiting" })));
    };
    let mut found = json!({ "id": b["id"], "run": run.id, "attempt": run.run_attempt });
    match run.outcome() {
        Outcome::Running => found["state"] = json!("running"),
        Outcome::Passed => {
            found["state"] = json!("passed");
            let made = reader.artifacts(repo, &run).await?;
            found["artifacts"] = made
                .iter()
                .map(|a| json!({ "id": a.id, "name": a.name, "expiresAt": a.expires_at }))
                .collect();
        }
        Outcome::Failed(how) => {
            let known = b["state"] == "failed"
                && b["run"] == json!(run.id)
                && b["attempt"] == json!(run.run_attempt);
            let job = match known {
                true => text("job").to_owned(),
                false => reader.failed_job(repo, &run).await?.unwrap_or_default(),
            };
            let at = match job.as_str() {
                "" => String::new(),
                j => format!(" at {j}"),
            };
            found["state"] = json!("failed");
            found["step"] = json!(format!(
                "{} {how}{at}. Fix it or run it again, and this task goes back by itself: https://github.com/{}/actions/runs/{}",
                text("name"),
                run.repo(),
                run.id,
            ));
            found["job"] = json!(job);
        }
    }
    Ok((Some(run.repo().to_owned()), found))
}

/// Everything there is to know: each repository's latest pull requests, those
/// to follow besides, and the checks and review threads of the open ones that matter here.
async fn look(client: &Client, plan: &Value, pem: &str) -> ::github::Result<store::Found> {
    let app = plan["app"].as_u64().unwrap_or(0);
    let Some(reader) = client.sign_in(app, pem).await? else {
        return Ok(store::Found::default());
    };
    let login = plan["login"].as_str().unwrap_or("");
    // Repository -> the keys of the projects that have it.
    let mut repos: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for r in plan["repos"].as_array().into_iter().flatten() {
        let at = db::pivot::normalize_remote(r["location"].as_str().unwrap_or(""));
        if let Some(name) = at.strip_prefix("github.com/")
            && name.split('/').count() == 2
            && (repos.contains_key(name) || repos.len() < MAX_REPOS)
        {
            repos
                .entry(name.to_owned())
                .or_default()
                .extend(r["key"].as_str().map(str::to_owned));
        }
    }
    let listed = join_all(repos.keys().map(async |r| (r, reader.pulls(r).await))).await;
    let mut pulls: BTreeMap<String, (String, Pull)> = BTreeMap::new();
    let mut read = Vec::new();
    // Repositories that have a new name: the old one -> the new one.
    let mut moved: BTreeMap<String, String> = BTreeMap::new();
    for (repo, list) in listed {
        match list {
            Ok(list) => {
                read.push(repo.clone());
                for p in list {
                    let now = named(repo, &p, &mut moved);
                    pulls.insert(format!("{now}/pull/{}", p.number), (now, p));
                }
            }
            // Not one the app was given: its pull requests just stay unknown.
            Err(Refused::NotFound | Refused::NotAllowed(_)) => {}
            Err(e) => return Err(e),
        }
    }
    // A place may still have the old name, or both may have one.
    for (old, new) in &moved {
        let new = new.to_ascii_lowercase();
        let keys = repos.get(old).cloned().unwrap_or_default();
        repos.entry(new.clone()).or_default().extend(keys);
        read.push(new);
    }
    // The pull requests to follow, by the names their repositories have now.
    let follow: BTreeSet<String> = plan["follow"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|at| match at.split_once("/pull/") {
            Some((repo, n)) if moved.contains_key(repo) => {
                format!("{}/pull/{n}", moved[repo].to_ascii_lowercase())
            }
            _ => at.to_owned(),
        })
        .collect();
    pulls.retain(|at, (repo, p)| {
        follow.contains(at)
            || p.waits_for(login)
            || p.answers(login)
            || (p.from_inside() && !p.keys(&repos[repo]).is_empty())
    });
    let (mut prs, more) = single(&reader, &follow, &pulls, &mut moved).await?;
    pulls.extend(more);

    let open: Vec<(&String, (String, String))> = pulls
        .iter()
        .filter(|(_, (_, p))| p.state() == "open")
        .take(MAX_SINGLE)
        .map(|(at, (repo, p))| (at, (repo.clone(), p.commit().to_owned())))
        .collect();
    let builds = builds(&reader, plan, &mut moved).await?;
    let releases = releases(&reader, plan).await?;
    let commits: Vec<_> = open.iter().map(|(_, c)| c.clone()).collect();
    let ids = open.iter().map(|(at, _)| pulls[*at].1.node_id.clone());
    let (checks, threads, alerts) = tokio::join!(
        reader.checks_of(&commits),
        reader.threads_of(ids.collect()),
        async {
            match plan["alerts"]["due"] == true {
                true => crate::alerts::alerts(&reader, plan, &repos, &moved).await,
                false => None,
            }
        }
    );
    let which = || open.iter().map(|(at, _)| *at);
    let checks: BTreeMap<&String, Option<::github::Checks>> = which().zip(checks).collect();
    let threads: BTreeMap<&String, Option<usize>> = which().zip(threads).collect();
    prs.extend(pulls.iter().filter_map(|(at, (repo, p))| {
        let keys = match repos.get(repo) {
            // Anyone can open one from a fork and name a task in it.
            Some(ours) if p.from_inside() => p.keys(ours),
            _ => Vec::new(),
        };
        let checks = match checks.get(at) {
            Some(c) => c.map(|c| c.name()),
            None if p.state() == "open" => None,
            None => Some("none"),
        };
        // Null where they weren't read: what was known stays.
        let threads = match threads.get(at) {
            Some(t) => *t,
            None if p.state() == "open" => None,
            None => Some(0),
        };
        let waits = p.waits_for(login) || (p.answers(login) && threads.is_some_and(|n| n > 0));
        // Kept only to see whether it has threads, and it has none.
        if !waits && keys.is_empty() && !follow.contains(at) {
            return None;
        }
        Some(json!({
            "ref": at, "url": p.html_url, "title": p.title, "checks": checks, "keys": keys,
            "state": if p.state() == "open" && p.draft { "draft" } else { p.state() },
            "waits": waits, "threads": threads, "mergedAt": p.merged_at,
        }))
    }));
    Ok(store::Found {
        installed: true,
        lacks: reader.lacks.clone(),
        error: None,
        prs,
        builds,
        releases,
        alerts,
        repos: read,
        moved: moved.into_iter().collect(),
    })
}

/// The repository of a pull request that was asked for in `repo`, in lower
/// case. Notes it in `moved` if GitHub answered from a new name.
fn named(repo: &str, p: &Pull, moved: &mut BTreeMap<String, String>) -> String {
    match p.repo() {
        Some(now) if !now.eq_ignore_ascii_case(repo) => {
            moved.insert(repo.to_owned(), now.to_owned());
            now.to_ascii_lowercase()
        }
        _ => repo.to_owned(),
    }
}

/// Those to follow that no list had: the ones the app can't see, and the rest.
async fn single(
    reader: &Reader,
    follow: &BTreeSet<String>,
    have: &BTreeMap<String, (String, Pull)>,
    moved: &mut BTreeMap<String, String>,
) -> ::github::Result<(Vec<Value>, Vec<(String, (String, Pull))>)> {
    let missing: Vec<(&str, String, u64)> = follow
        .iter()
        .filter(|at| !have.contains_key(*at))
        .filter_map(|at| {
            let (repo, n) = parse_url(&format!("https://github.com/{at}"))?;
            Some((at.as_str(), repo, n))
        })
        .take(MAX_SINGLE)
        .collect();
    let got = join_all(missing.iter().map(|(_, repo, n)| reader.pull(repo, *n))).await;
    let (mut unseen, mut seen) = (Vec::new(), Vec::new());
    for ((at, repo, _), r) in missing.into_iter().zip(got) {
        match r {
            Ok(p) => {
                let now = named(&repo, &p, moved);
                seen.push((format!("{now}/pull/{}", p.number), (now, p)));
            }
            Err(Refused::NotFound | Refused::NotAllowed(_)) => unseen.push(json!({
                "ref": at, "url": format!("https://github.com/{at}"), "title": "", "state": "unseen",
                "checks": "none", "threads": 0, "waits": false, "mergedAt": null, "keys": [],
            })),
            Err(e) => return Err(e),
        }
    }
    Ok((unseen, seen))
}

/// Bring pull requests up to date before an agent reads about them. Never
/// fails: without GitHub, it gets what was known.
pub async fn catch_up(app: &App, ws: Uuid) {
    let Some(gh) = &app.github else { return };
    match gh.read(&app.db, ws, PATIENCE, When::Stale).await {
        Ok(true) => gh.live.changed(ws, None).await,
        Ok(false) => {}
        Err(e) => tracing::warn!(error = %e, "GitHub not read"),
    }
}

/// Ask GitHub now, because a build was just added. Never fails, and doesn't
/// wait long: what isn't known yet comes with the next read.
pub async fn look_now(app: &App, ws: Uuid) {
    let Some(gh) = &app.github else { return };
    if let Err(e) = gh.read(&app.db, ws, PATIENCE, When::Now).await {
        tracing::warn!(error = %e, "GitHub not read");
    }
}

// ---------- Routes ----------

/// `{available, connection}`: see `store::connection`.
async fn status(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<Json<Value>> {
    if app.github.is_none() {
        return Ok(Json(json!({ "available": false, "connection": null })));
    }
    let mut c = store::connection(&app.db, ctx).await?;
    if let Some(c) = c.as_object_mut() {
        c.remove("hook");
    }
    Ok(Json(json!({ "available": true, "connection": c })))
}

#[derive(Deserialize, Default)]
struct Connect {
    /// An organization to register the app in, instead of the person's own account.
    #[serde(default)]
    org: String,
    /// The person's own GitHub name, needed with `org`.
    #[serde(default)]
    login: String,
}

/// A GitHub account name: letters, digits and single dashes.
fn account(s: &str) -> bool {
    (1..=39).contains(&s.len())
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && !s.starts_with('-')
}

/// The form that registers a read-only app, for the browser to post to GitHub.
async fn connect(
    State(app): State<App>,
    Caller(ctx): Caller,
    Json(c): Json<Connect>,
) -> ApiResult<Json<Value>> {
    if app.free {
        return Err(Error::Forbidden("GitHub needs your own Stephen stack".into()).into());
    }
    let gh = service(&app)?;
    let (org, login) = (c.org.trim(), c.login.trim());
    let url = if org.is_empty() {
        "https://github.com/settings/apps/new".to_owned()
    } else if account(org) && account(login) {
        format!("https://github.com/organizations/{org}/settings/apps/new")
    } else {
        return Err(ApiError(Error::BadRequest(
            "Enter the organization's GitHub name and your own".into(),
        )));
    };
    let state = Uuid::new_v4();
    let hook = Uuid::new_v4();
    let asked = json!({ "ws": ctx.ws, "login": login, "hook": hook }).to_string();
    gh.live
        .store
        .put(&format!("g#{state}"), "s", &asked, now() + HOUR)
        .await
        .map_err(other)?;
    // App names are unique across GitHub. The person can change it on the form.
    let name = format!("Stephen {}", &state.simple().to_string()[..8]);
    Ok(Json(json!({
        "url": format!("{url}?state={state}"),
        "manifest": manifest(&app.url, &hook.to_string(), &name),
    })))
}

#[derive(Deserialize)]
struct Registered {
    code: String,
    state: String,
}

/// GitHub made the app: fetch its keys, keep them sealed, and say where to install it.
async fn registered(
    State(app): State<App>,
    Caller(ctx): Caller,
    Json(r): Json<Registered>,
) -> ApiResult<Json<Value>> {
    let gh = service(&app)?;
    let expired = || Error::BadRequest("That took too long. Connect GitHub again.".into());
    let state: Uuid = r.state.parse().map_err(|_| expired())?;
    let asked = gh
        .live
        .store
        .take(&format!("g#{state}"), "s")
        .await
        .map_err(other)?
        .filter(|a| a.expires > now())
        .and_then(|a| serde_json::from_str::<Value>(&a.value).ok())
        // Someone else's link would put their app on this workspace.
        .filter(|a| a["ws"] == json!(ctx.ws))
        .ok_or_else(expired)?;
    let made = gh.client.register(&r.code).await.map_err(|e| match e {
        Refused::NotFound | Refused::NotAllowed(_) => expired(),
        e => other(e),
    })?;
    let keys = Keys {
        pem: made.pem,
        hook: made
            .webhook_secret
            .filter(|s| !s.is_empty())
            .ok_or_else(|| other("no webhook secret"))?,
    };
    let sealed = gh
        .seal(
            &serde_json::to_string(&keys).map_err(other)?,
            &ctx.ws.to_string(),
        )
        .await?;
    let hook: Uuid = serde_json::from_value(asked["hook"].clone()).map_err(other)?;
    forget(&app, gh, ctx).await?;
    let login = asked["login"].as_str().filter(|l| !l.is_empty());
    store::connect(
        &app.db,
        ctx,
        &store::Connection {
            app: made.id,
            slug: &made.slug,
            owner: &made.owner.login,
            login: login.unwrap_or(&made.owner.login),
            secret: &sealed,
            hook,
        },
    )
    .await?;
    gh.expect(ctx.ws, &hook.to_string(), &keys.hook).await?;
    Ok(Json(json!({
        "install": format!("https://github.com/apps/{}/installations/new", made.slug),
    })))
}

/// Stop answering the connection's webhook.
async fn forget(app: &App, gh: &GitHub, ctx: repo::Ctx) -> Result<(), Error> {
    if let Some(hook) = store::connection(&app.db, ctx).await?["hook"].as_str() {
        gh.live
            .store
            .take(&format!("g#{hook}"), "h")
            .await
            .map_err(other)?;
    }
    Ok(())
}

/// Forget the keys and what GitHub said. The app stays on GitHub until its owner deletes it there.
async fn disconnect(State(app): State<App>, Caller(ctx): Caller) -> ApiResult<StatusCode> {
    forget(&app, service(&app)?, ctx).await?;
    store::disconnect(&app.db, ctx).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Refresh {
    #[serde(default)]
    when: When,
}

/// `{changed}`. A tab calls this when it opens, and when GitHub may have news.
async fn refresh(
    State(app): State<App>,
    ws: live::Workspace,
    Json(r): Json<Refresh>,
) -> ApiResult<Json<Value>> {
    let Some(gh) = &app.github else {
        return Ok(Json(json!({ "changed": false })));
    };
    let changed = match gh.read(&app.db, ws.0, APP_PATIENCE, r.when).await {
        Ok(c) => c,
        Err(Error::Resuming) => return Err(ApiError(Error::Resuming)),
        // GitHub's trouble isn't Stephen's: say it only to someone who asked.
        Err(e) => {
            tracing::warn!(error = %e, "GitHub not read");
            if r.when == When::Now {
                return Err(ApiError(Error::Conflict(
                    "GitHub didn't answer. Try again in a minute.".into(),
                )));
            }
            false
        }
    };
    if changed {
        gh.live.changed(ws.0, None).await;
    }
    Ok(Json(json!({ "changed": changed })))
}

/// GitHub has news. The address and the signature say whose; nothing in the
/// message is kept. No sign-in, so it answers the same whatever is wrong.
async fn webhook(
    State(app): State<App>,
    Path(hook): Path<Uuid>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<StatusCode> {
    let gh = app.github.as_ref().ok_or(Error::NotFound)?;
    let row = gh
        .live
        .store
        .get(&format!("g#{hook}"), "h")
        .await
        .map_err(other)?
        .filter(|r| r.expires > now())
        .ok_or(Error::NotFound)?;
    #[derive(Deserialize)]
    struct Known {
        ws: Uuid,
        secret: String,
    }
    let known = gh.open(&row.value, &format!("webhook {hook}")).await?;
    let known: Known = serde_json::from_str(&known).map_err(other)?;
    let header = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).unwrap_or("");
    if !genuine(&known.secret, header("x-hub-signature-256"), &body) {
        return Err(ApiError(Error::NotFound));
    }
    let said: Value = serde_json::from_slice(&body).unwrap_or_default();
    let event = header("x-github-event");
    let news = match event {
        "workflow_run" => match ran(&said) {
            Some(repo) => gh.awaits(known.ws, &repo).await?,
            None => false,
        },
        _ => matters(event, &said),
    };
    if news {
        if told(event, &said) {
            gh.mark(known.ws, "g#alerts", 7 * DAY).await?;
        }
        gh.mark(known.ws, "g#news", 7 * DAY).await?;
        if let Err(e) = gh.live.github(known.ws).await {
            tracing::warn!(error = %e, "open tabs not told about GitHub");
        }
    }
    Ok(StatusCode::NO_CONTENT)
}
