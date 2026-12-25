//! Builds a task waits for, against a stand-in for GitHub.
use super::github::{Env, env};
use super::*;
use ::github::fixtures::run;

/// Runs of the stand-in end long after any task was made, unless a test says otherwise.
const LATER: &str = "2099-01-01T00:00:00Z";

fn put(e: &Env, id: u64, status: &str, conclusion: Value, change: impl Fn(&mut Value)) {
    let mut r = run(id, status, conclusion);
    r["updated_at"] = json!(LATER);
    change(&mut r);
    e.gh.runs.lock().unwrap().insert(id, r);
}

async fn wait(e: &Env, task: &str, ask: Value) -> (StatusCode, Value) {
    let path = format!("/api/issues/{task}/builds");
    e.c.call("POST", &path, Some(ask)).await
}

fn on(name: &str) -> Value {
    json!({ "workflow": "release.yml", "ref": name })
}

async fn next(e: &Env) -> Value {
    let db = Db(Arc::new(Pg::new(&std::env::var("PIVOT_TEST_PG").unwrap())));
    let (_, snap) = e.c.call("GET", "/api/snapshot", None).await;
    let ws = a_workspace_of(&db, &e.project).await;
    let ctx = repo::Ctx {
        ws,
        me: snap["me"].as_str().unwrap().parse().unwrap(),
        agent: None,
    };
    db::pivot::whats_next(&db, ctx, None, 10).await.unwrap()
}

async fn a_workspace_of(db: &Db, project: &str) -> Uuid {
    let id = [("id", Some(project.to_owned()))];
    let sql = "SELECT CAST(workspace_id AS text) FROM projects WHERE id = CAST(:id AS uuid)";
    db.query(sql, &id).await.unwrap().unwrap().parse().unwrap()
}

#[tokio::test]
async fn a_task_waits_until_the_build_passes() {
    let Some(e) = env().await else { return };
    let (one, _) = e.task("ready").await;
    let (s, r) = wait(&e, &one, on("v1.0.0")).await;
    assert_eq!(s, 400, "{r}");
    assert!(r["message"].as_str().unwrap().contains("Connect GitHub"));
    e.connect().await;

    // One that ended before anyone waited doesn't count.
    put(&e, 1, "completed", json!("success"), |r| {
        r["updated_at"] = json!("2020-01-01T00:00:00Z")
    });
    let (s, b) = wait(&e, &one, on("v1.0.0")).await;
    assert_eq!(s, 201, "{b}");
    assert_eq!(b["name"], "release.yml on v1.0.0");
    assert_eq!(b["state"], "waiting");
    assert_eq!(b["repository"], "me/app");
    assert_eq!(
        b["url"],
        "https://github.com/me/app/actions/workflows/release.yml"
    );
    let n = next(&e).await;
    assert_eq!((&n["items"], &n["blocked"]), (&json!([]), &json!(1)));
    let (_, snap) = e.c.call("GET", "/api/snapshot", None).await;
    assert_eq!(snap["builds"][0]["issueId"], json!(one));

    put(&e, 2, "in_progress", Value::Null, |_| {});
    assert!(e.read().await);
    assert_eq!(e.get(&one).await["builds"][0]["state"], "running");
    assert!(!e.read().await, "nothing new, nothing said");
    // A stranger's run of the same name.
    put(&e, 3, "completed", json!("success"), |r| {
        r["head_repository"]["id"] = json!(2)
    });
    assert!(!e.read().await);

    put(&e, 2, "completed", json!("success"), |_| {});
    e.read().await;
    let t = e.get(&one).await;
    assert_eq!(t["builds"][0]["state"], "passed");
    assert_eq!(t["status"], "ready");
    let (_, snap) = e.c.call("GET", "/api/snapshot", None).await;
    assert_eq!(snap["builds"][0]["state"], "passed", "the row draws it");
    let made = &t["artifacts"];
    assert_eq!(made.as_array().unwrap().len(), 1, "{made}");
    assert_eq!(made[0]["name"], "app.dmg");
    assert_eq!(made[0]["kind"], "build");
    assert_eq!(
        made[0]["location"],
        "https://github.com/me/app/actions/runs/2/artifacts/5"
    );
    assert!(
        made[0]["expiresAt"]
            .as_str()
            .unwrap()
            .starts_with("2099-03")
    );
    let n = next(&e).await;
    assert_eq!(n["blocked"], 0);
    assert_eq!(n["items"].as_array().unwrap().len(), 1);

    // Passed is passed: nothing more is asked, whatever runs next.
    put(&e, 4, "completed", json!("failure"), |_| {});
    e.gh.take();
    assert!(!e.read().await);
    assert!(!e.gh.take().iter().any(|p| p.contains("/actions/")));
    // Unless it is asked for again.
    let (_, b) = wait(&e, &one, on("v1.0.0")).await;
    assert_eq!(b["state"], "failed", "{b}");
    assert_eq!(e.get(&one).await["builds"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_failure_needs_you_once_and_running_again_takes_it_back() {
    let Some(e) = env().await else { return };
    e.connect().await;
    let (one, _) = e.task("doing").await;
    let (later, _) = e.task("later").await;
    let (gone, _) = e.task("ready").await;
    put(&e, 7, "completed", json!("failure"), |_| {});
    let url = json!({ "workflow": "https://github.com/me/app/actions/runs/7" });
    for t in [&one, &later, &gone] {
        let (_, b) = wait(&e, t, url.clone()).await;
        assert_eq!(
            (&b["state"], &b["job"]),
            (&json!("failed"), &json!("build-mac"))
        );
    }
    let t = e.get(&one).await;
    assert_eq!(t["status"], "needs_you");
    assert_eq!(t["needsWhere"], "GitHub");
    let step = t["needsStep"].as_str().unwrap();
    assert!(step.starts_with("run 7 failed at build-mac."), "{step}");
    assert!(step.ends_with("https://github.com/me/app/actions/runs/7"));
    assert_eq!(e.get(&later).await["status"], "later");

    // Sent back by hand, it isn't moved again for the same failure.
    let path = format!("/api/issues/{gone}");
    let ready = json!({ "status": "ready" });
    e.c.call("PATCH", &path, Some(ready)).await;
    assert!(!e.read().await);
    assert_eq!(e.get(&gone).await["status"], "ready");

    // Run again: back to Doing. And failed again: once more.
    let again = |n: u64, status: &str, c: Value| {
        put(&e, 7, status, c, |r| r["run_attempt"] = json!(n));
    };
    again(2, "in_progress", Value::Null);
    e.read().await;
    let t = e.get(&one).await;
    assert_eq!(
        (&t["status"], &t["needsStep"]),
        (&json!("doing"), &json!(""))
    );
    again(2, "completed", json!("cancelled"));
    e.read().await;
    let t = e.get(&one).await;
    assert_eq!(t["status"], "needs_you");
    assert!(t["needsStep"].as_str().unwrap().contains("was cancelled"));
    // Two tries between two reads: the new one is told, and the way back stays.
    again(3, "completed", json!("failure"));
    e.read().await;
    assert_eq!(e.get(&one).await["status"], "needs_you");
    again(4, "completed", json!("success"));
    e.read().await;
    assert_eq!(e.get(&one).await["status"], "doing");

    let (_, h) =
        e.c.call("GET", &format!("/api/changes?issue={one}"), None)
            .await;
    let ends: Vec<&Value> = h["changes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["kind"] == "build" && c["action"] == "changed")
        .collect();
    assert_eq!(ends[0]["fields"][0]["to"], "passed", "{h}");
    assert_eq!(ends[0]["title"], "run 7 in me/app");
    assert_eq!(ends[0]["via"], "github");
}

#[tokio::test]
async fn a_step_of_someone_elses_is_left_alone() {
    let Some(e) = env().await else { return };
    e.connect().await;
    let (one, _) = e.task("ready").await;
    put(&e, 7, "completed", json!("failure"), |_| {});
    let (_, b) = wait(&e, &one, on("v1.0.0")).await;
    let path = format!("/api/issues/{one}");
    let step = json!({ "status": "needs_you", "needsWhere": "Decide", "needsStep": "Which one?" });
    e.c.call("PATCH", &path, Some(step)).await;
    put(&e, 8, "in_progress", Value::Null, |_| {});
    e.read().await;
    let t = e.get(&one).await;
    assert_eq!(t["needsStep"], "Which one?");
    assert_eq!(t["builds"][0]["state"], "running");

    // Removing a build that asked for something takes the ask with it.
    let (two, _) = e.task("doing").await;
    put(&e, 8, "completed", json!("failure"), |_| {});
    let (_, b2) = wait(&e, &two, on("v1.0.0")).await;
    assert_eq!(e.get(&two).await["status"], "needs_you");
    let of = |t: &str, b: &Value| format!("/api/issues/{t}/builds/{}", b["id"].as_str().unwrap());
    let (s, _) = e.c.call("DELETE", &of(&two, &b), None).await;
    assert_eq!(s, 404, "another task's");
    let (s, _) = e.c.call("DELETE", &of(&two, &b2), None).await;
    assert_eq!(s, 204);
    let t = e.get(&two).await;
    assert_eq!((&t["status"], &t["builds"]), (&json!("doing"), &json!([])));
}

#[tokio::test]
async fn only_awaited_runs_wake_anyone() {
    let Some(e) = env().await else { return };
    let hook = e.connect().await;
    let said = |repo: &str, head: u64| {
        json!({ "action": "completed", "repository": { "full_name": repo },
            "workflow_run": { "head_repository": { "id": head }, "repository": { "id": 1 } } })
    };
    let news = async || {
        let r = Some(json!({ "when": "news" }));
        e.gh.take();
        e.c.call("POST", "/api/github/refresh", r).await;
        !e.gh.take().is_empty()
    };
    let send = async |b: Value| e.hook(&hook, "workflow_run", &b, "hook-secret").await;
    assert_eq!(send(said("Me/App", 1)).await, 204);
    assert!(!news().await, "nothing waits for a build");

    let (one, _) = e.task("ready").await;
    put(&e, 7, "in_progress", Value::Null, |_| {});
    let (_, b) = wait(&e, &one, on("v1.0.0")).await;
    assert_eq!(b["state"], "running");
    for (repo, head) in [("me/other", 1), ("Me/App", 2)] {
        send(said(repo, head)).await;
        assert!(!news().await, "{repo} {head}");
    }
    put(&e, 7, "completed", json!("success"), |_| {});
    send(said("Me/App", 1)).await;
    assert!(news().await);
    assert_eq!(e.get(&one).await["builds"][0]["state"], "passed");
    // Now none is awaited, once that has been noticed.
    e.read().await;
    send(said("Me/App", 1)).await;
    assert!(!news().await);
}

#[tokio::test]
async fn builds_follow_a_rename_a_delete_and_a_disconnect() {
    let Some(e) = env().await else { return };
    e.connect().await;
    let (one, _) = e.task("ready").await;
    put(&e, 7, "in_progress", Value::Null, |_| {});
    let sha = json!({ "workflow": "release.yml", "ref": "a".repeat(40) });
    let (_, b) = wait(&e, &one, sha).await;
    assert_eq!(b["name"], "release.yml on aaaaaaa");
    let lost = json!({ "workflow": "nope.yml", "ref": "main" });
    assert_eq!(wait(&e, &one, lost).await.1["state"], "unseen");

    *e.gh.renamed.lock().unwrap() = Some("Me/New".into());
    e.read().await;
    assert_eq!(e.get(&one).await["builds"][0]["repository"], "me/new");
    assert_eq!(e.get(&one).await["builds"][0]["state"], "running");

    // Deleted and brought back, it still waits.
    let before = e.get(&one).await;
    let path = format!("/api/issues/{one}");
    let (_, snap) = e.c.call("GET", "/api/snapshot", None).await;
    let plain = by_key(&snap["issues"], before["key"].as_str().unwrap()).clone();
    e.c.call("DELETE", &path, None).await;
    let (s, r) = e.c.call("PUT", &path, Some(plain)).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!(e.get(&one).await["builds"], before["builds"]);

    e.c.call("DELETE", "/api/github", None).await;
    assert_eq!(e.get(&one).await["builds"][0]["state"], "unseen");
}

#[tokio::test]
async fn agents_wait_for_builds_too() {
    let Some(e) = env().await else { return };
    e.connect().await;
    let (_, key) = e.task("doing").await;
    let (_, t) =
        e.c.call("POST", "/api/tokens", Some(json!({ "name": "a" })))
            .await;
    let token = t["token"].as_str().unwrap().to_owned();
    let sid = session(&e.c, &token, "agent").await;
    // A run anyone can set off, with a name anyone can write.
    put(&e, 7, "completed", json!("failure"), |r| {
        r["event"] = json!("issues")
    });
    let mut ask = json!({ "task": key, "workflow": "release.yml", "ref": "v1.0.0" });
    let (failed, b) = tool(&e.c.app, &token, &sid, "wait_for_build", ask.clone()).await;
    assert!(!failed, "{b}");
    assert_eq!((&b["state"], &b["job"]), (&json!("failed"), &json!("")));
    let (_, t) = tool(&e.c.app, &token, &sid, "get", json!({ "task": key })).await;
    assert_eq!(t["status"], "needs_you");
    assert_eq!(t["builds"][0]["name"], "release.yml on v1.0.0");
    ask["remove"] = json!(true);
    let (failed, _) = tool(&e.c.app, &token, &sid, "wait_for_build", ask.clone()).await;
    assert!(!failed);
    let (failed, _) = tool(&e.c.app, &token, &sid, "wait_for_build", ask).await;
    assert!(failed, "it doesn't wait for that any more");
    let (_, c) = tool(&e.c.app, &token, &sid, "changes", json!({})).await;
    let said = c.to_string();
    assert!(
        said.contains("failed release.yml on v1.0.0 in me/app"),
        "{c}"
    );
}

#[tokio::test]
async fn a_repository_under_two_names_is_one() {
    let Some(e) = env().await else { return };
    let place = async |location: &str| {
        let p = json!({ "projectId": e.project, "kind": "git", "location": location });
        let (s, p) = e.c.call("POST", "/api/places", Some(p)).await;
        assert_eq!(s, 201, "{p}");
        p
    };
    assert_eq!(place("git@github.com:Me/New.git").await["repo"], "me/new");
    assert_eq!(place("https://github.com/me/new/").await["repo"], "me/new");
    assert_eq!(place("https://gitlab.com/me/x").await.get("repo"), None);
    e.connect().await;
    let (one, _) = e.task("ready").await;
    let (s, r) = wait(&e, &one, on("v1.0.0")).await;
    assert_eq!(s, 400);
    let said = r["message"].as_str().unwrap();
    assert!(said.contains("me/app or me/new"), "{said}");

    e.gh.pulls
        .lock()
        .unwrap()
        .insert(1, ::github::fixtures::pull(1, "x", "x"));
    *e.gh.renamed.lock().unwrap() = Some("Me/New".into());
    e.read().await;
    let (s, b) = wait(&e, &one, on("v1.0.0")).await;
    assert_eq!(
        (s.as_u16(), &b["repository"]),
        (201, &json!("me/new")),
        "{b}"
    );
}
