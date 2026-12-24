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
    // Another session is refused, and told who has it.
    let (err, w) = tool(&c.app, &token, &other, "start", json!({ "task": key })).await;
    assert!(err, "{w}");
    let w = w.as_str().unwrap();
    assert!(
        w.contains("test 1")
            && w.contains("MacBook")
            && w.contains("feat/x")
            && w.contains("takeOver"),
        "{w}"
    );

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

    // Told to by the human, it takes the task over; the log says from whom.
    let r = call!(c, token, other, "start", { "task": key, "takeOver": true });
    assert_eq!(r["claimed"], true, "{r}");
    assert_eq!(r["tookOverFrom"]["branch"], "feat/x", "{r}");
    let d = call!(c, token, other, "get", { "task": key });
    let last = d["comments"].as_array().unwrap().last().unwrap();
    assert!(
        last["body"]
            .as_str()
            .unwrap()
            .contains("taking it over from test 1"),
        "{last}"
    );
    // Now the first session is the one refused.
    let (err, _) = tool(&c.app, &token, &sid, "start", json!({ "task": key })).await;
    assert!(err);

    // Once the session with it wraps up, it is free.
    call!(c, token, other, "wrap_up", { "summary": "Left it" });
    let r = call!(c, token, sid, "start", { "task": key });
    assert!(
        r.get("warning").is_none() && r.get("tookOverFrom").is_none(),
        "{r}"
    );
}

#[tokio::test]
async fn of_two_sessions_starting_at_once_one_wins() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    call!(c, token, sid, "checkin", { "project": "RECIPE" });
    let other = session(&c, &token, "codex").await;
    call!(c, token, other, "checkin", { "project": "RECIPE" });
    for n in 0..5 {
        let key = call!(c, token, sid, "capture", { "project": "RECIPE", "text": format!("Race {n}") })["key"].clone();
        let (a, b) = tokio::join!(
            tool(&c.app, &token, &sid, "start", json!({ "task": key })),
            tool(&c.app, &token, &other, "start", json!({ "task": key })),
        );
        assert!(a.0 != b.0, "exactly one start wins: {a:?} {b:?}");
    }
}

#[tokio::test]
async fn leaving_doing_lets_go_of_the_claim() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    call!(c, token, sid, "checkin", { "project": "RECIPE" });
    let key = call!(c, token, sid, "capture", { "project": "RECIPE", "text": "Hand back" })["key"]
        .clone();
    call!(c, token, sid, "start", { "task": key });
    call!(c, token, sid, "update", { "task": key, "status": "ready" });
    let other = session(&c, &token, "codex").await;
    call!(c, token, other, "checkin", { "project": "RECIPE" });
    let r = call!(c, token, other, "start", { "task": key });
    assert!(r.get("tookOverFrom").is_none(), "{r}");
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
    let id = call!(c, token, sid, "get", { "task": key })["id"].clone();
    let path = format!("/api/issues/{}", id.as_str().unwrap());
    let (status, _) = c
        .call("PATCH", &path, Some(json!({ "labels": ["Audio"] })))
        .await;
    assert!(status.is_success());
    let s = call!(c, token, sid, "search", { "text": "faster audio" });
    assert_eq!(s["total"], 1, "a label is searched too: {s}");
    let s = call!(c, token, sid, "search", { "text": "zebra wavetables" });
    assert_eq!((&s["items"], &s["total"]), (&json!([]), &json!(0)));
}

#[tokio::test]
async fn a_claim_lapses_after_an_hour_with_nothing_on_the_task() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    call!(c, token, sid, "checkin", { "project": "RECIPE" });
    let key = call!(c, token, sid, "capture", { "project": "RECIPE", "text": "Gone quiet" })["key"]
        .clone();
    call!(c, token, sid, "start", { "task": key });
    let id = call!(c, token, sid, "get", { "task": key })["id"]
        .as_str()
        .unwrap()
        .to_owned();
    // Two hours pass with nothing from the session on this task.
    let admin = Db(Arc::new(Pg::new(std::env::var("PIVOT_TEST_PG").unwrap())));
    for sql in [
        "UPDATE issues SET claimed_at = claimed_at - interval '2 hours' WHERE id = CAST(:id AS uuid)",
        "UPDATE changes SET at = at - interval '2 hours' WHERE issue_id = CAST(:id AS uuid)",
    ] {
        admin.query(sql, &[("id", Some(id.clone()))]).await.unwrap();
    }
    let other = session(&c, &token, "codex").await;
    call!(c, token, other, "checkin", { "project": "RECIPE" });
    let r = call!(c, token, other, "start", { "task": key });
    assert_eq!(r["claimed"], true, "{r}");
    assert!(
        r.get("tookOverFrom").is_none(),
        "a lapsed claim needs no takeover: {r}"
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

/// A milestone can be changed and closed by name, and a new name never passes unnoticed.
#[tokio::test]
async fn milestones_over_mcp() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let run = |name: &'static str, args: Value| tool(&c.app, &token, &sid, name, args);
    let (err, m) = run(
        "milestone_add",
        json!({ "project": "TIDE", "name": "2.1", "description": "MIDI learn works", "due": "2031-03-01" }),
    )
    .await;
    assert!(!err, "{m}");
    assert_eq!(m["description"], "MIDI learn works");
    let (err, e) = run("milestone_add", json!({ "project": "TIDE", "name": "2.1" })).await;
    assert!(err && e.to_string().contains("milestone_update"), "{e}");

    let (err, m) = run(
        "milestone_update",
        json!({ "project": "TIDE", "milestone": "2.1", "name": "2.1.0", "due": "" }),
    )
    .await;
    assert!(!err, "{m}");
    assert_eq!((&m["name"], &m["due"]), (&json!("2.1.0"), &Value::Null));
    assert_eq!(m["description"], "MIDI learn works", "left alone");
    let (_, m) = run(
        "milestone_update",
        json!({ "project": "TIDE", "milestone": "2.1.0", "state": "done" }),
    )
    .await;
    assert!(m["closedAt"].is_string(), "{m}");
    let (_, m) = run(
        "milestone_update",
        json!({ "project": "TIDE", "milestone": "2.1.0", "state": "open" }),
    )
    .await;
    assert_eq!(m["closedAt"], Value::Null, "{m}");

    // A name it doesn't know is refused, with the ones it does.
    let (err, e) = run(
        "milestone_update",
        json!({ "project": "TIDE", "milestone": "2.2", "state": "done" }),
    )
    .await;
    assert!(err && e.to_string().contains("2.1.0"), "{e}");
    let (err, _) = run(
        "milestone_update",
        json!({ "project": "TIDE", "milestone": "2.1.0" }),
    )
    .await;
    assert!(err, "nothing to change");

    let (_, t) = run(
        "capture",
        json!({ "project": "TIDE", "text": "x", "milestone": "2.1.0" }),
    )
    .await;
    assert!(t.get("newMilestone").is_none(), "{t}");
    let (_, t) = run("update", json!({ "task": t["key"], "milestone": "2,1,0" })).await;
    assert_eq!(t["newMilestone"], "2,1,0", "{t}");

    // An artifact goes with its task's milestone, and closing one says what is left in it.
    let (err, a) = run(
        "artifact",
        json!({ "task": t["key"], "name": "Beta", "location": "https://example.com/b", "kind": "build" }),
    )
    .await;
    assert!(!err, "{a}");
    let (_, m) = run(
        "milestone_update",
        json!({ "project": "TIDE", "milestone": "2,1,0", "state": "done" }),
    )
    .await;
    assert_eq!(m["openTasks"][0]["key"], t["key"], "{m}");
    assert_eq!(m["artifacts"][0]["name"], "Beta", "{m}");
}

/// The standup says which milestones need a decision, and how far each one is.
#[tokio::test]
async fn standup_speaks_up_about_milestones() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let day = "2031-05-10";
    let add = async |name: &str, due: &str| call!(c, token, sid, "milestone_add", { "project": "RECIPE", "name": name, "due": due });
    add("late", "2031-05-07").await;
    add("soon", "2031-05-16").await;
    add("far", "2031-06-30").await;
    add("finished", "2031-07-30").await;
    for (m, n) in [("late", 2), ("soon", 1), ("far", 1), ("finished", 1)] {
        for _ in 0..n {
            let t = call!(c, token, sid, "capture", { "project": "RECIPE", "text": "x", "milestone": m });
            if m == "finished" {
                call!(c, token, sid, "done", { "task": t["key"] });
            }
        }
    }
    let gone =
        call!(c, token, sid, "capture", { "project": "RECIPE", "text": "x", "milestone": "soon" });
    call!(c, token, sid, "drop", { "task": gone["key"], "reason": "no" });

    let st = call!(c, token, sid, "standup", { "day": day });
    let whys: Vec<_> = st["recommendations"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["project"] == "Recipe agent" && r["milestone"].is_string())
        .map(|r| r["why"].as_str().unwrap())
        .collect();
    assert_eq!(
        whys,
        [
            "late was due 3 days ago with 2 tasks open",
            "soon is due in 6 days with 1 task open",
            "every task of finished is done"
        ]
    );
    let soon = st["milestones"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["name"] == "soon")
        .unwrap();
    assert_eq!(soon["dueIn"], 6);
    assert_eq!(
        soon["progress"],
        json!({ "total": 1, "done": 0, "active": 0, "waiting": 0, "rest": 1 })
    );
}

/// Agents work toward the milestone that is due: it is counted at check-in, comes first in what's next, and can be searched.
#[tokio::test]
async fn agents_work_toward_a_milestone() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let p =
        call!(c, token, sid, "capture", { "kind": "spark", "text": "Lighthouse" })["spark"]["key"]
            .clone();
    call!(c, token, sid, "project_stage", { "project": p, "stage": "building" });
    for (name, due) in [("Late", "2020-01-31"), ("Far", "2099-01-31")] {
        call!(c, token, sid, "milestone_add", { "project": p, "name": name, "due": due });
    }
    // New tasks go on top, so by rank alone the order is plain, far, late, urgent.
    let add = async |text: &str, more: Value| {
        let mut b = json!({ "project": p, "text": text });
        b.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        call!(c, token, sid, "capture", b)["key"].clone()
    };
    add("urgent", json!({ "priority": "high" })).await;
    add("late", json!({ "milestone": "Late" })).await;
    add("far", json!({ "milestone": "Far" })).await;
    add("plain", json!({})).await;

    let next = call!(c, token, sid, "whats_next", { "project": p });
    let order: Vec<_> = next["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["summary"].as_str().unwrap())
        .collect();
    assert_eq!(order, ["urgent", "late", "plain", "far"]);
    assert_eq!(next["items"][1]["milestone"], "Late");
    assert_eq!(next["items"][1]["due"], "2020-01-31");
    assert_eq!(next["items"][2]["milestone"], Value::Null);

    let brief = call!(c, token, sid, "checkin", { "project": p });
    assert_eq!(brief["milestones"][0]["name"], "Late", "{brief}");
    assert_eq!(brief["milestones"][0]["progress"]["rest"], 1);
    assert!(brief["milestones"][0]["dueIn"].as_i64().unwrap() < 0);

    let hits = call!(c, token, sid, "search", { "project": p, "milestone": "late" });
    assert_eq!(
        (&hits["total"], &hits["items"][0]["summary"]),
        (&json!(1), &json!("late")),
        "{hits}"
    );
    assert_eq!(hits["items"][0]["milestone"], "Late");
    let (err, e) = tool(
        &c.app,
        &token,
        &sid,
        "search",
        json!({ "project": p, "milestone": "Lat" }),
    )
    .await;
    assert!(err && e.to_string().contains("Late"), "{e}");
}
