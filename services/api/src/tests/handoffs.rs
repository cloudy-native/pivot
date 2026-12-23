//! What one session leaves for the next, and what passes between agents and
//! the human: sessions on one connection, steps and answers, quiet and taken
//! tasks, ready work, and a standup and search that stay readable.
use super::*;

async fn session(c: &Client, token: &str, name: &str) -> String {
    let (_, sid, _) = mcp(
        &c.app,
        token,
        None,
        json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": name, "version": "1" } } }),
    )
    .await;
    sid.unwrap()
}

macro_rules! call {
    ($c:expr, $token:expr, $sid:expr, $name:expr, $args:tt) => {{
        let (err, v) = tool(&$c.app, &$token, &$sid, $name, json!($args)).await;
        assert!(!err, "{}: {v}", $name);
        v
    }};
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

#[tokio::test]
async fn a_step_reaches_the_human_and_the_answer_comes_back() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let key =
        call!(c, token, sid, "capture", { "project": "RECIPE", "text": "Pick a database" })["key"]
            .clone();
    call!(c, token, sid, "start", { "task": key });
    let (err, _) = tool(
        &c.app,
        &token,
        &sid,
        "answer",
        json!({ "task": key, "answer": "x" }),
    )
    .await;
    assert!(err, "nothing was asked");
    let asked = call!(c, token, sid, "needs_you", { "task": key, "where": "Decide",
        "step": "SQLite or Postgres?", "choices": ["SQLite", "Postgres"] });
    assert_eq!(asked["needsStep"], "SQLite or Postgres?");
    let (err, _) = tool(
        &c.app,
        &token,
        &sid,
        "needs_you",
        json!({ "task": key, "where": "Decide",
        "step": "?", "choices": ["1", "2", "3", "4", "5"] }),
    )
    .await;
    assert!(err);

    let st = call!(c, token, sid, "standup", {});
    let step = by_key(&st["needsYou"], key.as_str().unwrap());
    assert_eq!(step["step"], "SQLite or Postgres?");
    assert_eq!(step["choices"], json!(["SQLite", "Postgres"]));
    let b = call!(c, token, sid, "checkin", { "project": "RECIPE" });
    assert_eq!(
        by_key(&b["needsYou"], key.as_str().unwrap())["step"],
        "SQLite or Postgres?"
    );

    // Answered in the app: one call, which also leaves a note.
    let id = call!(c, token, sid, "get", { "task": key })["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let answer = json!({ "status": "ready", "answered": { "step": "SQLite or Postgres?", "answer": "Postgres" } });
    let (s, saved) = c
        .call("PATCH", &format!("/api/issues/{id}"), Some(answer.clone()))
        .await;
    assert_eq!(s, StatusCode::OK, "{saved}");
    assert_eq!(
        (&saved["needsStep"], &saved["needsChoices"]),
        (&json!(""), &json!([]))
    );
    // Undone and redone, it still says so once.
    let back = json!({ "status": "needs_you", "needsWhere": "Decide", "needsStep": "SQLite or Postgres?",
        "needsChoices": ["SQLite", "Postgres"], "answered": null });
    let (_, undone) = c
        .call("PATCH", &format!("/api/issues/{id}"), Some(back))
        .await;
    assert_eq!(
        (&undone["needsStep"], &undone["answered"]),
        (&json!("SQLite or Postgres?"), &Value::Null)
    );
    c.call("PATCH", &format!("/api/issues/{id}"), Some(answer))
        .await;
    let d = call!(c, token, sid, "get", { "task": key });
    let notes: Vec<_> = d["comments"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["kind"] == "note")
        .collect();
    assert_eq!(notes.len(), 1, "{d}");
    assert_eq!(
        notes[0]["body"],
        "**Answered** Postgres\n**Step** SQLite or Postgres?"
    );

    let b = call!(c, token, sid, "checkin", { "project": "RECIPE" });
    let a = by_key(&b["answered"], key.as_str().unwrap());
    assert_eq!(a["answer"], "Postgres");
    assert!(a["at"].is_string());
    // Whoever starts it gets the answer, once.
    let r = call!(c, token, sid, "start", { "task": key });
    assert_eq!(r["answered"]["answer"], "Postgres");
    let b = call!(c, token, sid, "checkin", { "project": "RECIPE" });
    assert_eq!(b["answered"], json!([]));

    // Told to the agent instead: a log entry of its session.
    call!(c, token, sid, "needs_you", { "task": key, "where": "Mac", "step": "Sign the build" });
    let r = call!(c, token, sid, "answer", { "task": key, "answer": "Done" });
    assert_eq!(r["status"], "ready");
    let d = call!(c, token, sid, "get", { "task": key });
    let last = d["comments"].as_array().unwrap().last().unwrap();
    assert_eq!(
        (&last["kind"], &last["sessionId"]),
        (&json!("log"), &json!(sid))
    );
}

#[tokio::test]
async fn doing_tasks_say_where_they_stopped_and_who_has_them() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let key =
        call!(c, token, sid, "capture", { "project": "RECIPE", "text": "Shared work" })["key"]
            .clone();
    let k = key.as_str().unwrap();
    call!(c, token, sid, "checkin", { "project": "RECIPE", "branch": "feat/x", "device": "MacBook" });
    let r = call!(c, token, sid, "start", { "task": key });
    assert!(r.get("warning").is_none(), "{r}");
    call!(c, token, sid, "log", { "task": key, "did": "Half", "next": "Merge PR 5" });
    call!(c, token, sid, "log", { "task": key, "found": "Nothing new" });
    call!(c, token, sid, "link", { "task": key, "url": "https://github.com/o/r/pull/5" });
    // Its own session may start it again.
    let r = call!(c, token, sid, "start", { "task": key });
    assert!(r.get("warning").is_none(), "{r}");

    let other = session(&c, &token, "codex").await;
    let b = call!(c, token, other, "checkin", { "project": "RECIPE" });
    let doing = by_key(&b["doing"], k);
    assert_eq!(doing["next"], "Merge PR 5");
    assert_eq!(doing["prs"], json!(["https://github.com/o/r/pull/5"]));
    assert_eq!(doing["quietDays"], 0);
    let r = call!(c, token, other, "start", { "task": key });
    let w = r["warning"].as_str().unwrap();
    assert!(
        w.contains("test 1") && w.contains("MacBook") && w.contains("feat/x"),
        "{w}"
    );
    assert!(r["heldBy"]["lastActivity"].is_string());

    // The demo has a task quiet for longer; the standup shows both.
    let st = call!(c, token, other, "standup", {});
    assert_eq!(by_key(&st["doing"], k)["project"], "Recipe agent");
    assert!(
        st["doing"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["quietDays"].as_i64().unwrap() >= 3),
        "{}",
        st["doing"]
    );

    // Once the session with it wraps up, it is free.
    call!(c, token, other, "wrap_up", { "summary": "Left it" });
    let r = call!(c, token, sid, "start", { "task": key });
    assert!(r.get("warning").is_none(), "{r}");
}

#[tokio::test]
async fn ready_work_is_free_to_start_and_in_one_order() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let p = call!(c, token, sid, "capture", { "text": "Order", "kind": "spark" })["spark"]["key"]
        .clone();
    call!(c, token, sid, "project_stage", { "project": p, "stage": "building" });
    let low = call!(c, token, sid, "capture", { "project": p, "text": "Plain" })["key"].clone();
    let urgent = call!(c, token, sid, "capture", { "project": p, "text": "Urgent", "priority": "high" })["key"].clone();
    call!(c, token, sid, "capture", { "project": p, "text": "Newest, waits", "priority": "highest", "blockedBy": [low] });
    let top =
        call!(c, token, sid, "capture", { "project": p, "text": "Top of the list" })["key"].clone();
    let want = [&urgent, &top, &low].map(|k| k.as_str().unwrap().to_owned());

    let n = call!(c, token, sid, "whats_next", { "project": p });
    assert_eq!(keys(&n["items"]), want);
    assert_eq!(n["blocked"], 1);
    let b = call!(c, token, sid, "checkin", { "project": p });
    assert_eq!(keys(&b["next"]), want);
    assert_eq!(b["blocked"], 1);
    // The blocker is done: the task is free.
    call!(c, token, sid, "done", { "task": low });
    let n = call!(c, token, sid, "whats_next", { "project": p });
    assert_eq!(
        (n["items"].as_array().unwrap().len(), &n["blocked"]),
        (3, &json!(0))
    );
    // Checking in to a paused project still shows its work; the list across projects doesn't.
    call!(c, token, sid, "project_stage", { "project": p, "stage": "paused", "note": "later" });
    assert_eq!(
        call!(c, token, sid, "checkin", { "project": p })["next"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        call!(c, token, sid, "whats_next", { "project": p })["items"],
        json!([])
    );
}

#[tokio::test]
async fn standup_stays_small_and_search_says_what_it_left_out() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let long = "Long brief. ".repeat(500);
    call!(c, token, sid, "project_update", { "project": "TIDE", "brief": long, "rules": long });
    let st = call!(c, token, sid, "standup", {});
    assert!(!st.to_string().contains("Long brief"));
    let tide = by_key(&st["projects"], "TIDE");
    assert!(
        tide["open"].as_i64().unwrap() > 0 && tide["nextMilestone"]["name"] == "2.0.0",
        "{tide}"
    );
    // The app's own Home still gets them.
    let (_, h) = c.call("GET", "/api/home", None).await;
    assert!(h.to_string().contains("Long brief"));

    let s = call!(c, token, sid, "search", { "project": "TIDE", "limit": 3 });
    assert_eq!(s["items"].as_array().unwrap().len(), 3);
    assert_eq!(s["total"], 17, "{s}");
    let key = call!(c, token, sid, "capture", { "project": "TIDE", "text": "Faster start" })["key"]
        .clone();
    call!(c, token, sid, "log", { "task": key, "found": "Lazy loading the wavetables did not help" });
    let s = call!(c, token, sid, "search", { "text": "faster WAVETABLES" });
    assert_eq!(
        (keys(&s["items"]), &s["total"]),
        (vec![key.as_str().unwrap().to_owned()], &json!(1))
    );
    let s = call!(c, token, sid, "search", { "text": "zebra wavetables" });
    assert_eq!((&s["items"], &s["total"]), (&json!([]), &json!(0)));
}
