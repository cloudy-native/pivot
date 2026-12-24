//! The MCP server itself: errors and addresses.
use super::*;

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
async fn tools_return_addresses_that_open_the_app() {
    let Some(mut c) = signed_in_empty().await else {
        return;
    };
    c.app = app(&std::env::var("PIVOT_TEST_PG").unwrap());
    let (_, t) = c
        .call("POST", "/api/tokens", Some(json!({ "name": "t" })))
        .await;
    let token = t["token"].as_str().unwrap();
    let p = json!({ "name": "Tank", "key": "TANK", "stage": "building" });
    c.call("POST", "/api/projects", Some(p)).await;
    let init = json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {} });
    let (_, sid, _) = mcp(&c.app, token, None, init).await;
    let sid = sid.unwrap();
    let call = async |name: &str, args: Value| {
        let (err, v) = tool(&c.app, token, &sid, name, args).await;
        assert!(!err, "{name}: {v}");
        v
    };
    let task = json!(format!("{URL}/t/TANK-1"));
    let made = call("capture", json!({ "project": "TANK", "text": "Fill it" })).await;
    assert_eq!(made["url"], task);
    assert_eq!(call("get", json!({ "task": "TANK-1" })).await["url"], task);
    assert_eq!(
        call("search", json!({ "text": "fill" })).await["items"][0]["url"],
        task
    );
    assert_eq!(call("whats_next", json!({})).await["items"][0]["url"], task);
    let brief = call("checkin", json!({ "project": "TANK" })).await;
    assert_eq!(brief["next"][0]["url"], task);
    assert_eq!(brief["project"]["url"], json!(format!("{URL}/p/TANK")));
    let spark = call("capture", json!({ "kind": "spark", "text": "A pond" })).await;
    let key = spark["spark"]["key"].as_str().unwrap();
    assert_eq!(spark["spark"]["url"], json!(format!("{URL}/p/{key}")));
}
