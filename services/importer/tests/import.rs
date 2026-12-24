//! End-to-end import against the fixture Jira site and a local Postgres
//! (`PIVOT_TEST_PG`, as for the API tests; skipped without it).

use db::{Db, json, p, pg::Pg, repo};
use importer::{
    JobMsg, Queue, Services, StaticKeys,
    fixtures::{Fixtures, SITE},
    rekey::Options,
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
    let url = std::env::var("PIVOT_TEST_PG").ok()?;
    let db = Db(Arc::new(Pg::new(&url)));
    db::migrate::run(&db).await.expect("migrations apply");
    let ctx = repo::ensure_workspace(
        &db,
        &repo::Identity {
            sub: Uuid::new_v4().to_string(),
            // Matches the fixture's Alice, so she maps to this member.
            email: "Alice@Example.com".into(),
            email_verified: true,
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
        self.start_mode(dry, store::Mode::Update).await
    }

    async fn start_mode(&self, dry: bool, mode: store::Mode) -> JobMsg {
        self.start_with(dry, mode, &Options::default()).await
    }

    async fn start_with(&self, dry: bool, mode: store::Mode, options: &Options) -> JobMsg {
        let job = store::create_job(
            &self.db,
            self.ctx.ws,
            self.ctx.me,
            SITE,
            &["DIN".into()],
            dry,
            mode,
            options,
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
               'project', (SELECT p.name FROM projects p WHERE p.id = i.project_id),
               'track', (SELECT t.name FROM tracks t WHERE t.id = i.track_id),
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
        json!({"to": "verify", "count": 1})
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
    assert_eq!(r["projects"][0]["pivotKey"], "DIN");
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

    // After the import, Stephen's model: the epic DIN-1 is a project, the story
    // DIN-2 (it has a sub-task) a track in it, other stories plain tasks.
    let issues = e.issues().await;
    let i = |k: &str| issues[k].clone();
    assert!(
        issues.get("DIN-1").is_none() && issues.get("DIN-2").is_none(),
        "{issues}"
    );
    let epic = e
        .q("SELECT CAST(jsonb_build_object('name', name, 'stage', stage, 'key', key) AS text) FROM projects WHERE external->>'key' = 'DIN-1'")
        .await;
    assert_eq!(
        epic,
        json!({"name": "Guest checkout", "stage": "building", "key": "GC"})
    );
    let track = e
        .q("SELECT CAST(jsonb_build_object('name', t.name, 'project', p.name, 'notes', position('## Notes' IN t.description) > 0) AS text)
            FROM tracks t JOIN projects p ON p.id = t.project_id WHERE t.external->>'key' = 'DIN-2'")
        .await;
    assert_eq!(
        track,
        json!({"name": "Pay as guest", "project": "Guest checkout", "notes": true}),
        "story comments kept as notes"
    );
    assert_eq!(
        i("DIN-3")["type"],
        "task",
        "a Jira Task with no sub-tasks is a task"
    );
    assert_eq!(i("DIN-3")["project"], "Guest checkout");
    assert_eq!(i("DIN-3")["track"], Value::Null);
    assert_eq!(i("DIN-3")["status"], "verify");
    assert_eq!(i("DIN-3")["priority"], "highest");
    assert_eq!(i("DIN-3")["assignee"], "Carol Diaz", "placeholder member");
    assert_eq!(
        i("DIN-3")["labels"],
        json!([]),
        "the epic's label named the project"
    );
    assert_eq!(i("DIN-4")["type"], "bug");
    assert_eq!(
        i("DIN-4")["project"],
        "Dinsor",
        "a bug can't sit under an epic"
    );
    assert_eq!(i("DIN-5")["type"], "task");
    assert_eq!(i("DIN-5")["track"], "Pay as guest");
    assert_eq!(i("DIN-5")["project"], "Guest checkout");
    assert_eq!(i("DIN-5")["assignee"], "Bob Ruiz");
    assert_eq!(i("DIN-5")["attachments"], 2);
    assert_eq!(i("DIN-6")["parent"], Value::Null);
    assert_eq!(i("DIN-7")["status"], "later", "labelled later");
    assert_eq!(i("DIN-7")["labels"], json!(["payments"]));
    assert_eq!(i("DIN-7")["type"], "task");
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
    assert_eq!(
        before["issues"], 6,
        "8 imported, an epic and a story converted"
    );
    assert_eq!(before["next"], 9);

    // One line in the history for the lot, by whoever started it.
    let history = "SELECT CAST(jsonb_agg(jsonb_build_array(via, kind, action, title, member_id IS NOT NULL)) AS text) FROM changes";
    let entry = json!([
        "import",
        "import",
        "imported",
        "8 issues from Jira (DIN)",
        true
    ]);
    assert_eq!(e.q(history).await, json!([entry]));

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

    // Everything Stephen sent Jira was an allowlisted GET.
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

/// Jira numbers projects and issues from the same 10000 base, so a project's
/// id can equal an epic's (DIN 10034 and DIN-1 10034 on a real site). The
/// Jira project's row and the epic's converted project must both fit.
#[tokio::test]
async fn project_id_equal_to_an_epic_id_imports() {
    let Some(e) = env().await else { return };
    let same_as_epic = || {
        (
            "/rest/api/3/project/DIN".to_string(),
            RawResponse {
                status: 200,
                retry_after: None,
                // DIN-1, the epic, is issue 10001.
                body: r#"{"id": "10001", "key": "DIN", "name": "Dinsor", "projectTypeKey": "software", "simplified": true}"#.into(),
            },
        )
    };
    for _ in 0..2 {
        e.jira.inject.lock().unwrap().push(same_as_epic());
        let m = e.start(false).await;
        assert_eq!(
            run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
            Outcome::Done
        );
        let job = e.job(m).await;
        assert_eq!(job["status"], "done", "{job}");
    }
    let projects = e
        .q("SELECT CAST(jsonb_agg(name ORDER BY name) AS text) FROM projects WHERE external->>'id' = '10001'")
        .await;
    assert_eq!(projects, json!(["Dinsor", "Guest checkout"]));
}

/// Start fresh: the preview counts what would go and deletes nothing; the
/// real run deletes what earlier imports brought in, then imports again, so
/// Pivot-side edits are gone and projects keep their keys.
#[tokio::test]
async fn start_fresh_replaces_earlier_import() {
    let Some(e) = env().await else { return };
    let m = e.start(false).await;
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Done
    );
    let state = || async {
        e.q("SELECT CAST(json_build_object(
               'issues', (SELECT count(*) FROM issues WHERE external IS NOT NULL),
               'tracks', (SELECT count(*) FROM tracks WHERE external IS NOT NULL),
               'comments', (SELECT count(*) FROM comments c JOIN issues i ON i.id = c.issue_id
                 WHERE i.external IS NOT NULL),
               'keys', (SELECT json_agg(key ORDER BY key) FROM projects),
               'din3', (SELECT summary FROM issues WHERE external->>'key' = 'DIN-3')) AS text)")
            .await
    };
    let before = state().await;
    let mut tx = e.db.begin_ws(e.ctx.ws).await.unwrap();
    tx.exec(
        "UPDATE issues SET summary = 'edited in Stephen' WHERE external->>'key' = 'DIN-3'",
        &[],
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let preview = e.start_mode(true, store::Mode::Fresh).await;
    assert_eq!(
        run::step(&e.db, &e.svc, preview, budget()).await.unwrap(),
        Outcome::Done
    );
    let removed = &e.job(preview).await["report"]["removed"];
    assert_eq!(removed["projects"], 2, "{removed}");
    assert_eq!(removed["tasks"], before["issues"], "{removed}");
    assert_eq!(removed["tracks"], before["tracks"], "{removed}");
    assert_eq!(removed["comments"], before["comments"], "{removed}");
    assert_eq!(removed["madeHere"], 0, "{removed}");
    assert_eq!(
        state().await["din3"],
        "edited in Stephen",
        "a preview deletes nothing"
    );

    let fresh = e.start_mode(false, store::Mode::Fresh).await;
    assert_eq!(
        run::step(&e.db, &e.svc, fresh, budget()).await.unwrap(),
        Outcome::Done
    );
    let job = e.job(fresh).await;
    assert_eq!(job["mode"], "fresh");
    assert_eq!(
        state().await,
        before,
        "same rows and keys as a first import"
    );
}

/// Re-keying: the preview shows each project's key and the tasks that take
/// it; the import gives exactly those keys, keeps the old ones as aliases,
/// and a second run changes nothing.
#[tokio::test]
async fn rekeys_tasks_to_their_project() {
    let Some(e) = env().await else { return };
    let opts = Options {
        rekey: true,
        ..Default::default()
    };
    let m = e.start_with(true, store::Mode::Update, &opts).await;
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Done
    );
    let preview = e.job(m).await["report"]["rekey"].clone();
    println!("preview {preview:#}");
    assert_eq!(e.issues().await, json!({}), "the preview writes nothing");

    let m = e.start_with(false, store::Mode::Update, &opts).await;
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Done
    );
    let job = e.job(m).await;
    assert_eq!(job["status"], "done", "{job}");
    let done = job["report"]["rekey"].clone();
    let shape = |v: &Value| {
        v.as_array()
            .unwrap()
            .iter()
            .map(|p| json!([p["key"], p["tasks"], p["renamed"], p["samples"]]))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        shape(&preview),
        shape(&done),
        "the import does what the preview showed"
    );
    let keys = e
        .q("SELECT CAST(jsonb_object_agg(external->>'key', jsonb_build_array(key, aliases)) AS text) FROM issues WHERE external IS NOT NULL")
        .await;
    println!("keys {keys:#}");
    assert_eq!(keys["DIN-3"], json!(["GC-1", ["DIN-3"]]));
    assert_eq!(
        keys["DIN-4"],
        json!(["DIN-4", []]),
        "stays in the Jira project"
    );
    assert_eq!(
        e.q("SELECT CAST(next_number AS text) FROM projects WHERE key = 'GC'")
            .await,
        json!(1 + done[1]["renamed"].as_u64().unwrap())
    );

    // Old keys still find the task.
    let found = db::pivot::resolve_issue(&e.db, e.ctx, "din-3")
        .await
        .unwrap();
    let by_key = db::pivot::resolve_issue(&e.db, e.ctx, "GC-1")
        .await
        .unwrap();
    assert_eq!(found, by_key);
    let hits = db::pivot::search(&e.db, e.ctx, "DIN-3", None, None, &[], 5)
        .await
        .unwrap();
    assert_eq!(hits["items"][0]["key"], "GC-1");

    // Again: nothing more to rename.
    let before = keys.clone();
    let m = e.start_with(false, store::Mode::Update, &opts).await;
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Done
    );
    let again = e.job(m).await["report"]["rekey"].clone();
    assert!(
        again.as_array().unwrap().iter().all(|p| p["renamed"] == 0),
        "{again}"
    );
    let after = e
        .q("SELECT CAST(jsonb_object_agg(external->>'key', jsonb_build_array(key, aliases)) AS text) FROM issues WHERE external IS NOT NULL")
        .await;
    assert_eq!(after, before);

    // Rename a project on demand: its tasks follow, old keys pile up as aliases.
    let gc = e
        .q("SELECT CAST(to_json(id) AS text) FROM projects WHERE key = 'GC'")
        .await;
    let opts = Options {
        rekey: true,
        keys: [(gc.as_str().unwrap().parse().unwrap(), "PAY".to_string())].into(),
    };
    let m = e.start_with(true, store::Mode::Update, &opts).await;
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Done
    );
    let preview = e.job(m).await["report"]["rekey"].clone();
    let m = e.start_with(false, store::Mode::Update, &opts).await;
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Done
    );
    let done = e.job(m).await["report"]["rekey"].clone();
    assert_eq!(shape(&preview), shape(&done));
    let keys = e
        .q("SELECT CAST(jsonb_object_agg(external->>'key', jsonb_build_array(key, aliases)) AS text) FROM issues WHERE external IS NOT NULL")
        .await;
    assert_eq!(keys["DIN-3"], json!(["PAY-1", ["DIN-3", "GC-1"]]));
    assert_eq!(
        db::pivot::resolve_issue(&e.db, e.ctx, "GC-1")
            .await
            .unwrap(),
        found
    );

    // Start fresh with re-keying lands on the same keys.
    let m = e.start_with(true, store::Mode::Fresh, &opts).await;
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Done
    );
    let preview = e.job(m).await["report"]["rekey"].clone();
    println!("fresh preview {preview:#}");
    let m = e.start_with(false, store::Mode::Fresh, &opts).await;
    assert_eq!(
        run::step(&e.db, &e.svc, m, budget()).await.unwrap(),
        Outcome::Done
    );
    let done = e.job(m).await["report"]["rekey"].clone();
    assert_eq!(shape(&preview), shape(&done));
}

/// A job, connection or sealed token means nothing in another workspace.
#[tokio::test]
async fn jobs_stay_in_their_workspace() {
    let (Some(a), Some(b)) = (env().await, env().await) else {
        return;
    };
    let job = a.start(false).await;
    let before = a.job(job).await;
    // A queue message pairing B's workspace with A's job does nothing.
    let forged = JobMsg {
        ws: b.ctx.ws,
        job: job.job,
    };
    assert_eq!(
        run::step(&b.db, &b.svc, forged, budget()).await.unwrap(),
        Outcome::Skipped
    );
    assert!(store::job(&b.db, b.ctx.ws, job.job).await.is_err());
    assert!(store::reopen(&b.db, b.ctx.ws, job.job).await.is_err());
    assert_eq!(a.job(job).await, before);

    // Forgetting B's connection leaves A's, which B's workspace can't open.
    store::delete_connection(&b.db, b.ctx.ws).await.unwrap();
    assert!(store::connection(&b.db, b.ctx.ws).await.unwrap().is_none());
    let conn = store::connection(&a.db, a.ctx.ws).await.unwrap().unwrap();
    let sealer = a.svc.keys.sealer().await.unwrap();
    assert!(sealer.open(&conn.secret, &a.ctx.ws.to_string()).is_ok());
    assert!(sealer.open(&conn.secret, &b.ctx.ws.to_string()).is_err());

    // The same Jira project imported into both: "start fresh" in one leaves
    // the other's rows alone.
    let count = "SELECT CAST(count(*) AS text) FROM issues WHERE external IS NOT NULL";
    assert_eq!(
        run::step(&a.db, &a.svc, job, budget()).await.unwrap(),
        Outcome::Done
    );
    let imported = a.q(count).await;
    assert!(imported.as_u64().unwrap() > 0);
    let sealed = sealer.seal("token", &b.ctx.ws.to_string()).unwrap();
    store::put_connection(
        &b.db,
        b.ctx.ws,
        b.ctx.me,
        SITE,
        "alice@example.com",
        &sealed,
        &json!({}),
    )
    .await
    .unwrap();
    for _ in 0..2 {
        let m = b.start_mode(false, store::Mode::Fresh).await;
        assert_eq!(
            run::step(&b.db, &b.svc, m, budget()).await.unwrap(),
            Outcome::Done
        );
    }
    assert_eq!(b.q(count).await, imported);
    assert_eq!(a.q(count).await, imported);
}
