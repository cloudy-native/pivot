//! Limits for a stack strangers can sign up to: length caps, a Free workspace's quotas, and agent calls that are
//! refused before they reach the database.
use super::*;

fn free_app(url: &str) -> Router {
    let (live, _) = ::live::fixtures::live();
    router(App {
        db: Db(Arc::new(Pg::new(url))),
        url: URL.into(),
        import: None,
        live: Some(live),
        push: None,
        github: None,
        trackers: None,
        ctx_cache: Default::default(),
        free: true,
    })
}

/// A signed-in client whose workspace is on the Free plan, on a Free stack, with the demo projects.
async fn free_client() -> Option<Client> {
    free_from(signed_in().await?).await
}

async fn free_from(c: Client) -> Option<Client> {
    let url = std::env::var("PIVOT_TEST_PG").ok()?;
    let db = Db(Arc::new(Pg::new(&url)));
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let me = snap["me"].as_str().expect("snapshot names me").to_owned();
    db.query(
        "UPDATE workspaces SET plan = 'free' WHERE id = (SELECT workspace_id FROM members WHERE id = CAST(:me AS uuid))",
        &[("me", Some(me))],
    )
    .await
    .unwrap();
    Some(Client {
        app: free_app(&url),
        who: c.who,
    })
}

#[tokio::test]
async fn text_past_its_cap_is_refused_with_the_field_named() {
    let Some(c) = signed_in().await else { return };
    let (s, e) = c
        .call(
            "POST",
            "/api/projects",
            Some(json!({ "name": "x".repeat(201) })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    assert_eq!(e["message"], "invalid name");

    let (_, p) = c
        .call("POST", "/api/projects", Some(json!({ "name": "Capped" })))
        .await;
    let issue = |labels: Value| {
        c.call(
            "POST",
            "/api/issues",
            Some(json!({ "projectId": p["id"], "summary": "Labels", "labels": labels })),
        )
    };
    let many: Vec<String> = (0..21).map(|i| format!("l{i}")).collect();
    let (s, e) = issue(json!(many)).await;
    assert_eq!(
        (s, e["message"].as_str()),
        (StatusCode::BAD_REQUEST, Some("invalid labels"))
    );
    let (s, e) = issue(json!(["y".repeat(51)])).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    let (s, e) = issue(json!(["fine", "also-fine"])).await;
    assert_eq!(s, StatusCode::CREATED, "{e}");

    let checks: Vec<Value> = (0..31)
        .map(|i| json!({ "text": format!("check {i}") }))
        .collect();
    let (s, e) = c
        .call(
            "PATCH",
            &format!("/api/issues/{}", e["id"].as_str().unwrap()),
            Some(json!({ "doneWhen": checks })),
        )
        .await;
    assert_eq!(
        (s, e["message"].as_str()),
        (StatusCode::BAD_REQUEST, Some("done when is too long"))
    );
}

#[tokio::test]
async fn a_body_over_half_a_megabyte_is_refused() {
    let Some(c) = signed_in().await else { return };
    let body = json!({ "name": "z".repeat(600 * 1024) }).to_string();
    let req = Request::builder()
        .method("POST")
        .uri("/api/projects")
        .header("content-type", "application/json")
        .extension(c.who.clone().unwrap())
        .body(Body::from(body))
        .unwrap();
    let res = c.app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn a_free_workspace_has_quotas_and_says_how_to_lift_them() {
    let Some(c) = free_client().await else { return };
    // The demo projects don't count; three active projects of one's own do.
    let mut ids = Vec::new();
    for n in 0..4 {
        let (s, p) = c
            .call(
                "POST",
                "/api/projects",
                Some(json!({ "name": format!("Real {n}") })),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "Spark projects are free: {p}");
        ids.push(p["id"].as_str().unwrap().to_owned());
    }
    let build = |id: &str| {
        let path = format!("/api/projects/{id}");
        let c = &c;
        async move {
            c.call("PATCH", &path, Some(json!({ "stage": "building" })))
                .await
        }
    };
    for id in &ids[..3] {
        let (s, e) = build(id).await;
        assert_eq!(s, StatusCode::OK, "{e}");
    }
    let (s, e) = build(&ids[3]).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{e}");
    let m = e["message"].as_str().unwrap();
    assert!(
        m.contains("allows 3 projects") && m.contains("own Pivot stack"),
        "{m}"
    );

    // Three agent connections.
    for n in 0..3 {
        let (s, t) = c
            .call(
                "POST",
                "/api/tokens",
                Some(json!({ "name": format!("t{n}") })),
            )
            .await;
        assert!(s.is_success(), "{t}");
    }
    let (s, e) = c
        .call("POST", "/api/tokens", Some(json!({ "name": "t3" })))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{e}");
    assert!(
        e["message"]
            .as_str()
            .unwrap()
            .contains("3 agent connections"),
        "{e}"
    );

    // The Jira import and GitHub need your own stack.
    let (s, _) = c
        .call(
            "PUT",
            "/api/import/jira/connection",
            Some(json!({ "site": "x.atlassian.net", "email": "a@b.c", "token": "t" })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = c
        .call(
            "POST",
            "/api/github/connect",
            Some(json!({ "org": "", "login": "me" })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_workspace_on_its_own_stack_has_no_quotas() {
    let Some(c) = signed_in().await else { return };
    for n in 0..5 {
        let (_, p) = c
            .call(
                "POST",
                "/api/projects",
                Some(json!({ "name": format!("Own {n}") })),
            )
            .await;
        let (s, e) = c
            .call(
                "PATCH",
                &format!("/api/projects/{}", p["id"].as_str().unwrap()),
                Some(json!({ "stage": "building" })),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{e}");
    }
}

/// Neither check needs the database: the address below goes nowhere.
#[tokio::test]
async fn junk_tokens_and_too_many_calls_never_reach_the_database() {
    let app = free_app("postgres://nobody@127.0.0.1:1/none");
    let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
    let junk = [
        "nope".to_owned(),
        "pvt_123".to_owned(),
        format!("pvt_{}", "g".repeat(64)),
        format!("pvtr_{}", "a".repeat(64)),
    ];
    for junk in &junk {
        let (s, _, b) = mcp(&app, junk, None, ping.clone()).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED, "{junk}: {b}");
    }

    let token = format!("pvt_{}", "a".repeat(64));
    for _ in 0..60 {
        let (s, _, _) = mcp(&app, &token, None, ping.clone()).await;
        assert_ne!(s, StatusCode::TOO_MANY_REQUESTS);
    }
    let (s, _, b) = mcp(&app, &token, None, ping.clone()).await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS, "{b}");
    assert!(
        b["message"]
            .as_str()
            .unwrap()
            .contains("60 agent calls a minute"),
        "{b}"
    );
    // Another token has its own count.
    let (s, _, _) = mcp(&app, &format!("pvt_{}", "b".repeat(64)), None, ping).await;
    assert_ne!(s, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn a_free_workspace_holds_300_tasks_besides_the_demo() {
    let Some(c) = signed_in_empty().await else {
        return;
    };
    let c = free_from(c).await.unwrap();
    let (s, b) = c.call("POST", "/api/demo", None).await;
    assert_eq!(s, StatusCode::NO_CONTENT, "the demo fits on Free: {b}");
    let (_, p) = c
        .call("POST", "/api/projects", Some(json!({ "name": "Busy" })))
        .await;
    let new = || {
        c.call(
            "POST",
            "/api/issues",
            Some(json!({ "projectId": p["id"], "summary": "One more" })),
        )
    };
    for n in 0..300 {
        let (s, e) = new().await;
        assert_eq!(s, StatusCode::CREATED, "task {n}: {e}");
    }
    let (s, e) = new().await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{e}");
    assert!(
        e["message"].as_str().unwrap().contains("allows 300 tasks"),
        "{e}"
    );
}
