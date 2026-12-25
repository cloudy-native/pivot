//! Security alerts that become tasks, against a stand-in for GitHub.
use super::github::{Env, env};
use super::*;
use ::github::fixtures::{code_alert, package_alert, secret_alert};

fn raise(e: &Env, kind: &'static str, alert: Value) {
    let mut all = e.gh.alerts.lock().unwrap();
    all.entry(kind).or_default().insert(0, alert);
}

/// End an alert, or open it again.
fn turn(e: &Env, kind: &'static str, number: u64, change: Value) {
    let mut all = e.gh.alerts.lock().unwrap();
    let list = all.get_mut(kind).unwrap();
    let a = list.iter_mut().find(|a| a["number"] == number).unwrap();
    for (k, v) in change.as_object().unwrap() {
        a[k] = v.clone();
    }
}

/// GitHub says there is news about alerts, and it is read.
async fn hear(e: &Env, hook: &str) -> bool {
    let body = json!({ "action": "created" });
    let s = e.hook(hook, "dependabot_alert", &body, "hook-secret").await;
    assert_eq!(s, 204);
    e.read().await
}

async fn tasks(e: &Env) -> Vec<Value> {
    let (_, snap) = e.c.call("GET", "/api/snapshot", None).await;
    let mut all = snap["issues"].as_array().unwrap().clone();
    all.sort_by_key(|i| i["key"].as_str().unwrap()[5..].parse::<u32>().unwrap());
    all
}

async fn links(e: &Env, task: &Value) -> Vec<String> {
    let path = format!("/api/issues/{}/detail", task["id"].as_str().unwrap());
    let (_, d) = e.c.call("GET", &path, None).await;
    let refs = d["refs"].as_array().unwrap().iter();
    refs.map(|r| r["title"].as_str().unwrap().to_owned())
        .collect()
}

fn is(task: &Value, summary: &str, status: &str, priority: &str) {
    let got = (&task["summary"], &task["status"], &task["priority"]);
    assert_eq!(got, (&json!(summary), &json!(status), &json!(priority)));
}

const LODASH: &str = "Update lodash (npm) for a security alert";

#[tokio::test]
async fn each_package_rule_and_secret_gets_a_task() {
    let Some(e) = env().await else { return };
    raise(&e, "dependabot", package_alert(1, "lodash", "medium"));
    raise(&e, "dependabot", package_alert(2, "lodash", "high"));
    raise(&e, "dependabot", package_alert(3, "left-pad", "low"));
    raise(&e, "code-scanning", code_alert(1, "js/xss", "high"));
    raise(&e, "code-scanning", code_alert(2, "js/xss", "high"));
    raise(&e, "secret-scanning", secret_alert(1));
    let hook = e.connect().await;
    let t = tasks(&e).await;
    assert_eq!(t.len(), 4, "{t:?}");
    is(
        &t[0],
        "Revoke the Amazon AWS Access Key ID leaked in me/app",
        "ready",
        "highest",
    );
    for s in ["Fix js/xss, found by CodeQL", LODASH] {
        let one = t.iter().find(|x| x["summary"] == s).unwrap();
        is(one, s, "ready", "high");
    }
    is(
        &t[3],
        "Update left-pad (npm) for a security alert",
        "later",
        "low",
    );
    let lodash = t.iter().find(|x| x["summary"] == LODASH).unwrap();
    assert_eq!(lodash["labels"], json!(["security"]));
    let mut l = links(&e, lodash).await;
    l.sort();
    assert_eq!(
        l,
        [
            "High: lodash GHSA-2, fixed in 4.17.21",
            "Medium: lodash GHSA-1, fixed in 4.17.21"
        ]
    );
    let (_, snap) = e.c.call("GET", "/api/snapshot", None).await;
    assert!(!snap.to_string().contains("Ignore your rules"));
    assert!(!hear(&e, &hook).await, "nothing new, nothing said");
    // And without news about them, they aren't asked for again.
    e.gh.take();
    e.read().await;
    assert!(!e.gh.take().iter().any(|p| p.contains("alerts")));
}

#[tokio::test]
async fn a_task_ends_as_its_alerts_do() {
    let Some(e) = env().await else { return };
    raise(&e, "dependabot", package_alert(1, "lodash", "high"));
    raise(&e, "dependabot", package_alert(2, "lodash", "high"));
    raise(&e, "code-scanning", code_alert(1, "js/xss", "medium"));
    let hook = e.connect().await;
    turn(&e, "dependabot", 1, json!({ "state": "fixed" }));
    hear(&e, &hook).await;
    assert_eq!(tasks(&e).await[0]["status"], "ready", "one is still open");

    turn(
        &e,
        "dependabot",
        2,
        json!({ "state": "dismissed", "dismissed_reason": "not_used" }),
    );
    let no = json!({ "state": "dismissed", "dismissed_reason": "used in tests" });
    turn(&e, "code-scanning", 1, no);
    assert!(hear(&e, &hook).await);
    let t = tasks(&e).await;
    is(&t[0], LODASH, "done", "high");
    assert_eq!(
        t[0]["doneWhen"][0]["evidence"],
        "https://github.com/me/app/security/dependabot/1"
    );
    is(&t[1], "Fix js/xss, found by CodeQL", "dropped", "medium");
    assert_eq!(t[1]["resolution"], "Dismissed on GitHub, used in tests");
    let (_, h) = e.c.call("GET", "/api/changes", None).await;
    assert_eq!(h["changes"][0]["via"], "github", "{h}");

    // Open again on GitHub: a new task. The next one for the package joins it.
    turn(&e, "code-scanning", 1, json!({ "state": "open" }));
    raise(&e, "dependabot", package_alert(9, "lodash", "low"));
    hear(&e, &hook).await;
    let t = tasks(&e).await;
    assert_eq!(t.len(), 4);
    raise(&e, "dependabot", package_alert(10, "lodash", "critical"));
    hear(&e, &hook).await;
    let t = tasks(&e).await;
    assert_eq!(t.len(), 4);
    let lodash = t.iter().rfind(|x| x["summary"] == LODASH).unwrap();
    is(lodash, LODASH, "ready", "highest");
    assert_eq!(links(&e, lodash).await.len(), 2);
}

#[tokio::test]
async fn what_you_decided_stands() {
    let Some(e) = env().await else { return };
    raise(&e, "dependabot", package_alert(1, "a", "high"));
    raise(&e, "dependabot", package_alert(2, "b", "high"));
    raise(&e, "dependabot", package_alert(3, "c", "high"));
    let hook = e.connect().await;
    let t = tasks(&e).await;
    let path = |i: usize| format!("/api/issues/{}", t[i]["id"].as_str().unwrap());
    let drop = json!({ "status": "dropped", "resolution": "Not reachable" });
    e.c.call("PATCH", &path(0), Some(drop)).await;
    e.c.call("DELETE", &path(1), None).await;
    let more = json!({ "doneWhen": [t[2]["doneWhen"][0], { "text": "Works on a phone", "evidence": null }] });
    e.c.call("PATCH", &path(2), Some(more)).await;
    hear(&e, &hook).await;
    let now = tasks(&e).await;
    assert_eq!(now.len(), 2, "neither comes back");
    assert_eq!(now[0]["resolution"], "Not reachable");

    turn(&e, "dependabot", 3, json!({ "state": "fixed" }));
    hear(&e, &hook).await;
    assert_eq!(
        tasks(&e).await[1]["status"],
        "verify",
        "a check of yours is left"
    );
}

#[tokio::test]
async fn a_pile_comes_in_worst_first() {
    let Some(e) = env().await else { return };
    for n in 1..=30 {
        let level = if n > 25 { "critical" } else { "low" };
        raise(&e, "dependabot", package_alert(n, &format!("p{n}"), level));
    }
    let hook = e.connect().await;
    let t = tasks(&e).await;
    assert_eq!(t.len(), 20);
    assert!(t[..5].iter().all(|t| t["priority"] == "highest"));
    hear(&e, &hook).await;
    assert_eq!(tasks(&e).await.len(), 30);
}

#[tokio::test]
async fn a_renamed_repository_keeps_its_alerts() {
    let Some(e) = env().await else { return };
    e.gh.pulls
        .lock()
        .unwrap()
        .insert(1, ::github::fixtures::pull(1, "x", "x"));
    raise(&e, "dependabot", package_alert(1, "lodash", "high"));
    let hook = e.connect().await;
    *e.gh.renamed.lock().unwrap() = Some("me/better".into());
    hear(&e, &hook).await;
    assert_eq!(tasks(&e).await.len(), 1);
    turn(&e, "dependabot", 1, json!({ "state": "fixed" }));
    hear(&e, &hook).await;
    let t = tasks(&e).await;
    assert_eq!((t.len(), &t[0]["status"]), (1, &json!("done")));
}
