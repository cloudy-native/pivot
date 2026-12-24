//! Running an import job in resumable steps.
//!
//! Phases: `setup` (fields, projects, boards and sprints), `issues` (one JQL
//! page at a time per project, with comments and people), `links` (parents,
//! issue links, next issue numbers), `done`. A dry run reads everything the
//! same way and writes nothing but its own job row.

use crate::rekey::{self, Existing, Node, Options};
use crate::report::{ProjectPlan, Report, UserPlan};
use crate::{Error, JobMsg, Result, Services, open_jira, stable_id, store};
use db::{Db, Tx, json, p};
use jira::{
    Jira,
    map::{self, FieldIds, Mapped},
    model::{Sprint, User},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::time::Instant;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    #[default]
    Setup,
    Issues,
    Links,
    Done,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Cursor {
    pub phase: Phase,
    pub fields: FieldIds,
    /// Index into the report's projects.
    pub project: usize,
    /// Next page of that project's search.
    pub token: Option<String>,
    /// Issues seen so far (backlog order).
    pub rank: u64,
    /// Rank ordering failed for this project (non-software project).
    pub order_by_key: bool,
    /// A re-keying preview: what it read, to simulate the conversion.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub nodes: Vec<Node>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Done,
    /// Out of time; re-queued.
    Continued,
    /// Rate limited; re-queued with this delay.
    Delayed(u32),
    /// Another runner has it, or it is finished.
    Skipped,
    Failed(String),
}

pub struct Budget {
    pub deadline: Instant,
    /// Stop after this many issue pages (tests).
    pub max_pages: Option<u32>,
}

/// SQS's longest delay.
const MAX_DELAY_S: u64 = 900;
/// Keep each JSON parameter well under Data API request limits.
const CHUNK_BYTES: usize = 256 * 1024;

pub async fn step(db: &Db, svc: &Services, msg: JobMsg, budget: Budget) -> Result<Outcome> {
    let Some(job) = store::claim(db, msg.ws, msg.job).await? else {
        return Ok(Outcome::Skipped);
    };
    let r = run_claimed(db, svc, msg, job, budget).await;
    match r {
        Ok(Outcome::Done) => {
            store::release(db, msg.ws, msg.job, Some("done"), None).await?;
            Ok(Outcome::Done)
        }
        Ok(Outcome::Continued) => {
            store::release(db, msg.ws, msg.job, None, None).await?;
            svc.queue.send(msg, 0).await?;
            Ok(Outcome::Continued)
        }
        Ok(o) => Ok(o),
        Err(Error::Jira(jira::Error::RateLimited(s))) => {
            let delay = s.min(MAX_DELAY_S) as u32;
            store::release(db, msg.ws, msg.job, None, None).await?;
            svc.queue.send(msg, delay).await?;
            tracing::info!(job = %msg.job, delay, "rate limited; re-queued");
            Ok(Outcome::Delayed(delay))
        }
        // Aurora resuming: let SQS redeliver; the lease expires on its own.
        Err(e @ Error::Db(db::Error::Resuming)) => Err(e),
        Err(e) => {
            let m = e.to_string();
            tracing::warn!(job = %msg.job, error = %m, "import failed");
            store::release(db, msg.ws, msg.job, Some("failed"), Some(&m)).await?;
            Ok(Outcome::Failed(m))
        }
    }
}

struct Run {
    ws: Uuid,
    job: Uuid,
    site: String,
    dry: bool,
    /// Start fresh: delete what earlier imports brought in first.
    fresh: bool,
    options: Options,
    /// The Jira project keys being imported.
    keys: Vec<String>,
    /// Who started the job: reporter/author when Jira has none.
    me: Uuid,
    jira: Jira,
    /// Lower-case email -> (member id, is a placeholder).
    emails: HashMap<String, (Uuid, bool)>,
}

async fn run_claimed(
    db: &Db,
    svc: &Services,
    msg: JobMsg,
    job: store::Claimed,
    budget: Budget,
) -> Result<Outcome> {
    let (conn, jira) = open_jira(db, svc, msg.ws).await?;
    if conn.site != job.site {
        return Err(Error::Other(format!(
            "The Jira connection now points at {}; start a new import",
            conn.site
        )));
    }
    let mut cur: Cursor = serde_json::from_value(job.cursor).unwrap_or_default();
    let mut rep: Report = serde_json::from_value(job.report).unwrap_or_default();
    let mut run = Run {
        ws: msg.ws,
        job: msg.job,
        site: job.site,
        dry: job.dry_run,
        fresh: job.mode == store::Mode::Fresh,
        options: job.options.clone(),
        keys: job.projects.clone(),
        me: job.created_by,
        jira,
        emails: member_emails(db, msg.ws).await?,
    };
    let mut pages = 0u32;
    loop {
        match cur.phase {
            Phase::Setup => {
                setup(db, &mut run, &job.projects, &mut cur, &mut rep).await?;
            }
            Phase::Issues => {
                if cur.project >= rep.projects.len() {
                    cur.phase = Phase::Links;
                    save_only(db, &run, &cur, &rep).await?;
                    continue;
                }
                if Instant::now() >= budget.deadline || budget.max_pages.is_some_and(|m| pages >= m)
                {
                    return Ok(Outcome::Continued);
                }
                page(db, &mut run, &mut cur, &mut rep).await?;
                pages += 1;
            }
            Phase::Links => {
                if !run.dry {
                    links(db, &run, &mut rep).await?;
                    // Epics become projects, stories tracks or tasks.
                    let mut tx = db.begin_bulk(run.ws).await?;
                    let r = db::pivot::convert(&mut *tx, run.ws).await;
                    let n = db::finish(tx, r).await?;
                    tracing::info!(job = %run.job, converted = n, "converted to Stephen's model");
                }
                if run.options.rekey {
                    rekey(db, &run, &cur, &mut rep).await?;
                }
                cur.phase = Phase::Done;
                finished(db, &run, &cur, &rep).await?;
            }
            Phase::Done => return Ok(Outcome::Done),
        }
    }
}

async fn member_emails(db: &Db, ws: Uuid) -> Result<HashMap<String, (Uuid, bool)>> {
    let mut tx = db.begin_bulk(ws).await?;
    let r = tx
        .query(
            "SELECT CAST(COALESCE(json_object_agg(m.e, json_build_array(m.id, m.placeholder)), '{}') AS text) FROM (
               SELECT DISTINCT ON (lower(email)) lower(email) AS e, id, sub IS NULL AS placeholder
               FROM members WHERE email IS NOT NULL AND email <> ''
               ORDER BY lower(email), (sub IS NULL)) m",
            &[],
        )
        .await;
    let raw: HashMap<String, (Uuid, bool)> = json(db::finish(tx, r).await?)?;
    Ok(raw)
}

async fn save_only(db: &Db, run: &Run, cur: &Cursor, rep: &Report) -> Result<()> {
    let mut tx = db.begin_bulk(run.ws).await?;
    let r = store::save(&mut *tx, run.job, &to_value(cur), &to_value(rep)).await;
    commit(tx, r).await
}

/// Save the last step and, unless it was a preview, the import's entry in the history.
async fn finished(db: &Db, run: &Run, cur: &Cursor, rep: &Report) -> Result<()> {
    let mut tx = db.begin_bulk(run.ws).await?;
    let r = async {
        if !run.dry {
            let title = format!("{} issues from Jira ({})", rep.issues, run.keys.join(", "));
            db::changes::imported(&mut *tx, run.me, run.job, &title).await?;
        }
        store::save(&mut *tx, run.job, &to_value(cur), &to_value(rep)).await
    }
    .await;
    commit(tx, r).await
}

async fn commit(tx: Box<dyn Tx>, r: Result<()>) -> Result<()> {
    match r {
        Ok(()) => Ok(tx.commit().await?),
        Err(e) => {
            let _ = tx.rollback().await;
            Err(e)
        }
    }
}

fn to_value<T: Serialize>(v: &T) -> Value {
    serde_json::to_value(v).expect("serializable")
}

// ---------- setup ----------

async fn setup(
    db: &Db,
    run: &mut Run,
    keys: &[String],
    cur: &mut Cursor,
    rep: &mut Report,
) -> Result<()> {
    cur.fields = FieldIds::from_fields(&run.jira.fields().await?);
    if cur.fields.sprint.is_none() {
        rep.warn("No sprint field on this Jira site; sprints are skipped");
    }
    let mut tx = db.begin_bulk(run.ws).await?;
    if run.fresh {
        // Before the keys are read, so a deleted project's key is free again.
        if let Err(e) = remove_imported(&mut *tx, run, keys, rep).await {
            let _ = tx.rollback().await;
            return Err(e);
        }
    }
    let taken: Vec<String> = match tx
        .query(
            "SELECT CAST(COALESCE(json_agg(key), '[]') AS text) FROM projects",
            &[],
        )
        .await
    {
        Ok(v) => json(v)?,
        Err(e) => {
            let _ = tx.rollback().await;
            return Err(e.into());
        }
    };
    let r = setup_projects(&mut *tx, run, keys, taken, cur, rep).await;
    commit(tx, r).await
}

/// Rows an earlier import brought in from these Jira projects on this site:
/// the Jira project itself (external key "DIN"), and the epics, stories and
/// issues (external key "DIN-12") turned into projects, tracks and tasks.
const FROM_KEYS: &str = "x.external IS NOT NULL AND x.external->>'site' = :site
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(CAST(:keys AS jsonb)) k
    WHERE x.external->>'key' = k OR left(x.external->>'key', length(k) + 1) = k || '-')";

/// Start fresh: count what goes, and unless this is a preview delete it. The
/// imported projects go with everything in them, even things made in Stephen
/// (the preview counts those); imported tasks and tracks that were moved
/// into other projects go on their own.
async fn remove_imported(
    tx: &mut dyn Tx,
    run: &Run,
    keys: &[String],
    rep: &mut Report,
) -> Result<()> {
    let params = [("site", p(&run.site)), ("keys", p(json!(keys)))];
    let projects = format!("SELECT x.id FROM projects x WHERE {FROM_KEYS}");
    let removed: crate::report::Removed = json(
        tx.query(
            &format!(
                "WITH pr AS ({projects}),
                   t AS (SELECT x.id FROM tracks x WHERE x.project_id IN (SELECT id FROM pr) OR ({FROM_KEYS})),
                   i AS (SELECT x.id, x.external FROM issues x WHERE x.project_id IN (SELECT id FROM pr) OR ({FROM_KEYS}))
                 SELECT CAST(json_build_object(
                   'projects', (SELECT count(*) FROM pr),
                   'tracks', (SELECT count(*) FROM t),
                   'tasks', (SELECT count(*) FROM i),
                   'comments', (SELECT count(*) FROM comments c WHERE c.issue_id IN (SELECT id FROM i)),
                   'madeHere', (SELECT count(*) FROM i WHERE i.external IS NULL)) AS text)"
            ),
            &params,
        )
        .await?,
    )?;
    rep.removed = Some(removed);
    if !run.dry {
        tx.exec(&format!("DELETE FROM issues x WHERE {FROM_KEYS}"), &params)
            .await?;
        tx.exec(&format!("DELETE FROM tracks x WHERE {FROM_KEYS}"), &params)
            .await?;
        tx.exec(
            &format!("DELETE FROM projects x WHERE {FROM_KEYS}"),
            &params,
        )
        .await?;
    }
    Ok(())
}

async fn setup_projects(
    tx: &mut dyn Tx,
    run: &Run,
    keys: &[String],
    mut taken: Vec<String>,
    cur: &mut Cursor,
    rep: &mut Report,
) -> Result<()> {
    rep.projects.clear();
    let mut sprint_rows = Vec::new();
    for key in keys {
        let jp = match run.jira.project(key).await {
            Err(jira::Error::NotFound(_)) => {
                return Err(Error::Other(format!(
                    "Jira project {key} wasn't found, or this account can't browse it"
                )));
            }
            r => r?,
        };
        let id = stable_id(run.ws, &run.site, "project", &jp.id);
        let existing: Option<String> = tx
            .query(
                "SELECT key FROM projects WHERE id = CAST(:id AS uuid)",
                &[("id", p(id))],
            )
            .await?;
        let pivot_key = match &existing {
            Some(k) => k.clone(),
            None => pick_key(&jp.key, &taken),
        };
        taken.push(pivot_key.clone());
        if existing.is_none() && pivot_key != jp.key {
            rep.warn(format!(
                "Jira project {} becomes Stephen project {pivot_key} ({} is taken or not a valid Stephen key)",
                jp.key, jp.key
            ));
        }
        let plan = ProjectPlan {
            jira_id: jp.id.clone(),
            jira_key: jp.key.clone(),
            name: jp.name.clone(),
            pivot_key,
            pivot_id: id,
            existing: existing.is_some(),
            issues: 0,
        };
        if !run.dry {
            tx.exec(
                "INSERT INTO projects (id, key, name, external)
                 VALUES (CAST(:id AS uuid), :key, :name, CAST(:external AS jsonb))
                 ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, external = EXCLUDED.external",
                &[
                    ("id", p(id)),
                    ("key", p(&plan.pivot_key)),
                    ("name", p(map::clip(&jp.name, 200).0)),
                    (
                        "external",
                        p(json!({"source": "jira", "kind": "project", "site": run.site, "id": jp.id, "key": jp.key})),
                    ),
                ],
            )
            .await?;
        }
        // Board sprints, so empty future sprints come across too.
        match run.jira.boards(&jp.key).await {
            Ok(boards) => {
                for b in boards.iter().filter(|b| b.kind == "scrum") {
                    match run.jira.sprints(b.id).await {
                        Ok(sprints) => {
                            for s in sprints
                                .iter()
                                .filter(|s| s.origin_board_id.is_none_or(|o| o == b.id))
                            {
                                rep.sprint(format!("{}:{}", plan.jira_key, s.id));
                                sprint_rows.push(sprint_row(run, &plan, s));
                            }
                        }
                        Err(
                            e @ (jira::Error::BadRequest(_)
                            | jira::Error::NotFound(_)
                            | jira::Error::Auth(_)),
                        ) => rep.warn(format!("Sprints of board {} not read: {e}", b.id)),
                        Err(e) => return Err(e.into()),
                    }
                }
            }
            Err(
                e @ (jira::Error::BadRequest(_) | jira::Error::NotFound(_) | jira::Error::Auth(_)),
            ) => rep.warn(format!(
                "Boards of {} not read (sprints come from issues only): {e}",
                jp.key
            )),
            Err(e) => return Err(e.into()),
        }
        rep.projects.push(plan);
    }
    if !run.dry {
        upsert(tx, SPRINTS_SQL, sprint_rows).await?;
    }
    cur.phase = Phase::Issues;
    cur.project = 0;
    cur.token = None;
    store::save(tx, run.job, &to_value(cur), &to_value(rep)).await
}

/// A valid, free Stephen project key for a Jira key.
pub fn pick_key(jira_key: &str, taken: &[String]) -> String {
    let mut base: String = jira_key
        .to_ascii_uppercase()
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .collect();
    if !base.starts_with(|c: char| c.is_ascii_alphabetic()) {
        base.insert(0, 'J');
    }
    if base.len() < 2 {
        base.push('J');
    }
    base.truncate(10);
    let stem: String = base.chars().take(9).collect();
    std::iter::once(base.clone())
        .chain(std::iter::once(format!("{stem}J")))
        .chain((2..=9).map(|n| format!("{stem}{n}")))
        .chain((10..100).map(|n| format!("{}{n}", &stem[..stem.len().min(8)])))
        .find(|k| !taken.iter().any(|t| t == k))
        .unwrap_or(base)
}

fn sprint_id(run: &Run, plan: &ProjectPlan, s: &Sprint) -> Uuid {
    stable_id(
        run.ws,
        &run.site,
        "sprint",
        &format!("{}:{}", plan.jira_id, s.id),
    )
}

fn sprint_row(run: &Run, plan: &ProjectPlan, s: &Sprint) -> Value {
    let state = match s.state.as_str() {
        "active" | "closed" | "future" => s.state.as_str(),
        _ => "future",
    };
    json!({
        "id": sprint_id(run, plan, s),
        "project_id": plan.pivot_id,
        "name": map::clip(if s.name.is_empty() { "Sprint" } else { &s.name }, 200).0,
        "goal": map::clip(s.goal.as_deref().unwrap_or(""), 2000).0,
        "state": state,
        "start_at": s.start_date.as_deref().map(map::timestamp),
        "end_at": s.end_date.as_deref().map(map::timestamp),
        "ord": s.id.clamp(0, i32::MAX as i64),
    })
}

// ---------- issues ----------

async fn page(db: &Db, run: &mut Run, cur: &mut Cursor, rep: &mut Report) -> Result<()> {
    let plan = rep.projects[cur.project].clone();
    let order = if cur.order_by_key {
        "key ASC"
    } else {
        "Rank ASC"
    };
    let jql = format!("project = \"{}\" ORDER BY {order}", plan.jira_key);
    let fields = cur.fields.search_fields();
    let page = match run.jira.search(&jql, &fields, cur.token.as_deref()).await {
        Err(jira::Error::BadRequest(_)) if !cur.order_by_key && cur.token.is_none() => {
            cur.order_by_key = true;
            rep.warn(format!(
                "{} has no backlog rank; imported in key order",
                plan.jira_key
            ));
            return Ok(());
        }
        r => r?,
    };

    let mut members = Vec::new();
    let mut sprints = Vec::new();
    let mut issues = Vec::new();
    let mut comments = Vec::new();
    for (i, issue) in page.issues.iter().enumerate() {
        let m = map::map_issue(issue, &cur.fields, &run.site);
        rep.issue(&m, cur.project);
        if run.dry && run.options.rekey {
            cur.nodes.push(Node {
                id: stable_id(run.ws, &run.site, "issue", &m.jira_id),
                jira: m.jira_id.clone(),
                key: m.key.clone(),
                parent: m.parent.clone(),
                kind: m.kind.as_str().into(),
                name: if m.kind.as_str() == "epic" {
                    m.summary.clone()
                } else {
                    String::new()
                },
                project: cur.project,
            });
        }
        let assignee = m
            .assignee
            .as_ref()
            .map(|u| run.member(u, rep, &mut members));
        let reporter = m
            .reporter
            .as_ref()
            .map(|u| run.member(u, rep, &mut members))
            .unwrap_or(run.me);
        for s in &m.sprints {
            rep.sprint(format!("{}:{}", plan.jira_key, s.id));
            sprints.push(sprint_row(run, &plan, s));
        }
        let all_comments = if !run.dry && m.comments_total > m.comments.len() as u64 {
            run.jira.comments(&m.jira_id).await?
        } else {
            m.comments.clone()
        };
        let issue_id = stable_id(run.ws, &run.site, "issue", &m.jira_id);
        for c in &all_comments {
            let author = c
                .author
                .as_ref()
                .map(|u| run.member(u, rep, &mut members))
                .unwrap_or(run.me);
            comments.push(json!({
                "id": stable_id(run.ws, &run.site, "comment", &c.id),
                "issue_id": issue_id,
                "author_id": author,
                "body": map::comment_body(c),
                "created_at": c.created.as_deref().map(map::timestamp),
            }));
        }
        issues.push(issue_row(
            run,
            &plan,
            &m,
            issue_id,
            assignee,
            reporter,
            cur.rank + i as u64,
        ));
    }

    // Advance the cursor; stop on the last page or if Jira repeats a token.
    let n = page.issues.len() as u64;
    cur.rank += n;
    rep.pages += 1;
    let next = page
        .next_page_token
        .filter(|_| page.is_last != Some(true) && n > 0);
    match next {
        Some(t) if Some(&t) == cur.token.as_ref() => {
            rep.warn(format!(
                "Jira repeated a page token for {}; stopped there",
                plan.jira_key
            ));
            cur.project += 1;
            cur.token = None;
            cur.order_by_key = false;
        }
        Some(t) => cur.token = Some(t),
        None => {
            cur.project += 1;
            cur.token = None;
            cur.order_by_key = false;
        }
    }

    let mut tx = db.begin_bulk(run.ws).await?;
    let r = async {
        if !run.dry {
            upsert(&mut *tx, MEMBERS_SQL, members).await?;
            upsert(&mut *tx, SPRINTS_SQL, sprints).await?;
            upsert(&mut *tx, ISSUES_SQL, issues).await?;
            upsert(&mut *tx, COMMENTS_SQL, comments).await?;
        }
        store::save(&mut *tx, run.job, &to_value(&*cur), &to_value(&*rep)).await
    }
    .await;
    commit(tx, r).await
}

impl Run {
    /// Member id for a Jira user: an existing member with the same email, else
    /// a placeholder member (deterministic id, so re-runs reuse it).
    fn member(&mut self, u: &User, rep: &mut Report, rows: &mut Vec<Value>) -> Uuid {
        let name = map::display_name(u);
        let email = u
            .email_address
            .as_deref()
            .map(|e| e.trim().to_ascii_lowercase())
            .filter(|e| e.contains('@'));
        if let Some((id, placeholder)) = email.as_ref().and_then(|e| self.emails.get(e)) {
            rep.users.insert(
                u.account_id.clone(),
                UserPlan {
                    name,
                    matched: !placeholder,
                },
            );
            return *id;
        }
        let id = stable_id(self.ws, &self.site, "user", &u.account_id);
        rows.push(json!({
            "id": id,
            "name": map::clip(&name, 100).0,
            "initials": map::initials(&name),
            "color": map::color(&u.account_id),
            "email": email,
            "external": {"source": "jira", "site": self.site, "accountId": u.account_id},
        }));
        if let Some(e) = email {
            self.emails.insert(e, (id, true));
        }
        rep.users.entry(u.account_id.clone()).or_insert(UserPlan {
            name,
            matched: false,
        });
        id
    }
}

fn issue_row(
    run: &Run,
    plan: &ProjectPlan,
    m: &Mapped,
    id: Uuid,
    assignee: Option<Uuid>,
    reporter: Uuid,
    rank: u64,
) -> Value {
    let number = m.key.rsplit('-').next().unwrap_or("0");
    json!({
        "id": id,
        "project_id": plan.pivot_id,
        "key": format!("{}-{number}", plan.pivot_key),
        "type": m.kind.as_str(),
        "summary": m.summary,
        "description": m.description,
        "status": m.status,
        "priority": m.priority,
        "assignee_id": assignee,
        "reporter_id": reporter,
        "sprint_id": m.sprint.as_ref().map(|s| sprint_id(run, plan, s)),
        // 5, not 5.0, when whole.
        "points": m.points.map(|v| if v.fract() == 0.0 { json!(v as i64) } else { json!(v) }),
        "labels": m.labels,
        "rank": (rank + 1) as f64 * 1000.0,
        "created_at": m.created,
        "updated_at": m.updated,
        "external": {
            "source": "jira",
            "site": run.site,
            "id": m.jira_id,
            "key": m.key,
            "url": m.url,
            "type": m.jira_type,
            "status": m.jira_status,
            "parentId": m.parent,
            "links": m.links.iter().map(|(kind, to)| json!({"kind": kind, "to": to})).collect::<Vec<_>>(),
            "attachments": m.attachments,
        },
    })
}

const MEMBERS_SQL: &str = "INSERT INTO members (id, name, initials, color, email, external)
  SELECT x.id, x.name, x.initials, x.color, x.email, x.external
  FROM jsonb_to_recordset(CAST(:rows AS jsonb))
    AS x(id uuid, name text, initials text, color text, email text, external jsonb)
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, initials = EXCLUDED.initials,
    email = COALESCE(EXCLUDED.email, members.email)";

const SPRINTS_SQL: &str =
    "INSERT INTO sprints (id, project_id, name, goal, state, start_at, end_at, ord)
  SELECT x.id, x.project_id, x.name, x.goal, x.state, x.start_at, x.end_at, x.ord
  FROM jsonb_to_recordset(CAST(:rows AS jsonb))
    AS x(id uuid, project_id uuid, name text, goal text, state text, start_at timestamptz,
      end_at timestamptz, ord integer)
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, goal = EXCLUDED.goal, state = EXCLUDED.state,
    start_at = EXCLUDED.start_at, end_at = EXCLUDED.end_at, ord = EXCLUDED.ord";

/// Parents are set in the links phase (a parent may come on a later page).
/// A re-run keeps the parent unless the type changed.
const ISSUES_SQL: &str = "INSERT INTO issues (id, project_id, key, type, summary, description, status,
    priority, assignee_id, reporter_id, sprint_id, points, labels, rank, created_at, updated_at, external)
  SELECT x.id, x.project_id,
    CASE WHEN EXISTS (SELECT 1 FROM issues o WHERE o.project_id = x.project_id AND o.key = x.key AND o.id <> x.id)
      THEN x.key || 'J' ELSE x.key END,
    x.type, x.summary, x.description, x.status, x.priority, x.assignee_id, x.reporter_id, x.sprint_id,
    x.points, ARRAY(SELECT jsonb_array_elements_text(x.labels)), x.rank,
    COALESCE(x.created_at, now()), COALESCE(x.updated_at, now()), x.external
  FROM jsonb_to_recordset(CAST(:rows AS jsonb))
    AS x(id uuid, project_id uuid, key text, type text, summary text, description text, status text,
      priority text, assignee_id uuid, reporter_id uuid, sprint_id uuid, points numeric, labels jsonb,
      rank float8, created_at timestamptz, updated_at timestamptz, external jsonb)
  -- Epics and stories already converted to projects and tracks stay converted.
  WHERE NOT EXISTS (SELECT 1 FROM projects pr WHERE pr.id = x.id)
    AND NOT EXISTS (SELECT 1 FROM tracks t WHERE t.id = x.id)
  ON CONFLICT (id) DO UPDATE SET
    type = EXCLUDED.type,
    parent_id = CASE WHEN EXCLUDED.type = issues.type THEN issues.parent_id END,
    summary = EXCLUDED.summary, description = EXCLUDED.description, status = EXCLUDED.status,
    priority = EXCLUDED.priority, assignee_id = EXCLUDED.assignee_id, reporter_id = EXCLUDED.reporter_id,
    sprint_id = EXCLUDED.sprint_id, points = EXCLUDED.points, labels = EXCLUDED.labels,
    rank = EXCLUDED.rank, updated_at = EXCLUDED.updated_at, external = EXCLUDED.external";

const COMMENTS_SQL: &str = "INSERT INTO comments (id, issue_id, author_id, body, created_at)
  SELECT x.id, x.issue_id, x.author_id, x.body, COALESCE(x.created_at, now())
  FROM jsonb_to_recordset(CAST(:rows AS jsonb))
    AS x(id uuid, issue_id uuid, author_id uuid, body text, created_at timestamptz)
  -- Comments on converted epics and stories already live in their notes.
  WHERE EXISTS (SELECT 1 FROM issues i WHERE i.id = x.issue_id)
  ON CONFLICT (id) DO UPDATE SET body = EXCLUDED.body, author_id = EXCLUDED.author_id";

/// Run `sql` over `rows` (deduplicated by id) in chunks of bounded size.
async fn upsert(tx: &mut dyn Tx, sql: &str, rows: Vec<Value>) -> Result<()> {
    let mut seen = HashSet::new();
    let rows: Vec<Value> = rows
        .into_iter()
        .rev()
        .filter(|r| seen.insert(r["id"].to_string()))
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let mut chunk = Vec::new();
    let mut size = 0;
    for r in rows {
        let n = r.to_string().len();
        if !chunk.is_empty() && size + n > CHUNK_BYTES {
            tx.exec(
                sql,
                &[("rows", p(Value::Array(std::mem::take(&mut chunk))))],
            )
            .await?;
            size = 0;
        }
        size += n;
        chunk.push(r);
    }
    if !chunk.is_empty() {
        tx.exec(sql, &[("rows", p(Value::Array(chunk)))]).await?;
    }
    Ok(())
}

// ---------- re-keying ----------

/// Give tasks in the imported projects their project's key (see `rekey`).
/// A preview simulates the conversion from what it read; the real run plans
/// from the database after converting, and applies the plan.
async fn rekey(db: &Db, run: &Run, cur: &Cursor, rep: &mut Report) -> Result<()> {
    let mut tx = db.begin_bulk(run.ws).await?;
    let r = async {
        let mut now = existing(&mut *tx, run).await?;
        let (projects, tasks) = if run.dry {
            if run.fresh {
                // Starting fresh deletes these first.
                now = Existing {
                    others: now.others,
                    ..Default::default()
                };
            }
            rekey::simulate(&cur.nodes, &now, rep)
        } else {
            (now.projects, now.tasks)
        };
        let plan = rekey::plan(&projects, &tasks, &run.options.keys, &now.others, rep);
        if !run.dry {
            upsert(
                &mut *tx,
                "UPDATE projects x SET key = r.key
                 FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(id uuid, key text) WHERE x.id = r.id",
                plan.project_keys.iter().map(|(id, key)| json!({"id": id, "key": key})).collect(),
            )
            .await?;
            // The old key, and Jira's, become aliases.
            upsert(
                &mut *tx,
                "UPDATE issues i SET key = r.key,
                   aliases = i.aliases || ARRAY(SELECT DISTINCT k FROM unnest(ARRAY[upper(i.external->>'key'), upper(i.key)]) AS k
                     WHERE k IS NOT NULL AND k <> upper(r.key) AND NOT (k = ANY (i.aliases)))
                 FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(id uuid, key text) WHERE i.id = r.id",
                plan.renames.iter().map(|(id, key)| json!({"id": id, "key": key})).collect(),
            )
            .await?;
            upsert(
                &mut *tx,
                "UPDATE projects x SET next_number = r.next
                 FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(id uuid, next integer) WHERE x.id = r.id",
                plan.next.iter().map(|(id, next)| json!({"id": id, "next": next})).collect(),
            )
            .await?;
        }
        rep.rekey = Some(plan.summary);
        Ok::<_, Error>(())
    }
    .await;
    commit(tx, r).await
}

/// The projects an import touches (the Jira projects, epics turned into
/// projects, and any project an imported task was moved to), their tasks
/// and tracks, and every other project's key.
async fn existing(tx: &mut dyn Tx, run: &Run) -> Result<Existing> {
    let params = [("site", p(&run.site)), ("keys", p(json!(run.keys)))];
    Ok(json(
        tx.query(
            &format!(
                "WITH pr AS (
                   SELECT x.id FROM projects x WHERE {FROM_KEYS}
                   UNION SELECT x.project_id FROM issues x WHERE {FROM_KEYS})
                 SELECT CAST(json_build_object(
                   'projects', COALESCE((SELECT json_agg(json_build_object('id', p.id, 'name', p.name, 'key', p.key,
                     'next', p.next_number) ORDER BY p.created_at, p.key) FROM projects p WHERE p.id IN (SELECT id FROM pr)), '[]'),
                   'tasks', COALESCE((SELECT json_agg(json_build_object('id', i.id, 'project', i.project_id, 'key', i.key,
                     'jira', i.external->>'key', 'created', iso(i.created_at))) FROM issues i
                     WHERE i.project_id IN (SELECT id FROM pr)), '[]'),
                   'tracks', COALESCE((SELECT json_agg(t.id) FROM tracks t WHERE t.project_id IN (SELECT id FROM pr)), '[]'),
                   'others', COALESCE((SELECT json_agg(p.key) FROM projects p WHERE p.id NOT IN (SELECT id FROM pr)), '[]')) AS text)"
            ),
            &params,
        )
        .await?,
    )?)
}

// ---------- links ----------

async fn links(db: &Db, run: &Run, rep: &mut Report) -> Result<()> {
    let projects = json!(rep.projects.iter().map(|p| p.pivot_id).collect::<Vec<_>>());
    let params = [("site", p(&run.site)), ("projects", p(&projects))];
    let mut tx = db.begin_bulk(run.ws).await?;
    let r = async {
        tx.exec(
            "UPDATE issues c SET parent_id = par.id
             FROM issues par
             WHERE c.project_id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(CAST(:projects AS jsonb)) x)
               AND c.external->>'site' = :site AND c.external->>'parentId' IS NOT NULL
               AND par.external->>'site' = :site AND par.external->>'id' = c.external->>'parentId'
               AND par.project_id = c.project_id AND par.type = parent_type(c.type)
               AND c.parent_id IS DISTINCT FROM par.id",
            &params,
        )
        .await?;
        // New children of an epic or story converted on an earlier run.
        tx.exec(
            "UPDATE issues c SET project_id = pr.id
             FROM projects pr
             WHERE c.project_id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(CAST(:projects AS jsonb)) x)
               AND c.external->>'site' = :site AND c.parent_id IS NULL
               AND pr.external->>'site' = :site AND pr.external->>'url' IS NOT NULL
               AND pr.external->>'id' = c.external->>'parentId'",
            &params,
        )
        .await?;
        tx.exec(
            "UPDATE issues c SET track_id = t.id, project_id = t.project_id
             FROM tracks t
             WHERE c.project_id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(CAST(:projects AS jsonb)) x)
               AND c.external->>'site' = :site AND c.parent_id IS NULL
               AND t.external->>'site' = :site AND t.external->>'id' = c.external->>'parentId'",
            &params,
        )
        .await?;
        let missing: u64 = json(
            tx.query(
                "SELECT CAST(count(*) AS text) FROM issues c
                 WHERE c.project_id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(CAST(:projects AS jsonb)) x)
                   AND c.external->>'site' = :site AND c.external->>'parentId' IS NOT NULL
                   AND c.parent_id IS NULL",
                &params,
            )
            .await?,
        )?;
        let created: u64 = json(
            tx.query(
                "WITH ins AS (
                   INSERT INTO issue_links (from_id, to_id, kind)
                   SELECT c.id, t.id, l->>'kind'
                   FROM issues c
                   CROSS JOIN LATERAL jsonb_array_elements(COALESCE(c.external->'links', '[]')) l
                   JOIN issues t ON t.external->>'site' = :site AND t.external->>'id' = l->>'to'
                   WHERE c.project_id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(CAST(:projects AS jsonb)) x)
                     AND c.external->>'site' = :site
                   ON CONFLICT DO NOTHING
                   RETURNING 1)
                 SELECT CAST(count(*) AS text) FROM ins",
                &params,
            )
            .await?,
        )?;
        tx.exec(
            "UPDATE projects pr SET next_number = GREATEST(pr.next_number, COALESCE((
               SELECT max(CAST(substring(i.key FROM '-([0-9]+)$') AS integer)) FROM issues i
               WHERE i.project_id = pr.id), 0) + 1)
             WHERE pr.id IN (SELECT CAST(x AS uuid) FROM jsonb_array_elements_text(CAST(:projects AS jsonb)) x)",
            &params[1..],
        )
        .await?;
        Ok::<_, Error>((missing, created))
    }
    .await;
    let (missing, created) = match r {
        Ok(v) => {
            tx.commit().await?;
            v
        }
        Err(e) => {
            let _ = tx.rollback().await;
            return Err(e);
        }
    };
    rep.parents_missing = missing;
    rep.links_created = created;
    if missing > 0 {
        rep.warn(format!(
            "{missing} issues have a Jira parent outside the imported projects; they are orphans in Stephen"
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::pick_key;

    #[test]
    fn project_keys() {
        let t = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(pick_key("DIN", &t(&[])), "DIN");
        assert_eq!(pick_key("DIN", &t(&["DIN"])), "DINJ");
        assert_eq!(pick_key("DIN", &t(&["DIN", "DINJ"])), "DIN2");
        assert_eq!(pick_key("my_proj", &t(&[])), "MYPROJ");
        assert_eq!(pick_key("1A", &t(&[])), "J1A");
        assert_eq!(pick_key("X", &t(&[])), "XJ");
        assert_eq!(pick_key("ABCDEFGHIJ", &t(&["ABCDEFGHIJ"])), "ABCDEFGHI2");
    }
}
