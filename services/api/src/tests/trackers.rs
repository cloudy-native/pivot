//! Importing issues from GitHub and Linear, against a stand-in for both.
use super::*;
use ::trackers::{Client as Trackers, fixtures::Fake};

const PATH: &str = "/api/import/issues";

async fn env() -> Option<(Client, Fake)> {
    env_on(false).await
}

async fn env_on(free: bool) -> Option<(Client, Fake)> {
    let mut c = signed_in_empty().await?;
    let fake = Fake::default();
    c.app = router(App {
        db: Db(Arc::new(Pg::new(&std::env::var("PIVOT_TEST_PG").unwrap()))),
        url: URL.into(),
        import: None,
        live: None,
        push: None,
        github: None,
        trackers: Some(Arc::new(Trackers::new(fake.clone()))),
        ctx_cache: Default::default(),
        free,
    });
    Some((c, fake))
}

fn issue(n: i64, over: Value) -> Value {
    let mut v = json!({ "id": 9000 + n, "number": n, "title": format!("Issue {n}"), "body": "Some *text*",
        "html_url": format!("https://github.com/me/app/issues/{n}"), "state": "open", "state_reason": null,
        "author_association": "OWNER", "labels": [], "created_at": "2026-01-02T03:04:05Z", "updated_at": "2026-02-02T03:04:05Z" });
    for (k, x) in over.as_object().unwrap() {
        v[k] = x.clone();
    }
    v
}

fn by_key<'a>(snapshot: &'a Value, key: &str) -> &'a Value {
    let all = snapshot["issues"].as_array().unwrap();
    all.iter()
        .find(|i| i["key"] == key)
        .unwrap_or_else(|| panic!("no {key}"))
}

#[tokio::test]
async fn github_issues_become_tasks_once() {
    let Some((c, gh)) = env().await else { return };
    let repo = json!({ "id": 77, "name": "app", "full_name": "me/app" });
    gh.on("/repos/me/app", 200, repo);
    let mut first = vec![
        issue(
            1,
            json!({ "labels": [{ "name": "Bug" }, { "name": "ui" }] }),
        ),
        issue(2, json!({ "pull_request": { "url": "x" } })),
        issue(3, json!({ "state": "closed", "state_reason": "completed" })),
        issue(
            4,
            json!({ "state": "closed", "state_reason": "not_planned", "title": " ", "body": null }),
        ),
        issue(
            5,
            json!({ "author_association": "NONE", "body": "nul \0 here" }),
        ),
    ];
    first.extend((6..=100).map(|n| issue(n, json!({}))));
    gh.on("/issues?", 200, json!(first));
    gh.on("&page=2", 200, json!([issue(101, json!({}))]));

    let ask = json!({ "tracker": "github", "from": "https://github.com/me/app", "closed": true, "token": "ghp_x" });
    let (s, r) = c.call("POST", PATH, Some(ask.clone())).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!(
        (&r["found"], &r["added"], &r["next"]),
        (&json!(99), &json!(99), &json!("2"))
    );
    assert_eq!(r["project"]["key"], "APP");
    assert_eq!(r["project"]["name"], "app");
    let mut second = ask.clone();
    second["after"] = r["next"].clone();
    let (_, r) = c.call("POST", PATH, Some(second)).await;
    assert_eq!((&r["added"], &r["next"]), (&json!(1), &Value::Null));

    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let one = by_key(&snap, "APP-1");
    assert_eq!(one["type"], "bug");
    assert_eq!(one["summary"], "Issue 1");
    assert_eq!(one["description"], "Some *text*");
    assert_eq!(one["labels"], json!(["Bug", "ui"]));
    assert_eq!(one["status"], "ready");
    assert_eq!(one["external"]["source"], "github");
    assert_eq!(one["external"]["url"], "https://github.com/me/app/issues/1");
    assert_eq!(by_key(&snap, "APP-3")["status"], "done");
    assert_eq!(by_key(&snap, "APP-4")["status"], "dropped");
    assert_eq!(by_key(&snap, "APP-4")["summary"], "Untitled");
    // A stranger's issue isn't Ready for an agent.
    assert_eq!(by_key(&snap, "APP-5")["status"], "later");

    // The history has the import, not a line per task.
    let (_, h) = c.call("GET", "/api/changes", None).await;
    let titles = h.to_string();
    assert!(
        titles.contains("99 issues from GitHub (me/app)"),
        "{titles}"
    );
    assert!(!titles.contains("Issue 50"), "{titles}");

    // A task made here takes the next number, and a new issue with that number still comes in.
    let mine = json!({ "projectId": r["project"]["id"], "summary": "Mine" });
    let (_, mine) = c.call("POST", "/api/issues", Some(mine)).await;
    assert_eq!(mine["key"], "APP-102");
    let (_, _) = c
        .call(
            "PATCH",
            &format!("/api/issues/{}", one["id"].as_str().unwrap()),
            Some(json!({ "status": "doing", "summary": "Renamed" })),
        )
        .await;
    gh.on(
        "&page=2",
        200,
        json!([issue(101, json!({})), issue(102, json!({}))]),
    );
    let mut total = 0;
    for after in [Value::Null, json!("2")] {
        let mut again = ask.clone();
        again["after"] = after;
        let (s, r) = c.call("POST", PATH, Some(again)).await;
        assert_eq!(s, 200, "{r}");
        total += r["added"].as_i64().unwrap();
    }
    assert_eq!(total, 1, "only the new one");
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(snap["issues"].as_array().unwrap().len(), 102);
    assert_eq!(by_key(&snap, "APP-103")["summary"], "Issue 102");
    assert_eq!(by_key(&snap, "APP-102")["summary"], "Mine");
    let one = by_key(&snap, "APP-1");
    assert_eq!(
        (&one["status"], &one["summary"]),
        (&json!("doing"), &json!("Renamed")),
        "left alone"
    );
    assert!(gh.sent().iter().all(|(_, t)| t == "ghp_x"));
}

#[tokio::test]
async fn linear_issues_become_tasks_once() {
    let Some((c, linear)) = env().await else {
        return;
    };
    let team = json!({ "id": "team-1", "key": "ENG", "name": "Engineering" });
    linear.on(
        "teams(first",
        200,
        json!({ "data": { "teams": { "nodes": [team] } } }),
    );
    let (s, teams) = c
        .call(
            "POST",
            "/api/import/linear/teams",
            Some(json!({ "token": "lin_api_x" })),
        )
        .await;
    assert_eq!((s, &teams), (StatusCode::OK, &json!([team])));

    let node = |n: i64, state: &str, priority: i64| {
        json!({ "id": format!("l-{n}"), "identifier": format!("ENG-{n}"),
        "url": format!("https://linear.app/me/issue/ENG-{n}"), "title": format!("Linear {n}"), "description": "Text",
        "priority": priority, "createdAt": "2026-01-02T03:04:05.000Z", "updatedAt": "2026-01-02T03:04:05.000Z",
        "state": { "type": state }, "team": team, "labels": { "nodes": [{ "name": "api" }] } })
    };
    let page = |nodes: Value, next: Option<&str>| {
        json!({ "data": { "issues": { "nodes": nodes,
        "pageInfo": { "hasNextPage": next.is_some(), "endCursor": next } } } })
    };
    let one = json!([
        node(7, "started", 1),
        node(6, "backlog", 0),
        node(5, "unstarted", 4)
    ]);
    linear.on("issues(filter", 200, page(one, Some("cur-1")));
    linear.on(
        "\"after\":\"cur-1\"",
        200,
        page(
            json!([
                node(4, "completed", 2),
                node(3, "canceled", 3),
                node(2, "triage", 0)
            ]),
            None,
        ),
    );

    let import = async || {
        let mut ask =
            json!({ "tracker": "linear", "from": "team-1", "closed": true, "token": "lin_api_x" });
        let mut added = 0;
        loop {
            let (s, r) = c.call("POST", PATH, Some(ask.clone())).await;
            assert_eq!(s, 200, "{r}");
            assert_eq!(r["project"]["key"], "ENG");
            added += r["added"].as_i64().unwrap();
            if r["next"].is_null() {
                return added;
            }
            ask["after"] = r["next"].clone();
        }
    };
    assert_eq!(import().await, 6);
    assert_eq!(import().await, 0, "again adds nothing");
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    for (key, status, priority) in [
        ("ENG-7", "doing", "highest"),
        ("ENG-6", "later", "medium"),
        ("ENG-5", "ready", "low"),
        ("ENG-4", "done", "high"),
        ("ENG-3", "dropped", "medium"),
        ("ENG-2", "later", "medium"),
    ] {
        let i = by_key(&snap, key);
        assert_eq!(
            (&i["status"], &i["priority"]),
            (&json!(status), &json!(priority)),
            "{key}"
        );
        assert_eq!(i["labels"], json!(["api"]));
        assert_eq!(i["description"], "Text");
        assert_eq!(i["external"]["source"], "linear");
    }
    assert!(linear.sent().iter().all(|(q, _)| {
        q.starts_with("{\"query\":\"query")
            || serde_json::from_str::<Value>(q).unwrap()["query"]
                .as_str()
                .unwrap()
                .starts_with("query")
    }));
}

#[tokio::test]
async fn what_goes_wrong_is_said_and_nothing_is_made() {
    let Some((c, fake)) = env().await else { return };
    let github = json!({ "tracker": "github", "from": "me/secret" });
    let said = async |body: &Value| {
        let (s, r) = c.call("POST", PATH, Some(body.clone())).await;
        assert_eq!(s, 400, "{r}");
        r.to_string()
    };
    assert!(said(&github).await.contains("add a token"));
    let mut with = github.clone();
    with["token"] = json!("ghp_x");
    assert!(said(&with).await.contains("Issues: read"));
    fake.on("/repos/me/secret", 401, json!({}));
    assert!(said(&with).await.contains("didn't accept"));
    fake.on("/repos/me/secret", 429, json!({}));
    assert!(said(&with).await.contains("limit"));
    let n = fake.sent().len();
    assert!(
        said(&json!({ "tracker": "github", "from": "me/../x" }))
            .await
            .contains("owner/name")
    );
    with["token"] = json!("a b\r\nX: y");
    assert!(said(&with).await.contains("isn't a token"));
    assert_eq!(fake.sent().len(), n, "nothing sent");
    let linear = json!({ "tracker": "linear", "from": "t", "token": "x" });
    fake.on(
        "issues(filter",
        401,
        json!({ "errors": [{ "extensions": { "code": "AUTHENTICATION_ERROR" } }] }),
    );
    assert!(said(&linear).await.contains("didn't accept that key"));

    // An empty repository leaves no project.
    fake.on(
        "/repos/me/empty",
        200,
        json!({ "id": 5, "name": "empty", "full_name": "me/empty" }),
    );
    fake.on("/repos/me/empty/issues", 200, json!([]));
    let (s, r) = c
        .call(
            "POST",
            PATH,
            Some(json!({ "tracker": "github", "from": "me/empty" })),
        )
        .await;
    assert_eq!(
        (s, &r["project"], &r["found"]),
        (StatusCode::OK, &Value::Null, &json!(0))
    );
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(snap["projects"], json!([]));
}

#[tokio::test]
async fn an_import_keeps_to_a_free_workspaces_quotas() {
    let Some((c, gh)) = env_on(true).await else {
        return;
    };
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let db = Db(Arc::new(Pg::new(&std::env::var("PIVOT_TEST_PG").unwrap())));
    db.query(
        "UPDATE workspaces SET plan = 'free' WHERE id = (SELECT workspace_id FROM members WHERE id = CAST(:me AS uuid))",
        &[("me", snap["me"].as_str().map(str::to_owned))],
    )
    .await
    .unwrap();
    let repo = json!({ "id": 77, "name": "app", "full_name": "me/app" });
    gh.on("/repos/me/app", 200, repo);
    let page = |p: i64| {
        json!(
            (1..=100)
                .map(|n| issue(p * 100 + n, json!({})))
                .collect::<Vec<_>>()
        )
    };
    gh.on("/issues?", 200, page(0));
    for p in 2..=4 {
        gh.on(&format!("&page={p}"), 200, page(p - 1));
    }
    for after in [None, Some("2"), Some("3")] {
        let ask = json!({ "tracker": "github", "from": "me/app", "after": after });
        let (s, r) = c.call("POST", PATH, Some(ask)).await;
        assert_eq!((s, &r["added"]), (StatusCode::OK, &json!(100)), "{r}");
    }
    let ask = json!({ "tracker": "github", "from": "me/app", "after": "4" });
    let (s, r) = c.call("POST", PATH, Some(ask)).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{r}");
    assert!(r.to_string().contains("allows 300 tasks"), "{r}");
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(snap["issues"].as_array().unwrap().len(), 300);
}
