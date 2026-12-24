//! Router tests. The database tests run against a local Postgres with
//! pgvector when `PIVOT_TEST_PG` is set (CI sets it), e.g.
//! `PIVOT_TEST_PG=postgres://postgres@localhost:54329/pivot cargo test`.
use super::*;
use axum::{body::Body, http::Request};
use db::pg::Pg;
use http_body_util::BodyExt;
use lambda_http::aws_lambda_events::apigw::{
    ApiGatewayRequestAuthorizer, ApiGatewayRequestAuthorizerJwtDescription,
    ApiGatewayV2httpRequestContext,
};
use tower::ServiceExt;

mod github;
mod handoffs;
mod history;
mod limits;
mod live;
mod load;
mod oauth;
mod push;
mod tenancy;
mod trackers;

const URL: &str = "https://pivot.example.com";

fn app(url: &str) -> Router {
    router(App {
        db: Db(Arc::new(Pg::new(url))),
        url: URL.into(),
        import: None,
        live: None,
        push: None,
        github: None,
        trackers: None,
        ctx_cache: Default::default(),
        free: false,
    })
}

fn ctx_for(sub: &str, email: &str) -> RequestContext {
    let mut jwt = ApiGatewayRequestAuthorizerJwtDescription::default();
    jwt.claims = HashMap::from([
        ("sub".into(), sub.into()),
        ("email".into(), email.into()),
        ("email_verified".into(), "true".into()),
    ]);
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

/// A signed-in client with the demo projects, or None to skip.
async fn signed_in() -> Option<Client> {
    let c = signed_in_empty().await?;
    let (s, b) = c.call("POST", "/api/demo", None).await;
    assert_eq!(s, StatusCode::NO_CONTENT, "{b}");
    Some(c)
}

/// A signed-in client on the test database, new to Pivot, or None to skip.
async fn signed_in_empty() -> Option<Client> {
    let url = std::env::var("PIVOT_TEST_PG").ok()?;
    let _ = tracing_subscriber::fmt().with_test_writer().try_init();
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

fn by_key<'a>(list: &'a Value, key: &str) -> &'a Value {
    list.as_array()
        .unwrap()
        .iter()
        .find(|x| x["key"] == key)
        .unwrap_or_else(|| panic!("no {key}"))
}

/// Seeded demo: projects at every stage, tracks, a milestone, places, artifacts.
const SEED_ISSUES: usize = 30;

#[tokio::test]
async fn demo_projects_are_opt_in_and_leave_in_one_step() {
    let Some(c) = signed_in_empty().await else {
        return;
    };
    let count = |v: &Value, k: &str| v[k].as_array().unwrap().len();
    let (s, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(s, StatusCode::OK, "{snap}");
    assert_eq!((count(&snap, "projects"), count(&snap, "issues")), (0, 0));
    let (_, home) = c.call("GET", "/api/home", None).await;
    assert_eq!(count(&home, "needsYou"), 0, "{home}");
    assert_eq!(home["today"]["items"], json!([]));

    assert_eq!(
        c.call("POST", "/api/demo", None).await.0,
        StatusCode::NO_CONTENT
    );
    // Not twice, and not on top of anything.
    assert_eq!(
        c.call("POST", "/api/demo", None).await.0,
        StatusCode::CONFLICT
    );
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(count(&snap, "projects"), 7);
    assert!(
        snap["projects"]
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["demo"] == true)
    );

    // Real work: a project of one's own, and one merged into a demo project.
    let mut mine = Vec::new();
    for name in ["Mine", "Folded"] {
        let (s, p) = c
            .call("POST", "/api/projects", Some(json!({ "name": name })))
            .await;
        assert!(s.is_success(), "{p}");
        assert_eq!(p["demo"], false);
        let (s, i) = c
            .call(
                "POST",
                "/api/issues",
                Some(json!({ "projectId": p["id"], "summary": name })),
            )
            .await;
        assert!(s.is_success(), "{i}");
        mine.push((p["id"].as_str().unwrap().to_owned(), i["id"].clone()));
    }
    let bot = by_key(&snap["projects"], "BOT")["id"].clone();
    let (s, merged) = c
        .call(
            "POST",
            &format!("/api/projects/{}/merge", mine[1].0),
            Some(json!({ "into": bot })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{merged}");
    assert_eq!(merged["demo"], false);

    assert_eq!(
        c.call("DELETE", "/api/demo", None).await.0,
        StatusCode::NO_CONTENT
    );
    let (_, after) = c.call("GET", "/api/snapshot", None).await;
    let left: std::collections::HashSet<_> = after["projects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap())
        .collect();
    assert_eq!(left, ["Mine", "Crypto trading bot"].into());
    for (_, issue) in &mine {
        assert!(
            after["issues"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["id"] == *issue)
        );
    }
    let (_, home) = c.call("GET", "/api/home", None).await;
    assert_eq!(count(&home, "needsYou"), 0, "{home}");
    assert_eq!(home["today"]["items"], json!([]));
}

#[tokio::test]
async fn demo_shows_every_part_of_the_model() {
    let Some(c) = signed_in().await else { return };
    let (s, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(s, StatusCode::OK, "{snap}");
    assert_eq!(snap["issues"].as_array().unwrap().len(), SEED_ISSUES);
    let tide = by_key(&snap["projects"], "TIDE");
    assert_eq!(tide["stage"], "shipped");
    assert_eq!(tide["nextNumber"], 18);
    assert!(tide["rules"].as_str().unwrap().contains("hosted CI"));
    let stages: std::collections::HashSet<_> = snap["projects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["stage"].as_str().unwrap())
        .collect();
    assert_eq!(stages.len(), 7, "every stage is shown");
    assert_eq!(snap["tracks"].as_array().unwrap().len(), 6);
    assert_eq!(snap["milestones"].as_array().unwrap().len(), 4);
    assert_eq!(snap["milestones"][0]["name"], "Order the print");
    assert!(snap["milestones"][0]["due"].as_str().unwrap().len() == 10);
    assert_eq!(snap["places"].as_array().unwrap().len(), 7);
    assert_eq!(snap["artifacts"].as_array().unwrap().len(), 3);
    assert!(by_key(&snap["projects"], "CHESS")["wakeOn"].is_string());
    let users = snap["users"].as_array().unwrap();
    assert_eq!(users.len(), 1);
    assert_eq!(users[0]["id"], snap["me"]);

    // Seeded work log and note on TIDE-1.
    let t1 = by_key(&snap["issues"], "TIDE-1");
    assert_eq!(t1["status"], "needs_you");
    assert_eq!(t1["needsWhere"], "Windows laptop");
    let (s, d) = c
        .call(
            "GET",
            &format!("/api/issues/{}/detail", t1["id"].as_str().unwrap()),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["comments"][0]["kind"], "log");
    assert_eq!(d["comments"][1]["kind"], "note");
    assert_eq!(d["doneWhen"].as_array().unwrap().len(), 2);

    // Home: needs-you by place, today's plan with a carried item, a stale project.
    let (s, home) = c.call("GET", "/api/home", None).await;
    assert_eq!(s, StatusCode::OK, "{home}");
    assert_eq!(home["needsYou"].as_array().unwrap().len(), 4);
    assert_eq!(home["today"]["items"].as_array().unwrap().len(), 3);
    assert_eq!(home["today"]["items"][0]["carried"], 2);
    let book = home["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["key"] == "BOOK")
        .unwrap();
    assert_eq!(book["stale"], true, "{book}");
    assert_eq!(home["ideas"], 1);
    assert_eq!(home["shelf"]["paused"], 1);

    let (_, up) = c.call("GET", "/api/standup", None).await;
    assert!(
        up["recommendations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["project"] == "Family photo book" && r["recommend"] == "pause"),
        "{up}"
    );

    // Same workspace on the next call.
    let (_, again) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(again["projects"][0]["id"], snap["projects"][0]["id"]);
}

#[tokio::test]
async fn issue_lifecycle() {
    let Some(c) = signed_in().await else { return };
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let project = by_key(&snap["projects"], "TIDE")["id"].clone();
    let track = snap["tracks"][0]["id"].clone();
    let id = Uuid::new_v4().to_string();

    let (s, created) = c
        .call(
            "POST",
            "/api/issues",
            Some(
                json!({ "id": id, "projectId": project, "summary": "Try it", "labels": ["x"],
                "trackId": track, "doneWhen": [{ "text": "it works", "evidence": null }] }),
            ),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{created}");
    assert_eq!(created["key"], "TIDE-18");
    assert_eq!(created["type"], "task");
    assert_eq!(created["status"], "ready");
    assert_eq!(created["trackId"], track);
    assert_eq!(created["reporterId"], snap["me"]);

    // Legacy status names still work and map to the new flow.
    let (s, patched) = c
        .call(
            "PATCH",
            &format!("/api/issues/{id}"),
            Some(json!({ "status": "in_progress" })),
        )
        .await;
    assert_eq!(
        (s, patched["status"].as_str()),
        (StatusCode::OK, Some("doing"))
    );

    let (s, nw) = c
        .call(
            "PATCH",
            &format!("/api/issues/{id}"),
            Some(json!({ "status": "needs_you", "needsWhere": "Mac" })),
        )
        .await;
    assert_eq!(
        (s, nw["needsWhere"].as_str()),
        (StatusCode::OK, Some("Mac"))
    );

    // Closing with unmet Done-when checks is allowed (the clients warn).
    let (s, d) = c
        .call(
            "PATCH",
            &format!("/api/issues/{id}"),
            Some(json!({ "status": "done" })),
        )
        .await;
    assert_eq!(
        (s, d["status"].as_str()),
        (StatusCode::OK, Some("done")),
        "{d}"
    );
    c.call(
        "PATCH",
        &format!("/api/issues/{id}"),
        Some(json!({ "status": "doing" })),
    )
    .await;
    let (s, done) = c
        .call(
            "PATCH",
            &format!("/api/issues/{id}"),
            Some(json!({ "status": "done", "doneWhen": [{ "text": "it works", "evidence": "ran it" }] })),
        )
        .await;
    assert_eq!(
        (s, done["status"].as_str()),
        (StatusCode::OK, Some("done")),
        "{done}"
    );
    assert_eq!(
        done["needsWhere"],
        Value::Null,
        "leaving needs_you clears where"
    );

    // Dropping needs a reason.
    let (_, other) = c
        .call(
            "POST",
            "/api/issues",
            Some(json!({ "projectId": project, "summary": "Maybe" })),
        )
        .await;
    let oid = other["id"].as_str().unwrap();
    let (s, _) = c
        .call(
            "PATCH",
            &format!("/api/issues/{oid}"),
            Some(json!({ "status": "dropped" })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = c
        .call(
            "PATCH",
            &format!("/api/issues/{oid}"),
            Some(json!({ "status": "dropped", "supersededBy": id })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);

    let (s, bad) = c
        .call(
            "PATCH",
            &format!("/api/issues/{id}"),
            Some(json!({ "status": "nope" })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}");

    // Refs and blocks.
    let (s, r) = c
        .call(
            "POST",
            &format!("/api/issues/{id}/refs"),
            Some(json!({ "kind": "pr", "url": "https://github.com/o/r/pull/1", "title": "Fix" })),
        )
        .await;
    assert_eq!((s, r["kind"].as_str()), (StatusCode::CREATED, Some("pr")));
    assert_eq!(
        c.call("PUT", &format!("/api/issues/{oid}/blocks/{id}"), None)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    let (_, d) = c
        .call("GET", &format!("/api/issues/{id}/detail"), None)
        .await;
    assert_eq!(d["refs"].as_array().unwrap().len(), 1);
    assert_eq!(d["blockedBy"][0]["id"], oid);
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(snap["blocks"], json!([{ "from": oid, "to": id }]));

    // A link can be removed, once.
    let (_, extra) = c
        .call(
            "POST",
            &format!("/api/issues/{id}/refs"),
            Some(json!({ "url": "https://example.com/wrong" })),
        )
        .await;
    let path = format!("/api/issues/{id}/refs/{}", extra["id"].as_str().unwrap());
    assert_eq!(
        c.call("DELETE", &path, None).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(c.call("DELETE", &path, None).await.0, StatusCode::NOT_FOUND);

    // Delete and restore (undo): everything on the task comes back.
    c.call(
        "POST",
        &format!("/api/issues/{id}/comments"),
        Some(json!({ "body": "Tried the other cable" })),
    )
    .await;
    let (s, _) = c
        .call(
            "POST",
            "/api/artifacts",
            Some(json!({ "projectId": project, "issueId": id,
                "name": "log.txt", "location": "/tmp/log.txt" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    let (s, plan) = c
        .call(
            "PUT",
            "/api/today",
            Some(json!({ "items": [{ "issueId": oid, "slot": "must" }, { "issueId": id, "slot": "must" }] })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{plan}");
    let (_, before) = c
        .call("GET", &format!("/api/issues/{id}/detail"), None)
        .await;
    let mut plain = before.clone();
    for k in ["comments", "refs", "artifacts", "blocks", "blockedBy"] {
        plain.as_object_mut().unwrap().remove(k);
    }
    assert_eq!(
        c.call("DELETE", &format!("/api/issues/{id}"), None).await.0,
        StatusCode::NO_CONTENT
    );
    let (s, restored) = c
        .call("PUT", &format!("/api/issues/{id}"), Some(plain.clone()))
        .await;
    assert_eq!(s, StatusCode::OK, "{restored}");
    assert_eq!(restored["key"], "TIDE-18");
    assert_eq!(restored["doneWhen"], plain["doneWhen"]);
    let (_, after) = c
        .call("GET", &format!("/api/issues/{id}/detail"), None)
        .await;
    assert_eq!(before["comments"].as_array().unwrap().len(), 1);
    assert_eq!(before["artifacts"].as_array().unwrap().len(), 1);
    for k in ["comments", "refs", "artifacts", "blocks", "blockedBy"] {
        assert_eq!(after[k], before[k], "{k} came back");
    }
    assert_eq!(c.call("GET", "/api/today", None).await.1, plan);
    let (_, successor) = c
        .call("GET", &format!("/api/issues/{oid}/detail"), None)
        .await;
    assert_eq!(successor["supersededBy"], id);
    assert_eq!(
        c.call("PUT", &format!("/api/issues/{id}"), Some(plain))
            .await
            .0,
        StatusCode::CONFLICT
    );
}

#[tokio::test]
async fn project_lifecycle_and_places() {
    let Some(c) = signed_in().await else { return };
    let (s, p) = c
        .call(
            "POST",
            "/api/projects",
            Some(json!({ "name": "Garden robot" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{p}");
    assert_eq!(
        (p["stage"].as_str(), p["key"].as_str()),
        (Some("spark"), Some("GR"))
    );
    let id = p["id"].as_str().unwrap();
    // Badge: derived from the name, with a palette colour; unique per workspace.
    assert_eq!(p["short"], "GR", "{p}");
    assert!(p["color"].as_str().unwrap().starts_with('#'), "{p}");
    let (s, p2) = c
        .call(
            "POST",
            "/api/projects",
            Some(json!({ "name": "Green roof", "color": "#AABBCC" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{p2}");
    assert_eq!(
        (p2["short"].as_str(), p2["color"].as_str()),
        (Some("GE"), Some("#aabbcc"))
    );
    let path2 = format!("/api/projects/{}", p2["id"].as_str().unwrap());
    let (s, _) = c
        .call("PATCH", &path2, Some(json!({ "short": "gr" })))
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, _) = c
        .call("PATCH", &path2, Some(json!({ "short": "9X" })))
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, r) = c
        .call(
            "PATCH",
            &path2,
            Some(json!({ "short": "rf", "color": "#123456" })),
        )
        .await;
    assert_eq!(
        (s, r["short"].as_str(), r["color"].as_str()),
        (StatusCode::OK, Some("RF"), Some("#123456"))
    );

    let path = format!("/api/projects/{id}");
    let stage = |body: Value| c.call("PATCH", &path, Some(body));
    let (s, e) = stage(json!({ "stage": "abandoned" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(e["message"].as_str().unwrap().contains("abandoned"), "{e}");
    let (s, e) = stage(json!({ "stage": "paused" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    let (s, paused) = stage(json!({ "stage": "paused", "wakeOn": "2030-01-01" })).await;
    assert_eq!(
        (s, paused["wakeOn"].as_str()),
        (StatusCode::OK, Some("2030-01-01"))
    );
    let (_, revived) = stage(json!({ "stage": "building" })).await;
    assert_eq!(
        revived["wakeOn"],
        Value::Null,
        "reviving clears the wake date"
    );
    let (_, idle) = stage(json!({ "idleDays": 30, "rules": "Be nice" })).await;
    assert_eq!(
        (idle["idleDays"].as_i64(), idle["rules"].as_str()),
        (Some(30), Some("Be nice"))
    );

    let (s, t) = c
        .call(
            "POST",
            "/api/tracks",
            Some(json!({ "projectId": id, "name": "Hardware" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{t}");
    let (_, t2) = c
        .call(
            "PATCH",
            &format!("/api/tracks/{}", t["id"].as_str().unwrap()),
            Some(json!({ "state": "done" })),
        )
        .await;
    assert_eq!(t2["state"], "done");
    let (s, m) = c
        .call(
            "POST",
            "/api/milestones",
            Some(json!({ "projectId": id, "name": "v1", "due": "2030-02-01" })),
        )
        .await;
    assert_eq!(
        (s, m["due"].as_str()),
        (StatusCode::CREATED, Some("2030-02-01"))
    );

    let (s, pl) = c
        .call(
            "POST",
            "/api/places",
            Some(
                json!({ "projectId": id, "kind": "local", "location": "~/src/robot",
                "description": "Firmware", "paths": { "MacBook": "~/src/robot" } }),
            ),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{pl}");
    // Same place again merges paths.
    let (_, pl2) = c
        .call(
            "POST",
            "/api/places",
            Some(
                json!({ "projectId": id, "kind": "local", "location": "~/src/robot",
                "paths": { "Windows laptop": "C:\\src\\robot" } }),
            ),
        )
        .await;
    assert_eq!(pl2["id"], pl["id"]);
    assert_eq!(pl2["paths"].as_object().unwrap().len(), 2);
    assert_eq!(pl2["description"], "Firmware");

    let (s, a) = c
        .call(
            "POST",
            "/api/artifacts",
            Some(json!({ "projectId": id, "name": "Firmware 0.1", "kind": "build", "location": "s3://b/fw.bin",
                "placeId": pl["id"], "milestoneId": m["id"], "expiresAt": "2030-01-15T00:00:00Z" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{a}");
    let (_, a2) = c
        .call(
            "PATCH",
            &format!("/api/artifacts/{}", a["id"].as_str().unwrap()),
            Some(json!({ "status": "final" })),
        )
        .await;
    assert_eq!(a2["status"], "final");

    let (_, brief) = c
        .call("GET", &format!("/api/projects/{id}/brief"), None)
        .await;
    assert_eq!(brief["project"]["rules"], "Be nice");
    assert_eq!(brief["places"].as_array().unwrap().len(), 1);

    // Merge into another project: loose tasks become a track named after it.
    let (_, task) = c
        .call(
            "POST",
            "/api/issues",
            Some(json!({ "projectId": id, "summary": "Solder" })),
        )
        .await;
    let (_, host) = c
        .call(
            "POST",
            "/api/projects",
            Some(json!({ "name": "Home lab", "stage": "building" })),
        )
        .await;
    let host_id = host["id"].as_str().unwrap();
    let (s, merged) = c
        .call(
            "POST",
            &format!("/api/projects/{id}/merge"),
            Some(json!({ "into": host_id })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{merged}");
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    assert!(
        snap["projects"]
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["id"] != id)
    );
    let moved = snap["issues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == task["id"])
        .unwrap();
    assert_eq!(moved["projectId"], host_id);
    assert_eq!(moved["key"], "GR-1", "keys keep their numbers");
    let tr = snap["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == moved["trackId"])
        .unwrap();
    assert_eq!(tr["name"], "Garden robot");
    assert_eq!(
        c.call("DELETE", &format!("/api/projects/{host_id}"), None)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
}

#[tokio::test]
async fn today_carries_over() {
    let Some(c) = signed_in().await else { return };
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let ready: Vec<_> = snap["issues"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["status"] == "ready")
        .take(2)
        .map(|i| i["id"].clone())
        .collect();
    let (s, plan) = c
        .call(
            "PUT",
            "/api/today",
            Some(json!({ "day": "2031-03-01", "items": [
                { "issueId": ready[0], "slot": "must" }, { "issueId": ready[1], "slot": "stretch" }] })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{plan}");
    assert_eq!(plan["items"].as_array().unwrap().len(), 2);
    // The next day starts with both, carried once.
    let (_, next) = c.call("GET", "/api/today?day=2031-03-02", None).await;
    assert_eq!(next["items"].as_array().unwrap().len(), 2, "{next}");
    assert_eq!(next["items"][0]["carried"], 1);
    // A day already planned is left alone.
    let (_, again) = c.call("GET", "/api/today?day=2031-03-02", None).await;
    assert_eq!(again["items"][0]["carried"], 1);

    let (s, _) = c
        .call(
            "PATCH",
            "/api/me",
            Some(json!({ "timeZone": "Asia/Bangkok" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(snap["users"][0]["timeZone"], "Asia/Bangkok");
}

/// Convert legacy epics and stories (as the Jira importer writes them).
#[tokio::test]
async fn legacy_hierarchy_converts() {
    let Some(c) = signed_in().await else { return };
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let project = by_key(&snap["projects"], "TIDE")["id"].clone();
    let new = |body: Value| c.call("POST", "/api/issues", Some(body));
    let (_, epic) = new(
        json!({ "projectId": project, "summary": "Wedding video", "type": "epic",
        "description": "Our film", "labels": ["wedding"] }),
    )
    .await;
    let (_, story) = new(
        json!({ "projectId": project, "summary": "Chapter 1", "type": "story",
        "parentId": epic["id"], "labels": ["wedding"] }),
    )
    .await;
    let (_, lone) = new(
        json!({ "projectId": project, "summary": "(Later) Credits", "type": "story",
        "parentId": epic["id"], "labels": ["wedding", "later"] }),
    )
    .await;
    let (_, sub) = new(
        json!({ "projectId": project, "summary": "1.4: Rough cut", "type": "task",
        "parentId": story["id"], "labels": ["wedding", "edit"] }),
    )
    .await;
    // Imported rows carry `external`; mark them as the importer would.
    let ws_sql = format!(
        "UPDATE issues SET external = jsonb_build_object('source', 'jira') WHERE id IN ('{}', '{}', '{}', '{}')",
        epic["id"].as_str().unwrap(),
        story["id"].as_str().unwrap(),
        lone["id"].as_str().unwrap(),
        sub["id"].as_str().unwrap()
    );
    let url = std::env::var("PIVOT_TEST_PG").unwrap();
    let pg = Pg::new(&url);
    let mut tx = db::Backend::begin(&pg).await.unwrap();
    tx.exec(&ws_sql, &[]).await.unwrap();
    let ws: Option<String> = tx
        .query(
            &format!(
                "SELECT CAST(workspace_id AS text) FROM issues WHERE id = '{}'",
                epic["id"].as_str().unwrap()
            ),
            &[],
        )
        .await
        .unwrap();
    let n = db::pivot::convert(&mut *tx, ws.unwrap().parse().unwrap())
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(n, 3);

    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let p = snap["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == epic["id"])
        .expect("epic became a project");
    assert_eq!(
        (p["name"].as_str(), p["key"].as_str(), p["brief"].as_str()),
        (Some("Wedding video"), Some("WV"), Some("Our film"))
    );
    let t = snap["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == story["id"])
        .expect("story became a track");
    assert_eq!(t["projectId"], epic["id"]);
    let issue = |id: &Value| {
        snap["issues"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["id"] == *id)
            .unwrap()
            .clone()
    };
    let sub = issue(&sub["id"]);
    assert_eq!(
        (sub["trackId"].clone(), sub["projectId"].clone()),
        (story["id"].clone(), epic["id"].clone())
    );
    assert_eq!(sub["summary"], "Rough cut");
    assert_eq!(sub["labels"], json!(["edit"]), "the epic's label goes");
    let m = snap["milestones"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == sub["milestoneId"])
        .unwrap();
    assert_eq!(m["name"], "1.4");
    let lone = issue(&lone["id"]);
    assert_eq!(
        (
            lone["type"].as_str(),
            lone["status"].as_str(),
            lone["summary"].as_str()
        ),
        (Some("task"), Some("later"), Some("Credits"))
    );
    assert_eq!(lone["labels"], json!([]));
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
    assert_eq!(sa2["issues"].as_array().unwrap().len(), SEED_ISSUES);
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
    assert_eq!(after["issues"].as_array().unwrap().len(), SEED_ISSUES);
    assert_eq!(after["me"], snap["me"], "the signed-in member survives");
    assert_eq!(by_key(&after["projects"], "TIDE")["nextNumber"], 18);
    assert_eq!(after["users"].as_array().unwrap().len(), 1);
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
    let url = std::env::var("PIVOT_TEST_PG").unwrap();
    let fake = importer::fixtures::Fixtures::new();
    let queue = Arc::new(Queued::default());
    let sealer = jira::seal::Sealer::new("api-test-secret-api-test-secret-api-test").unwrap();
    c.app = router(App {
        db: Db(Arc::new(Pg::new(&url))),
        url: URL.into(),
        import: Some(importer::Services {
            keys: Arc::new(importer::StaticKeys(Arc::new(sealer))),
            queue: queue.clone(),
            connect: fake.connector(),
        }),
        live: None,
        push: None,
        github: None,
        trackers: None,
        ctx_cache: Default::default(),
        free: false,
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

    // Starting fresh deletes data: a real run needs the keys typed back.
    let (s, b) = c
        .call(
            "POST",
            "/api/import/jira/jobs",
            Some(json!({"projects": ["DIN"], "dryRun": false, "mode": "fresh", "confirm": "yes"})),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{b}");
    let (s, job) = c
        .call(
            "POST",
            "/api/import/jira/jobs",
            Some(
                json!({"projects": ["DIN"], "dryRun": false, "mode": "fresh", "confirm": " din "}),
            ),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{job}");
    assert_eq!(job["mode"], "fresh");
    assert_eq!(queue.0.lock().unwrap().len(), 2);

    // Only reads went to Jira.
    for r in fake.requests() {
        assert!(jira::guard::is_allowed(r.split('?').next().unwrap()), "{r}");
    }

    let (s, _) = c.call("DELETE", "/api/import/jira/connection", None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (_, b) = c.call("GET", "/api/import/jira", None).await;
    assert_eq!(b["connection"], Value::Null);
}

/// One MCP request with a bearer token; returns status, session header, body.
async fn mcp(
    app: &Router,
    token: &str,
    session: Option<&str>,
    body: Value,
) -> (StatusCode, Option<String>, Value) {
    let mut req = Request::builder()
        .method("POST")
        .uri("/mcp")
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .header("authorization", format!("Bearer {token}"));
    if let Some(s) = session {
        req = req.header("mcp-session-id", s);
    }
    let res = app
        .clone()
        .oneshot(req.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let sid = res
        .headers()
        .get("mcp-session-id")
        .map(|v| v.to_str().unwrap().to_owned());
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let v = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, sid, v)
}

/// tools/call; returns (isError, parsed JSON or text).
async fn tool(app: &Router, token: &str, session: &str, name: &str, args: Value) -> (bool, Value) {
    let (s, _, v) = mcp(
        app,
        token,
        Some(session),
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": args } }),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let r = &v["result"];
    let text = r["content"][0]["text"].as_str().unwrap_or("");
    (
        r["isError"] == true,
        serde_json::from_str(text).unwrap_or_else(|_| json!(text)),
    )
}

#[tokio::test]
async fn mcp_session_end_to_end() {
    let Some(c) = signed_in().await else { return };
    // No token, or a bad one: 401 with a Bearer challenge.
    let (s, _, _) = mcp(
        &c.app,
        "nope",
        None,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" }),
    )
    .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    let (s, t) = c
        .call(
            "POST",
            "/api/tokens",
            Some(json!({ "name": "Claude Code on MacBook" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{t}");
    let token = t["token"].as_str().unwrap().to_owned();
    assert!(token.starts_with("pvt_"));
    let (_, list) = c.call("GET", "/api/tokens", None).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert!(list[0].get("token").is_none(), "the secret is shown once");

    let (s, sid, init) = mcp(
        &c.app,
        &token,
        None,
        json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": "claude-code", "version": "2.1" } } }),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{init}");
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(init["result"]["serverInfo"]["name"], "pivot");
    assert_eq!(init["result"]["serverInfo"]["version"], crate::VERSION);
    let sid = sid.expect("a session id");
    let (s, _, _) = mcp(
        &c.app,
        &token,
        Some(&sid),
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
    )
    .await;
    assert_eq!(s, StatusCode::ACCEPTED);

    let (_, _, tl) = mcp(
        &c.app,
        &token,
        Some(&sid),
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
    )
    .await;
    let names: Vec<_> = tl["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_owned())
        .collect();
    for n in [
        "checkin",
        "capture",
        "needs_you",
        "verify",
        "wrap_up",
        "place_add",
        "artifact",
        "standup",
    ] {
        assert!(names.iter().any(|x| x == n), "{n}");
    }

    let (s, _) = c
        .call(
            "PATCH",
            "/api/me",
            Some(json!({ "workStyle": "Small PRs. Ask before touching CI.", "priorities": " ", "persona": null })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);

    // Unknown repo: told how to register it.
    let remote = "git@github.com:someone/new-thing.git";
    let (err, r) = tool(&c.app, &token, &sid, "checkin", json!({ "remote": remote })).await;
    assert!(!err);
    assert_eq!(r["project"], Value::Null, "{r}");
    // Naming the project registers the remote; the next check-in finds it alone.
    let (_, r) = tool(
        &c.app,
        &token,
        &sid,
        "checkin",
        json!({ "remote": remote, "project": "TIDE",
        "path": "/Users/a/src/tidepool", "device": "MacBook", "branch": "main" }),
    )
    .await;
    assert_eq!(r["project"]["key"], "TIDE", "{r}");
    assert!(
        r["project"]["rules"]
            .as_str()
            .unwrap()
            .contains("hosted CI")
    );
    assert_eq!(r["sessionId"], sid.as_str());
    // How the human works comes along, without the fields they left empty.
    let human = json!({ "workStyle": "Small PRs. Ask before touching CI." });
    assert_eq!(r["human"], human);
    let (_, st) = tool(&c.app, &token, &sid, "standup", json!({})).await;
    assert_eq!(st["human"], human);
    let (_, r) = tool(
        &c.app,
        &token,
        &sid,
        "checkin",
        json!({ "remote": "https://github.com/someone/new-thing" }),
    )
    .await;
    assert_eq!(r["project"]["key"], "TIDE", "{r}");
    let (_, r) = tool(
        &c.app,
        &token,
        &sid,
        "checkin",
        json!({ "path": "/Users/a/src/tidepool", "device": "MacBook" }),
    )
    .await;
    assert_eq!(r["project"]["key"], "TIDE", "by path on this device");

    let (err, made) = tool(
        &c.app,
        &token,
        &sid,
        "capture",
        json!({ "text": "Notarize the macOS build",
        "project": "TIDE", "track": "Plugin", "milestone": "2.0.0",
        "doneWhen": ["Gatekeeper opens it", "Stapled"] }),
    )
    .await;
    assert!(!err, "{made}");
    let key = made["key"].as_str().unwrap().to_owned();
    assert_eq!(made["status"], "ready");

    let (_, r) = tool(&c.app, &token, &sid, "start", json!({ "task": key })).await;
    assert_eq!(r["status"], "doing");
    let (err, _) = tool(
        &c.app,
        &token,
        &sid,
        "log",
        json!({ "task": key, "did": "Ran notarytool", "next": "staple" }),
    )
    .await;
    assert!(!err);
    let (_, r) = tool(
        &c.app,
        &token,
        &sid,
        "link",
        json!({ "task": key, "url": "https://github.com/o/r/pull/7" }),
    )
    .await;
    assert_eq!(r["kind"], "pr");
    let (_, r) = tool(&c.app, &token, &sid, "needs_you", json!({ "task": key, "step": "Approve the Apple agreement", "where": "Apple developer account" })).await;
    assert_eq!(
        (r["status"].as_str(), r["needsWhere"].as_str()),
        (Some("needs_you"), Some("Apple developer account"))
    );

    // Done without evidence closes with a warning naming the unmet checks.
    let (err, r) = tool(&c.app, &token, &sid, "done", json!({ "task": key })).await;
    assert!(!err, "{r}");
    assert!(
        r["warning"].as_str().unwrap_or("").contains("2 Done-when"),
        "{r}"
    );
    tool(
        &c.app,
        &token,
        &sid,
        "update",
        json!({ "task": key, "status": "doing" }),
    )
    .await;
    // Verify with evidence closes it, no warning.
    let (err, r) = tool(&c.app, &token, &sid, "verify", json!({ "task": key, "close": true, "evidence": [
        { "check": 1, "evidence": "opened on a clean Mac" }, { "check": "stapled", "evidence": "stapler validate ok" }] })).await;
    assert!(!err, "{r}");
    assert_eq!(r["status"], "done");
    assert!(r.get("warning").is_none(), "{r}");

    let (_, d) = tool(&c.app, &token, &sid, "get", json!({ "task": key })).await;
    let logs: Vec<_> = d["comments"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["kind"] == "log")
        .collect();
    assert_eq!(logs.len(), 3, "start, log, needs you");
    assert!(logs.iter().all(|l| l["sessionId"] == sid.as_str()));
    assert_eq!(d["refs"][0]["sessionId"], sid.as_str());

    let (_, a) = tool(
        &c.app,
        &token,
        &sid,
        "artifact",
        json!({ "task": key, "name": "Tidepool.dmg", "kind": "build",
        "location": "s3://tidepool-releases/2.0.0/Tidepool.dmg", "milestone": "2.0.0" }),
    )
    .await;
    assert_eq!(a["sessionId"], sid.as_str(), "{a}");

    let (_, next) = tool(
        &c.app,
        &token,
        &sid,
        "whats_next",
        json!({ "project": "TIDE" }),
    )
    .await;
    assert!(!next["items"].as_array().unwrap().is_empty());
    let first = next["items"][0]["key"].as_str().unwrap().to_owned();
    let (_, plan) = tool(
        &c.app,
        &token,
        &sid,
        "plan_day",
        json!({ "day": "2032-01-05", "items": [{ "task": first }] }),
    )
    .await;
    assert_eq!(plan["items"][0]["key"], first.as_str());

    let (_, st) = tool(
        &c.app,
        &token,
        &sid,
        "project_stage",
        json!({ "project": "Family photo book", "stage": "paused", "wakeOn": "2032-02-01" }),
    )
    .await;
    assert_eq!(st["stage"], "paused");
    let (_, sp) = tool(
        &c.app,
        &token,
        &sid,
        "capture",
        json!({ "text": "Bird feeder camera", "kind": "spark" }),
    )
    .await;
    assert_eq!(sp["spark"]["name"], "Bird feeder camera");
    let (_, w) = tool(
        &c.app,
        &token,
        &sid,
        "where",
        json!({ "project": "TIDE", "device": "MacBook" }),
    )
    .await;
    assert!(
        w["places"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["here"] == "/Users/a/src/tidepool"),
        "{w}"
    );

    let (_, done) = tool(
        &c.app,
        &token,
        &sid,
        "wrap_up",
        json!({ "summary": "Notarized the build", "costUsd": 0.75,
        "planTomorrow": [{ "task": first, "slot": "must" }] }),
    )
    .await;
    assert!(done["session"]["endedAt"].is_string(), "{done}");
    assert_eq!(done["tomorrow"]["items"][0]["key"], first.as_str());

    // Resources and prompts.
    let (_, _, rs) = mcp(
        &c.app,
        &token,
        Some(&sid),
        json!({ "jsonrpc": "2.0", "id": 3, "method": "resources/read",
        "params": { "uri": "pivot://project/TIDE/rules" } }),
    )
    .await;
    assert!(
        rs["result"]["contents"][0]["text"]
            .as_str()
            .unwrap()
            .contains("hosted CI"),
        "{rs}"
    );
    let (_, _, pr) = mcp(
        &c.app,
        &token,
        Some(&sid),
        json!({ "jsonrpc": "2.0", "id": 4, "method": "prompts/get",
        "params": { "name": "revive-project", "arguments": { "project": "CHESS" } } }),
    )
    .await;
    assert!(
        pr["result"]["messages"][0]["content"]["text"]
            .as_str()
            .unwrap()
            .contains("CHESS")
    );

    // A read-only token can look but not change.
    let (_, ro) = c
        .call(
            "POST",
            "/api/tokens",
            Some(json!({ "name": "viewer", "scope": "read" })),
        )
        .await;
    let ro = ro["token"].as_str().unwrap();
    let (err, _) = tool(&c.app, ro, &sid, "standup", json!({})).await;
    assert!(!err);
    let (err, msg) = tool(
        &c.app,
        ro,
        &sid,
        "capture",
        json!({ "text": "x", "project": "TIDE" }),
    )
    .await;
    assert!(err && msg.as_str().unwrap().contains("read-only"));

    // Revoked tokens stop working.
    let (_, list) = c.call("GET", "/api/tokens", None).await;
    for t in list.as_array().unwrap() {
        c.call(
            "DELETE",
            &format!("/api/tokens/{}", t["id"].as_str().unwrap()),
            None,
        )
        .await;
    }
    let (s, _, _) = mcp(
        &c.app,
        &token,
        None,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" }),
    )
    .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

/// A signed-in client with a write token and an MCP session.
async fn mcp_client() -> Option<(Client, String, String)> {
    let c = signed_in().await?;
    let (_, t) = c
        .call("POST", "/api/tokens", Some(json!({ "name": "test" })))
        .await;
    let token = t["token"].as_str().unwrap().to_owned();
    let (_, sid, _) = mcp(
        &c.app,
        &token,
        None,
        json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": "test", "version": "1" } } }),
    )
    .await;
    Some((c, token, sid.unwrap()))
}

fn keys(v: &Value) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| x["key"].as_str().map(str::to_owned))
        .collect()
}

#[tokio::test]
async fn mcp_hides_shelved_projects_from_the_standup() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let call = |name: &'static str, args: Value| {
        let (app, token, sid) = (c.app.clone(), token.clone(), sid.clone());
        async move { tool(&app, &token, &sid, name, args).await }
    };
    let (_, tide) = call("search", json!({ "project": "TIDE", "status": ["ready"] })).await;
    let (_, book) = call("search", json!({ "project": "BOOK", "status": ["ready"] })).await;
    let (t, b) = (
        keys(&tide["items"])[0].clone(),
        keys(&book["items"])[0].clone(),
    );
    call(
        "plan_day",
        json!({ "items": [{ "task": t }, { "task": b }] }),
    )
    .await;

    let (_, st) = call("standup", json!({})).await;
    assert!(
        st["needsYou"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x["key"].as_str().unwrap().starts_with("TIDE-"))
    );
    assert!(keys(&st["today"]["items"]).contains(&t), "{st}");

    let (err, r) = call(
        "project_stage",
        json!({ "project": "TIDE", "stage": "abandoned", "note": "lost interest" }),
    )
    .await;
    assert!(!err, "{r}");
    let (_, st) = call("standup", json!({})).await;
    for list in [&st["needsYou"], &st["verify"], &st["today"]["items"]] {
        assert!(!keys(list).iter().any(|k| k.starts_with("TIDE-")), "{list}");
    }
    assert_eq!(keys(&st["today"]["items"]), vec![b.clone()]);
    // The needs-you resource reads the same list.
    let (_, _, r) = mcp(
        &c.app,
        &token,
        Some(&sid),
        json!({ "jsonrpc": "2.0", "id": 9,
        "method": "resources/read", "params": { "uri": "pivot://needs-you" } }),
    )
    .await;
    assert!(
        !r["result"]["contents"][0]["text"]
            .as_str()
            .unwrap()
            .contains("TIDE-"),
        "{r}"
    );
    // Reviving it brings them back.
    call(
        "project_stage",
        json!({ "project": "TIDE", "stage": "building" }),
    )
    .await;
    let (_, st) = call("standup", json!({})).await;
    assert!(keys(&st["today"]["items"]).contains(&t));
}

#[tokio::test]
async fn mcp_errors_are_plain() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let call = |name: &'static str, args: Value| {
        let (app, token, sid) = (c.app.clone(), token.clone(), sid.clone());
        async move { tool(&app, &token, &sid, name, args).await }
    };
    let (err, m) = call("capture", json!({ "text": "x", "project": "ZZZZ" })).await;
    assert!(err && m == "no project called ZZZZ", "{m}");
    let (err, m) = call("capture", json!({ "text": "x" })).await;
    assert!(
        err && m.as_str().unwrap().contains("project is required"),
        "{m}"
    );

    // Capture takes priority, links and blockers, and files nothing if one is wrong.
    let count = async || {
        let (_, s) = c.call("GET", "/api/snapshot", None).await;
        s["issues"].as_array().unwrap().len()
    };
    let before = count().await;
    for bad in [
        json!({ "text": "x", "project": "TIDE", "blockedBy": ["TIDE-999"] }),
        json!({ "text": "x", "project": "TIDE", "blockedBy": "TIDE-1" }),
        json!({ "text": "x", "project": "TIDE", "links": [{ "url": "https://example.com" }] }),
        json!({ "text": "x", "project": "TIDE", "links": ["https://example.com/ok", "x".repeat(2001)] }),
        json!({ "text": "x", "project": "TIDE", "priority": "urgent" }),
        json!({ "text": "x", "kind": "spark", "priority": "high" }),
    ] {
        let (err, m) = call("capture", bad.clone()).await;
        assert!(err, "{bad}: {m}");
    }
    assert_eq!(count().await, before);
    let pr = "https://github.com/acme/app/pull/7";
    let (err, t) = call(
        "capture",
        json!({ "text": "Ship it", "project": "TIDE", "priority": "high",
            "links": [pr, "https://example.com/spec"], "blockedBy": ["TIDE-1", "TIDE-3"] }),
    )
    .await;
    assert!(!err, "{t}");
    let (_, d) = call("get", json!({ "task": t["key"] })).await;
    assert_eq!(d["priority"], "high");
    let refs = d["refs"].as_array().unwrap();
    assert_eq!(refs.len(), 2, "{d}");
    assert!(refs.iter().any(|r| r["kind"] == "pr" && r["url"] == pr));
    assert_eq!(d["blockedBy"].as_array().unwrap().len(), 2, "{d}");

    let (err, m) = call(
        "artifact",
        json!({ "name": "x", "location": "y", "project": "ZZZZ" }),
    )
    .await;
    assert!(err && m == "no project called ZZZZ", "{m}");

    let (err, m) = call(
        "project_stage",
        json!({ "project": "BOOK", "stage": "bogus" }),
    )
    .await;
    let m = m.as_str().unwrap();
    assert!(
        err && m.starts_with("no stage bogus") && m.contains("building"),
        "{m}"
    );
    assert!(!m.contains("constraint"), "{m}");
    let (err, m) = call(
        "project_stage",
        json!({ "project": "BOOK", "stage": "abandoned" }),
    )
    .await;
    assert!(err && !m.as_str().unwrap().contains("SQLState"), "{m}");

    let (_, r) = call(
        "checkin",
        json!({ "remote": "git@github.com:x/unknown.git" }),
    )
    .await;
    let msg = r["message"].as_str().unwrap();
    assert!(
        msg.contains("checkin again with project") && !msg.contains("place_add"),
        "{msg}"
    );
}

#[tokio::test]
async fn mcp_ranks_and_cleans_up() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let call = |name: &'static str, args: Value| {
        let (app, token, sid) = (c.app.clone(), token.clone(), sid.clone());
        async move { tool(&app, &token, &sid, name, args).await }
    };
    // A new task goes to the top of its project.
    let (_, made) = call(
        "capture",
        // In the same milestone as the other: one that is due soon goes before rank.
        json!({ "text": "Fresh idea", "project": "BOOK", "milestone": "Order the print" }),
    )
    .await;
    let key = made["key"].as_str().unwrap().to_owned();
    let (_, next) = call("whats_next", json!({ "project": "BOOK", "limit": 50 })).await;
    assert_eq!(keys(&next["items"])[0], key, "{next}");
    // Move it below the other ready task, then back above it.
    let other = keys(&next["items"])[1].clone();
    let (err, r) = call("update", json!({ "task": key, "after": other })).await;
    assert!(!err, "{r}");
    let (_, next) = call("whats_next", json!({ "project": "BOOK", "limit": 50 })).await;
    assert_eq!(keys(&next["items"])[..2], [other.clone(), key.clone()]);
    call("update", json!({ "task": key, "before": other })).await;
    let (_, next) = call("whats_next", json!({ "project": "BOOK", "limit": 50 })).await;
    assert_eq!(keys(&next["items"])[..2], [key.clone(), other.clone()]);

    // Links, places and artifacts can be removed.
    call(
        "link",
        json!({ "task": key, "url": "https://github.com/o/r/pull/9" }),
    )
    .await;
    let (err, _) = call(
        "unlink",
        json!({ "task": key, "url": "https://github.com/o/r/pull/9" }),
    )
    .await;
    assert!(!err);
    let (_, d) = call("get", json!({ "task": key })).await;
    assert_eq!(d["refs"], json!([]));
    let (err, _) = call("unlink", json!({ "task": key, "url": "https://nope" })).await;
    assert!(err);
    call(
        "artifact",
        json!({ "task": key, "name": "proof.pdf", "location": "/tmp/proof.pdf" }),
    )
    .await;
    let (err, m) = call(
        "artifact_remove",
        json!({ "project": "BOOK", "artifact": "proof.pdf" }),
    )
    .await;
    assert!(!err, "{m}");

    // An ephemeral check-in keeps the remote, not the sandbox path.
    call(
        "checkin",
        json!({ "project": "BOOK", "remote": "git@github.com:me/book.git",
        "path": "/home/user/book", "device": "cloud", "ephemeral": true }),
    )
    .await;
    let (_, w) = call("where", json!({ "project": "BOOK" })).await;
    let places = w["places"].as_array().unwrap();
    assert!(
        places.iter().any(|p| p["location"] == "github.com/me/book"),
        "{w}"
    );
    assert!(
        !places.iter().any(|p| p["location"] == "/home/user/book"),
        "{w}"
    );
    // A wrong device path can be dropped on its own.
    call(
        "place_add",
        json!({ "project": "BOOK", "kind": "local", "location": "/Users/me/book",
        "device": "cloud", "path": "/Users/me/book" }),
    )
    .await;
    call(
        "place_add",
        json!({ "project": "BOOK", "kind": "local", "location": "/Users/me/book",
        "device": "MacBook", "path": "/Users/me/book" }),
    )
    .await;
    let (err, r) = call(
        "place_remove",
        json!({ "project": "BOOK", "location": "/Users/me/book", "device": "cloud" }),
    )
    .await;
    assert!(!err, "{r}");
    let (_, w) = call("where", json!({ "project": "BOOK" })).await;
    let p = w["places"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["location"] == "/Users/me/book")
        .unwrap()
        .clone();
    assert_eq!(p["paths"], json!({ "MacBook": "/Users/me/book" }));
    let (err, _) = call(
        "place_remove",
        json!({ "project": "BOOK", "location": "git@github.com:me/book.git" }),
    )
    .await;
    assert!(!err);

    // Delete needs the key typed back.
    let (err, m) = call("delete_task", json!({ "task": key, "confirm": "BOOK-1" })).await;
    assert!(err && m.as_str().unwrap().contains(&key), "{m}");
    let (err, r) = call(
        "delete_task",
        json!({ "task": key, "confirm": key.to_lowercase() }),
    )
    .await;
    assert!(!err, "{r}");
    let (err, _) = call("get", json!({ "task": key })).await;
    assert!(err);

    // Only a set-aside project can be deleted.
    let (err, m) = call(
        "delete_project",
        json!({ "project": "BOOK", "confirm": "BOOK" }),
    )
    .await;
    assert!(err && m.as_str().unwrap().contains("building"), "{m}");
    let (_, sp) = call(
        "capture",
        json!({ "text": "Throwaway idea", "kind": "spark" }),
    )
    .await;
    let sk = sp["spark"]["key"].as_str().unwrap().to_owned();
    let (err, r) = call("delete_project", json!({ "project": sk, "confirm": sk })).await;
    assert!(!err, "{r}");
    let (_, list) = call("projects", json!({})).await;
    assert!(!keys(&list).contains(&sk));

    // Deleting needs a write token too.
    let (_, ro) = c
        .call(
            "POST",
            "/api/tokens",
            Some(json!({ "name": "ro", "scope": "read" })),
        )
        .await;
    let (err, _) = tool(
        &c.app,
        ro["token"].as_str().unwrap(),
        &sid,
        "delete_project",
        json!({ "project": "BOT", "confirm": "BOT" }),
    )
    .await;
    assert!(err);
}
