//! Agent sessions: check in, work, wrap up.
use super::*;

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
    assert_eq!(init["result"]["serverInfo"]["name"], "stephen");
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
        "params": { "uri": "stephen://project/TIDE/rules" } }),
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

#[tokio::test]
async fn each_check_in_after_a_wrap_up_is_its_own_session() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let first = call!(c, token, sid, "checkin", { "project": "CHESS", "branch": "one" });
    assert_eq!(first["lastSession"], Value::Null, "{first}");
    assert_eq!(first["sessionId"], sid.as_str());
    call!(c, token, sid, "wrap_up", { "summary": "First stop: net trained" });

    // The client still sends the first id.
    let second =
        call!(c, token, sid, "checkin", { "project": "CHESS", "branch": "two", "model": "m2" });
    let id = second["sessionId"].as_str().unwrap().to_owned();
    assert_ne!(id, sid);
    let last = &second["lastSession"];
    assert_eq!(last["summary"], "First stop: net trained");
    assert_eq!(
        (&last["agent"], &last["branch"]),
        (&json!("test 1"), &json!("one"))
    );
    assert!(last["endedAt"].is_string());

    let key = call!(c, token, sid, "capture", { "project": "CHESS", "text": "Second session's task" })["key"].clone();
    call!(c, token, sid, "log", { "task": key, "did": "x" });
    call!(c, token, sid, "link", { "task": key, "url": "https://github.com/o/r/pull/3" });
    let d = call!(c, token, sid, "get", { "task": key });
    assert_eq!(d["comments"][0]["sessionId"], id.as_str());
    assert_eq!(d["refs"][0]["sessionId"], id.as_str());
    let end = call!(c, token, sid, "wrap_up", { "summary": "Second stop" });
    assert_eq!(end["session"]["id"], id.as_str());
    assert_eq!(end["session"]["agent"], "test 1", "the connection's agent");

    // Hanging up afterwards ends nothing twice and wipes nothing.
    let req = Request::builder()
        .method("DELETE")
        .uri("/mcp")
        .header("authorization", format!("Bearer {token}"))
        .header("mcp-session-id", &sid)
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        c.app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let project = by_key(&snap["projects"], "CHESS")["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (_, list) = c
        .call("GET", &format!("/api/projects/{project}/sessions"), None)
        .await;
    let said: Vec<_> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|s| (s["summary"].as_str().unwrap(), s["endedAt"].is_string()))
        .collect();
    assert_eq!(
        said,
        [("Second stop", true), ("First stop: net trained", true)]
    );
}
