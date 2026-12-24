//! Live updates: who is told about which change, and what it takes to connect.
use super::*;
use ::live::{Live, connect, fixtures::Sent};

fn with_live(live: Option<Live>, url: &str) -> Router {
    router(App {
        db: Db(Arc::new(Pg::new(url))),
        url: URL.into(),
        import: None,
        live,
        push: None,
        github: None,
        trackers: None,
        ctx_cache: Default::default(),
        free: false,
    })
}

/// Open a tab the way the browser does.
async fn open(c: &Client, live: &Live, name: &str) {
    let (s, t) = c.call("POST", "/api/live", None).await;
    assert_eq!(s, StatusCode::OK, "{t}");
    assert_eq!(t["url"], "wss://live.example.com/live");
    let ticket = t["ticket"].as_str().unwrap();
    assert!(connect(&*live.store, ticket, name).await.unwrap());
}

fn told(sent: &Sent) -> Vec<(String, Value)> {
    std::mem::take(&mut *sent.log.lock().unwrap())
}

#[tokio::test]
async fn open_tabs_hear_about_their_own_workspace_only() {
    let Some((mut a, token, sid)) = mcp_client().await else {
        return;
    };
    let mut b = signed_in().await.unwrap();
    let (live, sent) = ::live::fixtures::live();
    let url = std::env::var("PIVOT_TEST_PG").unwrap();
    a.app = with_live(Some(live.clone()), &url);
    b.app = a.app.clone();
    open(&a, &live, "a-tab").await;
    open(&b, &live, "b-tab").await;
    assert!(told(&sent).is_empty(), "connecting is not a change");

    // An agent's change reaches A's tab. The snapshot then has the change and its version.
    let (err, made) = tool(
        &a.app,
        &token,
        &sid,
        "capture",
        json!({ "text": "From an agent", "project": "TIDE" }),
    )
    .await;
    assert!(!err, "{made}");
    assert_eq!(
        told(&sent),
        [("a-tab".into(), json!({ "v": 1, "from": null }))]
    );
    let (_, snap) = a.call("GET", "/api/snapshot", None).await;
    assert_eq!(snap["version"], 1);
    by_key(&snap["issues"], made["key"].as_str().unwrap());

    // Reading and refused calls say nothing.
    tool(&a.app, &token, &sid, "whats_next", json!({})).await;
    tool(&a.app, &token, &sid, "start", json!({ "task": "TIDE-999" })).await;
    a.call("GET", "/api/home", None).await;
    a.call(
        "PATCH",
        &format!("/api/issues/{}", Uuid::new_v4()),
        Some(json!({ "summary": "x" })),
    )
    .await;
    assert!(told(&sent).is_empty());

    // A change in a tab names the tab, so it can skip its own.
    let req = Request::builder()
        .method("PATCH")
        .uri("/api/me")
        .header("content-type", "application/json")
        .header("x-pivot-tab", "tab-7")
        .extension(b.who.clone().unwrap())
        .body(Body::from(json!({ "workStyle": "Solo" }).to_string()))
        .unwrap();
    assert_eq!(b.app.clone().oneshot(req).await.unwrap().status(), 200);
    assert_eq!(
        told(&sent),
        [("b-tab".into(), json!({ "v": 1, "from": "tab-7" }))]
    );
    assert_eq!(a.call("GET", "/api/live", None).await.1["version"], 1);
}

#[tokio::test]
async fn open_tabs_hear_when_an_agent_first_connects() {
    let Some(mut c) = signed_in().await else {
        return;
    };
    let (live, sent) = ::live::fixtures::live();
    c.app = with_live(Some(live.clone()), &std::env::var("PIVOT_TEST_PG").unwrap());
    let new = json!({ "name": "Claude Code", "scope": "read" });
    let (_, t) = c.call("POST", "/api/tokens", Some(new)).await;
    let token = t["token"].as_str().unwrap();
    open(&c, &live, "tab").await;
    assert!(told(&sent).is_empty());

    // Its first request, though it only reads; the second is nothing new.
    for heard in [1, 0] {
        tool(&c.app, token, "", "whats_next", json!({})).await;
        assert_eq!(told(&sent).len(), heard);
    }
    let (_, list) = c.call("GET", "/api/tokens", None).await;
    assert!(list[0]["lastUsedAt"].is_string(), "{list}");
}

#[tokio::test]
async fn a_known_account_reconnects_without_the_database() {
    let Some(mut c) = signed_in().await else {
        return;
    };
    let (live, _) = ::live::fixtures::live();
    c.app = with_live(Some(live.clone()), &std::env::var("PIVOT_TEST_PG").unwrap());
    open(&c, &live, "first").await;

    // A new Lambda instance, and a database that can't answer.
    c.app = with_live(Some(live.clone()), "postgres://nobody@127.0.0.1:1/none");
    open(&c, &live, "second").await;
    assert_eq!(c.call("GET", "/api/live", None).await.0, StatusCode::OK);
    let (s, _) = c.call("GET", "/api/snapshot", None).await;
    assert!(s.is_server_error(), "everything else still needs it");
}

#[tokio::test]
async fn live_needs_a_sign_in_and_may_be_off() {
    let Some(mut c) = signed_in().await else {
        return;
    };
    let url = std::env::var("PIVOT_TEST_PG").unwrap();
    c.app = with_live(None, &url);
    assert_eq!(
        c.call("POST", "/api/live", None).await,
        (StatusCode::OK, json!({}))
    );
    c.app = with_live(Some(::live::fixtures::live().0), &url);
    c.who = None;
    for m in ["GET", "POST"] {
        assert_eq!(
            c.call(m, "/api/live", None).await.0,
            StatusCode::UNAUTHORIZED
        );
    }
}
