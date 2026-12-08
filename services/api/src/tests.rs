//! Router tests. The database tests run against a local Postgres with
//! pgvector when `RELAY_TEST_PG` is set (CI sets it), e.g.
//! `RELAY_TEST_PG=postgres://postgres@localhost:54329/relay cargo test`.
use super::*;
use axum::{body::Body, http::Request};
use db::pg::Pg;
use http_body_util::BodyExt;
use lambda_http::aws_lambda_events::apigw::{
    ApiGatewayRequestAuthorizer, ApiGatewayRequestAuthorizerJwtDescription,
    ApiGatewayV2httpRequestContext,
};
use tower::ServiceExt;

fn app(url: &str) -> Router {
    router(App {
        db: Db(Arc::new(Pg::new(url))),
        import: None,
        ctx_cache: Default::default(),
    })
}

fn ctx_for(sub: &str, email: &str) -> RequestContext {
    let mut jwt = ApiGatewayRequestAuthorizerJwtDescription::default();
    jwt.claims = HashMap::from([("sub".into(), sub.into()), ("email".into(), email.into())]);
    let mut auth = ApiGatewayRequestAuthorizer::default();
    auth.jwt = Some(jwt);
    let mut rc = ApiGatewayV2httpRequestContext::default();
    rc.authorizer = Some(auth);
    RequestContext::ApiGatewayV2(rc)
}

struct Client {
    app: Router,
    who: Option<RequestContext>,
}

impl Client {
    async fn call(&self, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        let mut req = Request::builder().method(method).uri(path);
        if let Some(who) = &self.who {
            req = req.extension(who.clone());
        }
        let req = match body {
            Some(b) => req
                .header("content-type", "application/json")
                .body(Body::from(b.to_string())),
            None => req.body(Body::empty()),
        }
        .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let v = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap()
        };
        (status, v)
    }
}

/// A signed-in client on the test database, or None to skip.
async fn signed_in() -> Option<Client> {
    let url = std::env::var("RELAY_TEST_PG").ok()?;
    let db = Db(Arc::new(Pg::new(&url)));
    db::migrate::run(&db).await.expect("migrations apply");
    let sub = Uuid::new_v4().to_string();
    Some(Client {
        app: app(&url),
        who: Some(ctx_for(&sub, &format!("t.{}@example.com", &sub[..8]))),
    })
}

#[tokio::test]
async fn health_is_public_and_unknown_is_404() {
    let c = Client {
        app: app("postgres://unused"),
        who: None,
    };
    let (s, b) = c.call("GET", "/api/health", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b["status"], "ok");
    let (s, b) = c.call("GET", "/api/nope", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(b["error"], "not_found");
}

#[tokio::test]
async fn data_routes_need_claims() {
    let c = Client {
        app: app("postgres://unused"),
        who: None,
    };
    assert_eq!(
        c.call("GET", "/api/snapshot", None).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn first_call_provisions_a_seeded_workspace() {
    let Some(c) = signed_in().await else { return };
    let (s, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(s, StatusCode::OK, "{snap}");
    assert_eq!(snap["projects"][0]["key"], "SF");
    assert_eq!(snap["projects"][0]["nextNumber"], 63);
    assert_eq!(snap["issues"].as_array().unwrap().len(), 62);
    assert_eq!(snap["sprints"].as_array().unwrap().len(), 3);
    let users = snap["users"].as_array().unwrap();
    assert_eq!(users.len(), 2);
    assert!(
        users.iter().any(|u| u["id"] == snap["me"]),
        "me is a member"
    );
    let active = snap["sprints"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["state"] == "active")
        .unwrap();
    assert!(active["start"].as_str().unwrap().ends_with('Z'));

    // Seeded comments come back on SF-9.
    let sf9 = snap["issues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["key"] == "SF-9")
        .unwrap();
    let (s, comments) = c
        .call(
            "GET",
            &format!("/api/issues/{}/comments", sf9["id"].as_str().unwrap()),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(comments.as_array().unwrap().len(), 2);
    assert_eq!(comments[1]["authorId"], snap["me"]);

    // Same workspace on the next call.
    let (_, again) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(again["projects"][0]["id"], snap["projects"][0]["id"]);
}

#[tokio::test]
async fn issue_lifecycle() {
    let Some(c) = signed_in().await else { return };
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let project = snap["projects"][0]["id"].clone();
    let other = snap["users"]
        .as_array()
        .unwrap()
        .iter()
        .find(|u| u["id"] != snap["me"])
        .unwrap()["id"]
        .clone();
    let id = Uuid::new_v4().to_string();

    let (s, created) = c
        .call(
            "POST",
            "/api/issues",
            Some(json!({ "id": id, "projectId": project, "summary": "Try it", "labels": ["x"] })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{created}");
    assert_eq!(created["key"], "SF-63");
    assert_eq!(created["type"], "task");
    assert_eq!(created["status"], "todo");
    assert_eq!(created["reporterId"], snap["me"]);
    assert_eq!(created["labels"], json!(["x"]));

    let (s, patched) = c
        .call(
            "PATCH",
            &format!("/api/issues/{id}"),
            Some(json!({ "status": "in_review", "assigneeId": other, "points": 3, "labels": [] })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{patched}");
    assert_eq!(patched["status"], "in_review");
    assert_eq!(patched["assigneeId"], other);
    assert_eq!(patched["points"], 3);
    assert_eq!(patched["summary"], "Try it", "absent keys keep their value");

    let (_, cleared) = c
        .call(
            "PATCH",
            &format!("/api/issues/{id}"),
            Some(json!({ "assigneeId": null })),
        )
        .await;
    assert_eq!(cleared["assigneeId"], Value::Null);

    let (s, bad) = c
        .call(
            "PATCH",
            &format!("/api/issues/{id}"),
            Some(json!({ "status": "nope" })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}");

    let (s, comment) = c
        .call(
            "POST",
            &format!("/api/issues/{id}/comments"),
            Some(json!({ "body": "hi" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(comment["authorId"], snap["me"]);

    assert_eq!(
        c.call("DELETE", &format!("/api/issues/{id}"), None).await.0,
        StatusCode::NO_CONTENT
    );
    let (s, restored) = c
        .call("PUT", &format!("/api/issues/{id}"), Some(cleared.clone()))
        .await;
    assert_eq!(s, StatusCode::OK, "{restored}");
    assert_eq!(restored["key"], "SF-63");
    assert_eq!(restored["createdAt"], cleared["createdAt"]);
    assert_eq!(
        c.call("PUT", &format!("/api/issues/{id}"), Some(cleared))
            .await
            .0,
        StatusCode::CONFLICT
    );

    // Next create keeps counting.
    let (_, next) = c
        .call(
            "POST",
            "/api/issues",
            Some(json!({ "projectId": project, "summary": "Again" })),
        )
        .await;
    assert_eq!(next["key"], "SF-64");
}

#[tokio::test]
async fn hierarchy_is_enforced() {
    let Some(c) = signed_in().await else { return };
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let project = snap["projects"][0]["id"].clone();
    let issues = snap["issues"].as_array().unwrap();
    let first = |t: &str| issues.iter().find(|i| i["type"] == t).unwrap()["id"].clone();
    let (epic, story) = (first("epic"), first("story"));
    // Seed conforms: every story under an epic, every task/bug under a story.
    for i in issues {
        let want = match i["type"].as_str().unwrap() {
            "story" => Some("epic"),
            "task" | "bug" => Some("story"),
            _ => None,
        };
        let parent = issues.iter().find(|p| p["id"] == i["parentId"]);
        assert_eq!(
            parent.map(|p| p["type"].as_str().unwrap()),
            want,
            "{}",
            i["key"]
        );
    }

    let new = |body: Value| c.call("POST", "/api/issues", Some(body));
    let (s, e) =
        new(json!({ "projectId": project, "summary": "x", "type": "task", "parentId": epic }))
            .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(e["message"], "A task's parent must be a story");
    let (s, e) =
        new(json!({ "projectId": project, "summary": "x", "type": "epic", "parentId": epic }))
            .await;
    assert_eq!(
        (s, e["message"].as_str()),
        (StatusCode::BAD_REQUEST, Some("An epic can't have a parent"))
    );
    let (s, task) =
        new(json!({ "projectId": project, "summary": "ok", "type": "bug", "parentId": story }))
            .await;
    assert_eq!(s, StatusCode::CREATED, "{task}");
    assert_eq!(task["parentId"], story);
    let (s, orphan) =
        new(json!({ "projectId": project, "summary": "loose", "type": "task" })).await;
    assert_eq!(
        (s, &orphan["parentId"]),
        (StatusCode::CREATED, &Value::Null),
        "orphans are allowed"
    );

    // Re-parenting and type changes are checked too.
    let (s, _) = c
        .call(
            "PATCH",
            &format!("/api/issues/{}", task["id"].as_str().unwrap()),
            Some(json!({ "parentId": epic })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, e) = c
        .call(
            "PATCH",
            &format!("/api/issues/{}", story.as_str().unwrap()),
            Some(json!({ "type": "epic", "parentId": null })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(
        e["message"]
            .as_str()
            .unwrap()
            .ends_with("has child issues, so it must stay a story"),
        "{e}"
    );

    // Deleting a story orphans its children.
    c.call(
        "DELETE",
        &format!("/api/issues/{}", story.as_str().unwrap()),
        None,
    )
    .await;
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let t = snap["issues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == task["id"])
        .unwrap()
        .clone();
    assert_eq!(t["parentId"], Value::Null);
}

#[tokio::test]
async fn preferences_round_trip() {
    let Some(c) = signed_in().await else { return };
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let users = snap["users"].as_array().unwrap();
    let me = users.iter().find(|u| u["id"] == snap["me"]).unwrap();
    assert_eq!(
        (me["priorities"].as_str(), me["persona"].clone()),
        (Some(""), Value::Null)
    );
    let sam = users.iter().find(|u| u["id"] != snap["me"]).unwrap();
    assert!(
        sam["workStyle"].as_str().unwrap().contains("payments"),
        "seeded teammate prefs"
    );

    let (s, m) = c
        .call(
            "PATCH",
            "/api/me",
            Some(json!({ "priorities": "Ship guest checkout", "persona": "lead" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{m}");
    assert_eq!(
        (
            m["priorities"].as_str(),
            m["persona"].as_str(),
            m["workStyle"].as_str()
        ),
        (Some("Ship guest checkout"), Some("lead"), Some(""))
    );
    let (_, m) = c
        .call("PATCH", "/api/me", Some(json!({ "persona": null })))
        .await;
    assert_eq!(
        (m["persona"].clone(), m["priorities"].as_str()),
        (Value::Null, Some("Ship guest checkout"))
    );
    assert_eq!(
        c.call("PATCH", "/api/me", Some(json!({ "persona": "wizard" })))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        c.call("PATCH", "/api/me", Some(json!({ "name": "Root" })))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn workspaces_are_isolated() {
    let (Some(a), Some(b)) = (signed_in().await, signed_in().await) else {
        return;
    };
    let (_, sa) = a.call("GET", "/api/snapshot", None).await;
    let (_, sb) = b.call("GET", "/api/snapshot", None).await;
    let a_issue = sa["issues"][0]["id"].as_str().unwrap().to_owned();
    let b_issue = sb["issues"][0]["id"].as_str().unwrap().to_owned();

    // B cannot see, change or comment on A's issue.
    let (s, _) = b
        .call(
            "PATCH",
            &format!("/api/issues/{a_issue}"),
            Some(json!({ "summary": "pwned" })),
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (_, c) = b
        .call("GET", &format!("/api/issues/{a_issue}/comments"), None)
        .await;
    assert_eq!(c, json!([]));
    let (s, _) = b
        .call(
            "POST",
            &format!("/api/issues/{a_issue}/comments"),
            Some(json!({ "body": "x" })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    // B cannot point its issue at A's member or create in A's project.
    let (s, _) = b
        .call(
            "PATCH",
            &format!("/api/issues/{b_issue}"),
            Some(json!({ "assigneeId": sa["me"] })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = b
        .call(
            "POST",
            "/api/issues",
            Some(json!({ "projectId": sa["projects"][0]["id"], "summary": "x" })),
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    // Deleting A's issue from B is a no-op.
    b.call("DELETE", &format!("/api/issues/{a_issue}"), None)
        .await;
    let (_, sa2) = a.call("GET", "/api/snapshot", None).await;
    assert_eq!(sa2["issues"].as_array().unwrap().len(), 62);
}

#[tokio::test]
async fn reset_reseeds_only_when_allowed() {
    let Some(c) = signed_in().await else { return };
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let project = snap["projects"][0]["id"].clone();
    c.call(
        "POST",
        "/api/issues",
        Some(json!({ "projectId": project, "summary": "Scratch" })),
    )
    .await;

    // SAFETY: only this test touches ALLOW_DEMO_RESET.
    unsafe { std::env::remove_var("ALLOW_DEMO_RESET") };
    let (s, b) = c.call("POST", "/api/admin/reset", None).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{b}");

    unsafe { std::env::set_var("ALLOW_DEMO_RESET", "true") };
    assert_eq!(
        c.call("POST", "/api/admin/reset", None).await.0,
        StatusCode::NO_CONTENT
    );
    let (_, after) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(after["issues"].as_array().unwrap().len(), 62);
    assert_eq!(after["me"], snap["me"], "the signed-in member survives");
    assert_eq!(after["projects"][0]["nextNumber"], 63);
    assert_eq!(after["users"].as_array().unwrap().len(), 2);
}

#[derive(Default)]
struct Queued(std::sync::Mutex<Vec<importer::JobMsg>>);

#[async_trait::async_trait]
impl importer::Queue for Queued {
    async fn send(&self, msg: importer::JobMsg, _delay: u32) -> importer::Result<()> {
        self.0.lock().unwrap().push(msg);
        Ok(())
    }
}

#[tokio::test]
async fn jira_connect_and_start_a_dry_run() {
    let Some(mut c) = signed_in().await else {
        return;
    };
    let url = std::env::var("RELAY_TEST_PG").unwrap();
    let fake = importer::fixtures::Fixtures::new();
    let queue = Arc::new(Queued::default());
    let sealer = jira::seal::Sealer::new("api-test-secret-api-test-secret-api-test").unwrap();
    c.app = router(App {
        db: Db(Arc::new(Pg::new(&url))),
        import: Some(importer::Services {
            keys: Arc::new(importer::StaticKeys(Arc::new(sealer))),
            queue: queue.clone(),
            connect: fake.connector(),
        }),
        ctx_cache: Default::default(),
    });

    let (s, b) = c.call("GET", "/api/import/jira", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b["connection"], Value::Null);
    assert_eq!(b["readOnly"], true);

    let (s, _) = c
        .call(
            "POST",
            "/api/import/jira/jobs",
            Some(json!({"projects": ["DIN"]})),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "connect first");

    let (s, b) = c
        .call(
            "PUT",
            "/api/import/jira/connection",
            Some(json!({"site": "https://evil.example.com", "email": "a@b.c", "token": "t"})),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{b}");

    let (s, b) = c
        .call(
            "PUT",
            "/api/import/jira/connection",
            Some(json!({"site": "example", "email": "alice@example.com", "token": "ATATT-secret"})),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(b["site"], "https://example.atlassian.net");
    assert_eq!(b["account"]["displayName"], "Alice Ng");
    assert!(
        !b.to_string().contains("ATATT"),
        "the token never comes back"
    );

    let (s, b) = c.call("GET", "/api/import/jira/projects", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b.as_array().unwrap().len(), 2);

    let (s, job) = c
        .call(
            "POST",
            "/api/import/jira/jobs",
            Some(json!({"projects": ["din"]})),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{job}");
    assert_eq!(job["dryRun"], true, "dry run unless asked otherwise");
    assert_eq!(job["projects"], json!(["DIN"]));
    assert_eq!(queue.0.lock().unwrap().len(), 1);
    let (s, b) = c
        .call(
            "GET",
            &format!("/api/import/jira/jobs/{}", job["id"].as_str().unwrap()),
            None,
        )
        .await;
    assert_eq!((s, b["status"].clone()), (StatusCode::OK, json!("queued")));

    // Only reads went to Jira.
    for r in fake.requests() {
        assert!(jira::guard::is_allowed(r.split('?').next().unwrap()), "{r}");
    }

    let (s, _) = c.call("DELETE", "/api/import/jira/connection", None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (_, b) = c.call("GET", "/api/import/jira", None).await;
    assert_eq!(b["connection"], Value::Null);
}
