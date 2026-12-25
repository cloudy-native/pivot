//! Releases that close milestones, against a stand-in for GitHub.
use super::github::{Env, env};
use super::*;
use ::github::fixtures::release;

const LATER: &str = "2099-01-01T00:00:00Z";
const BEFORE: &str = "2020-01-01T00:00:00Z";

async fn milestone(e: &Env, name: &str) -> String {
    let m = json!({ "projectId": e.project, "name": name });
    let (s, m) = e.c.call("POST", "/api/milestones", Some(m)).await;
    assert_eq!(s, 201, "{m}");
    m["id"].as_str().unwrap().to_owned()
}

fn out(e: &Env, tag: &str, at: &str) {
    e.gh.releases.lock().unwrap().insert(0, release(tag, at));
}

async fn see(e: &Env, id: &str) -> (Value, Value) {
    let (_, snap) = e.c.call("GET", "/api/snapshot", None).await;
    let of = |list: &str, k: &str| {
        let all = snap[list].as_array().unwrap();
        all.iter()
            .filter(|x| x[k] == json!(id))
            .cloned()
            .collect::<Vec<_>>()
    };
    (
        of("milestones", "id")[0].clone(),
        json!(of("artifacts", "milestoneId")),
    )
}

#[tokio::test]
async fn a_release_closes_its_milestone_once() {
    let Some(e) = env().await else { return };
    let one = milestone(&e, "Tank 1.4").await;
    let two = milestone(&e, "1.5").await;
    out(&e, "v1.5.0", BEFORE);
    out(&e, "v1.4.1", LATER);
    e.connect().await;
    for id in [&one, &two] {
        assert_eq!(see(&e, id).await.0["state"], "open");
    }

    out(&e, "v1.4.0", LATER);
    assert!(e.read().await);
    let (m, files) = see(&e, &one).await;
    let url = "https://github.com/me/app/releases/tag/v1.4.0";
    assert_eq!(m["state"], "done");
    assert_eq!(m["release"], json!({ "tag": "v1.4.0", "url": url }));
    assert!(m["closedAt"].is_string());
    assert_eq!(files.as_array().unwrap().len(), 1);
    assert_eq!(
        (&files[0]["kind"], &files[0]["location"]),
        (&json!("release"), &json!(url))
    );
    assert_eq!(files[0]["description"], "", "none of its text");
    assert_eq!(see(&e, &two).await.0["state"], "open", "an old release");
    let (_, h) = e.c.call("GET", "/api/changes", None).await;
    let closed = h["changes"].as_array().unwrap().iter();
    let closed: Vec<_> = closed
        .filter(|c| c["kind"] == "milestone" && c["action"] == "changed")
        .collect();
    assert_eq!(
        (closed.len(), &closed[0]["via"]),
        (1, &json!("github")),
        "{h}"
    );
    assert!(!e.read().await, "nothing new, nothing said");

    // Opened again, it stays open.
    let path = format!("/api/milestones/{one}");
    e.c.call("PATCH", &path, Some(json!({ "state": "open" })))
        .await;
    e.read().await;
    assert_eq!(see(&e, &one).await.0["state"], "open");
}

#[tokio::test]
async fn open_tasks_keep_it_open_and_the_standup_asks() {
    let Some(e) = env().await else { return };
    e.connect().await;
    let one = milestone(&e, "1.4").await;
    let (task, _) = e.task("ready").await;
    let path = format!("/api/issues/{task}");
    e.c.call("PATCH", &path, Some(json!({ "milestoneId": one })))
        .await;
    // Filed by hand already.
    let mine = json!({ "projectId": e.project, "name": "Mine", "kind": "release",
        "location": "https://github.com/me/app/releases/tag/v1.4.0" });
    e.c.call("POST", "/api/artifacts", Some(mine)).await;
    out(&e, "v1.4.0", LATER);
    e.read().await;
    let (m, files) = see(&e, &one).await;
    assert_eq!(
        (&m["state"], &m["release"]["tag"]),
        (&json!("open"), &json!("v1.4.0"))
    );
    assert_eq!(files.as_array().unwrap().len(), 1);
    assert_eq!(files[0]["name"], "Mine");
    let (_, st) = e.c.call("GET", "/api/standup", None).await;
    let r = &st["recommendations"][0];
    assert_eq!(r["recommend"], "close it");
    assert_eq!(r["why"], "v1.4.0 is out with 1 task of 1.4 open");
}

#[tokio::test]
async fn a_release_that_fits_two_closes_neither() {
    let Some(e) = env().await else { return };
    e.connect().await;
    let one = milestone(&e, "1.4").await;
    let two = milestone(&e, "Launch 1.4").await;
    out(&e, "v1.4.0", LATER);
    e.read().await;
    for id in [&one, &two] {
        let m = see(&e, id).await.0;
        assert_eq!((&m["state"], m.get("release")), (&json!("open"), None));
    }
    // Nothing is asked about releases once no milestone is open.
    for id in [&one, &two] {
        let path = format!("/api/milestones/{id}");
        e.c.call("PATCH", &path, Some(json!({ "state": "done" })))
            .await;
    }
    e.gh.take();
    e.read().await;
    assert!(!e.gh.take().iter().any(|p| p.contains("releases")));
}
