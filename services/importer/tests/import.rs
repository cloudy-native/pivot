//! End-to-end import against the fixture Jira site and a local Postgres
//! (`RELAY_TEST_PG`, as for the API tests; skipped without it).

use db::{Db, json, p, pg::Pg, repo};
use importer::{
    JobMsg, Queue, Services, StaticKeys,
    fixtures::{Fixtures, SITE},
    run::{self, Budget, Outcome},
    store,
};
use jira::{RawResponse, seal::Sealer};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use uuid::Uuid;

#[derive(Default)]
struct Recorded(Mutex<Vec<(JobMsg, u32)>>);

#[async_trait::async_trait]
impl Queue for Recorded {
    async fn send(&self, msg: JobMsg, delay_s: u32) -> importer::Result<()> {
        self.0.lock().unwrap().push((msg, delay_s));
        Ok(())
    }
}

struct Env {
    db: Db,
    svc: Services,
    queue: Arc<Recorded>,
    jira: Fixtures,
    ctx: repo::Ctx,
}

async fn env() -> Option<Env> {
    let url = std::env::var("RELAY_TEST_PG").ok()?;
    let db = Db(Arc::new(Pg::new(&url)));
    db::migrate::run(&db).await.expect("migrations apply");
    let ctx = repo::ensure_workspace(
        &db,
        &repo::Identity {
            sub: Uuid::new_v4().to_string(),
            // Matches the fixture's Alice, so she maps to this member.
            email: "Alice@Example.com".into(),
        },
    )
    .await
    .unwrap();
    let sealer = Arc::new(Sealer::new("test-secret-test-secret-test-secret-test").unwrap());
    let sealed = sealer.seal("token", &ctx.ws.to_string()).unwrap();
    store::put_connection(
        &db,
        ctx.ws,
        ctx.me,
        SITE,
        "alice@example.com",
        &sealed,
        &json!({}),
    )
    .await
    .unwrap();
    let queue = Arc::new(Recorded::default());
    let jira = Fixtures::new();
    let svc = Services {
        keys: Arc::new(StaticKeys(sealer)),
        queue: queue.clone(),
        connect: jira.connector(),
    };
    Some(Env {
        db,
        svc,
        queue,
        jira,
        ctx,
    })
}

fn budget() -> Budget {
    Budget {
        deadline: Instant::now() + Duration::from_secs(60),
        max_pages: None,
    }
}

impl Env {
    async fn start(&self, dry: bool) -> JobMsg {
        let job = store::create_job(
            &self.db,
            self.ctx.ws,
            self.ctx.me,
            SITE,
            &["DIN".into()],
            dry,
        )
        .await
        .unwrap();
        JobMsg {
            ws: self.ctx.ws,
            job: job["id"].as_str().unwrap().parse().unwrap(),
        }
    }

    async fn job(&self, m: JobMsg) -> Value {
        store::job(&self.db, m.ws, m.job).await.unwrap()
    }

    /// One JSON value from SQL in the workspace.
    async fn q(&self, sql: &str) -> Value {
        let mut tx = self.db.begin_ws(self.ctx.ws).await.unwrap();
        let v = tx.query(sql, &[("me", p(self.ctx.me))]).await.unwrap();
        tx.commit().await.unwrap();
        json(v).unwrap()
    }

    async fn issues(&self) -> Value {
        self.q(
            "SELECT CAST(COALESCE(jsonb_object_agg(i.external->>'key', jsonb_build_object(
               'key', i.key, 'type', i.type, 'status', i.status, 'priority', i.priority, 'points', i.points,
               'parent', (SELECT p.external->>'key' FROM issues p WHERE p.id = i.parent_id),
               'sprint', (SELECT s.name FROM sprints s WHERE s.id = i.sprint_id),
               'assignee', (SELECT m.name FROM members m WHERE m.id = i.assignee_id),
               'assigneeIsMe', i.assignee_id = CAST(:me AS uuid),
               'labels', to_jsonb(i.labels), 'description', i.description,
               'comments', (SELECT count(*) FROM comments c WHERE c.issue_id = i.id),
               'attachments', i.external->'attachments')), '{}') AS text)
             FROM issues i WHERE i.external IS NOT NULL",
        )
        .await
    }
}

#[tokio::test]
async fn dry_run_previews_and_writes_nothing() {
    let Some(e) = env().await else { return };
    let m = e.start(true).await;
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Done
    );
    let job = e.job(m).await;
    assert_eq!(job["status"], "done", "{job}");
    let r = &job["report"];
    assert_eq!(r["issues"], 8);
    assert_eq!(
        r["kinds"],
        json!({"epic": 1, "story": 4, "task": 2, "bug": 1})
    );
    assert_eq!(r["types"]["Task"], json!({"to": "story", "count": 1}));
    assert_eq!(r["types"]["Sub-task"], json!({"to": "task", "count": 2}));
    assert_eq!(
        r["statuses"]["Code Review"],
        json!({"to": "in_review", "count": 1})
    );
    assert_eq!(
        r["priorities"]["Blocker"],
        json!({"to": "highest", "count": 1})
    );
    assert_eq!(
        r["comments"], 3,
        "the dry run counts comments without fetching them"
    );
    assert_eq!(r["attachments"], 2);
    assert_eq!(r["sprints"], 3);
    assert_eq!(r["parentsDropped"], 2, "bug under epic, sub-task of a bug");
    assert_eq!(r["projects"][0]["relayKey"], "DIN");
    assert_eq!(r["users"]["acc-alice"]["matched"], true);
    assert_eq!(r["users"]["acc-bob"]["matched"], false);
    // Nothing imported.
    assert_eq!(e.issues().await, json!({}));
    assert_eq!(
        e.q("SELECT CAST(count(*) AS text) FROM projects WHERE external IS NOT NULL")
            .await,
        0
    );
    // Only GETs to allowlisted reads, and no comment fetch in a dry run.
    let reqs = e.jira.requests();
    assert!(
        reqs.iter()
            .all(|r| jira::guard::is_allowed(r.split('?').next().unwrap()))
    );
    assert!(!reqs.iter().any(|r| r.contains("/comment")));
}

#[tokio::test]
async fn imports_idempotently_and_resumes() {
    let Some(e) = env().await else { return };
    let m = e.start(false).await;

    // One page per step: the job re-queues itself and picks up where it was.
    let one = || Budget {
        deadline: Instant::now() + Duration::from_secs(60),
        max_pages: Some(1),
    };
    assert_eq!(
        run::step(&e.db, &e.svc, m, one()).await.unwrap(),
        Outcome::Continued
    );
    assert_eq!(e.job(m).await["phase"], "issues");
    assert_eq!(
        e.issues().await.as_object().unwrap().len(),
        4,
        "first page saved"
    );
    assert_eq!(
        run::step(&e.db, &e.svc, m, one()).await.unwrap(),
        Outcome::Done
    );
    assert_eq!(e.queue.0.lock().unwrap().len(), 1);
    let job = e.job(m).await;
    assert_eq!(job["status"], "done", "{job}");

    let issues = e.issues().await;
    let i = |k: &str| issues[k].clone();
    assert_eq!(i("DIN-1")["type"], "epic");
    assert_eq!(i("DIN-2")["parent"], "DIN-1");
    assert_eq!(i("DIN-2")["status"], "in_progress");
    assert_eq!(i("DIN-2")["sprint"], "DIN Sprint 2");
    assert_eq!(i("DIN-2")["points"], 5);
    assert_eq!(i("DIN-2")["comments"], 3, "inline page plus the rest");
    assert_eq!(i("DIN-2")["assigneeIsMe"], true, "matched by email");
    assert!(
        i("DIN-2")["description"]
            .as_str()
            .unwrap()
            .starts_with("As a guest I can pay **without an account**.\n\n- Card\n- Apple Pay")
    );
    assert_eq!(i("DIN-3")["type"], "story", "a Jira Task is a Relay story");
    assert_eq!(i("DIN-3")["parent"], "DIN-1");
    assert_eq!(i("DIN-3")["status"], "in_review");
    assert_eq!(i("DIN-3")["priority"], "highest");
    assert_eq!(i("DIN-3")["assignee"], "Carol Diaz", "placeholder member");
    assert_eq!(i("DIN-4")["type"], "bug");
    assert_eq!(
        i("DIN-4")["parent"],
        Value::Null,
        "a bug can't sit under an epic"
    );
    assert_eq!(i("DIN-5")["type"], "task");
    assert_eq!(i("DIN-5")["parent"], "DIN-2");
    assert_eq!(i("DIN-5")["assignee"], "Bob Ruiz");
    assert_eq!(i("DIN-5")["attachments"], 2);
    assert_eq!(
        i("DIN-6")["parent"],
        Value::Null,
        "a task can't sit under a bug"
    );
    assert_eq!(i("DIN-7")["sprint"], "DIN Sprint 3");
    assert_eq!(i("DIN-7")["priority"], "medium");
    assert_eq!(i("DIN-7")["labels"], json!(["payments", "later"]));
    assert_eq!(i("DIN-8")["parent"], Value::Null);
    let r = &job["report"];
    assert_eq!(r["parentsMissing"], 1, "DIN-8's epic is in another project");
    assert_eq!(
        r["linksCreated"], 1,
        "DIN-4 blocks DIN-2; the OPS link is skipped"
    );

    let counts = || async {
        e.q("SELECT CAST(json_build_object(
               'issues', (SELECT count(*) FROM issues WHERE external IS NOT NULL),
               'comments', (SELECT count(*) FROM comments),
               'members', (SELECT count(*) FROM members),
               'sprints', (SELECT count(*) FROM sprints),
               'links', (SELECT count(*) FROM issue_links),
               'projects', (SELECT count(*) FROM projects),
               'next', (SELECT next_number FROM projects WHERE key = 'DIN')) AS text)")
            .await
    };
    let before = counts().await;
    assert_eq!(before["issues"], 8);
    assert_eq!(before["next"], 9);

    // Run it again: same rows, nothing duplicated.
    let again = e.start(false).await;
    assert_eq!(
        run::step(&e.db, &e.svc, again, budget()).await.unwrap(),
        Outcome::Done
    );
    assert_eq!(counts().await, before);
    assert_eq!(
        e.job(again).await["report"]["projects"][0]["existing"],
        true
    );

    // Everything Relay sent Jira was an allowlisted GET.
    for r in e.jira.requests() {
        assert!(jira::guard::is_allowed(r.split('?').next().unwrap()), "{r}");
    }
}

#[tokio::test]
async fn rate_limits_requeue_and_failures_resume() {
    let Some(e) = env().await else { return };
    let m = e.start(true).await;
    e.jira.inject.lock().unwrap().push((
        "/rest/api/3/field".into(),
        RawResponse {
            status: 429,
            retry_after: Some(120),
            body: String::new(),
        },
    ));
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Delayed(120)
    );
    assert_eq!(*e.queue.0.lock().unwrap(), vec![(m, 120)]);
    assert_eq!(e.job(m).await["status"], "running");

    // A bad token fails the job; once fixed it resumes.
    e.jira.inject.lock().unwrap().push((
        "/rest/api/3/field".into(),
        RawResponse {
            status: 401,
            retry_after: None,
            body: "Unauthorized".into(),
        },
    ));
    assert!(matches!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Failed(_)
    ));
    let job = e.job(m).await;
    assert_eq!(job["status"], "failed");
    assert!(job["error"].as_str().unwrap().contains("credentials"));
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Skipped
    );
    store::reopen(&e.db, m.ws, m.job).await.unwrap();
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Done
    );
}
