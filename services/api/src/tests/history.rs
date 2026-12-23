//! The history (0013_changes.sql, db/src/changes.rs): every change leaves an
//! entry with who made it, and an agent can ask what changed.
use super::*;

/// The history of one task or project, oldest first, as (kind, action, fields).
async fn entries(c: &Client, query: &str) -> Vec<Value> {
    let (s, v) = c.call("GET", &format!("/api/changes?{query}"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let mut rows = v["changes"].as_array().unwrap().clone();
    rows.reverse();
    rows
}

fn told(rows: &[Value]) -> Vec<String> {
    rows.iter()
        .map(|r| {
            let fields: Vec<String> = r["fields"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| {
                    format!(
                        "{} {} > {}",
                        f["field"].as_str().unwrap(),
                        f["from"],
                        f["to"]
                    )
                })
                .collect();
            format!(
                "{} {} {}",
                r["kind"].as_str().unwrap(),
                r["action"].as_str().unwrap(),
                fields.join(", ")
            )
            .trim()
            .to_owned()
        })
        .collect()
}

async fn made(c: &Client, path: &str, body: Value) -> String {
    let (s, v) = c.call("POST", path, Some(body)).await;
    assert!(s.is_success(), "{path}: {v}");
    v["id"].as_str().unwrap().to_owned()
}

async fn ok(c: &Client, method: &str, path: &str, body: Option<Value>) {
    let (s, v) = c.call(method, path, body).await;
    assert!(s.is_success(), "{method} {path}: {s} {v}");
}

#[tokio::test]
async fn a_task_keeps_its_history() {
    let Some(c) = signed_in_empty().await else {
        return;
    };
    let p = made(&c, "/api/projects", json!({ "name": "Tide", "key": "TI" })).await;
    let q = made(&c, "/api/projects", json!({ "name": "Other", "key": "OT" })).await;
    let i = made(
        &c,
        "/api/issues",
        json!({ "projectId": p, "summary": "Pump", "status": "ready" }),
    )
    .await;
    let j = made(
        &c,
        "/api/issues",
        json!({ "projectId": p, "summary": "Hose" }),
    )
    .await;
    let path = format!("/api/issues/{i}");
    ok(
        &c,
        "PATCH",
        &path,
        Some(json!({ "status": "doing", "summary": "Pump in" })),
    )
    .await;
    // The same again changes nothing, so says nothing.
    ok(&c, "PATCH", &path, Some(json!({ "status": "doing" }))).await;
    ok(
        &c,
        "POST",
        &format!("{path}/comments"),
        Some(json!({ "body": "Fits" })),
    )
    .await;
    ok(&c, "PUT", &format!("{path}/blocks/{j}"), None).await;
    ok(
        &c,
        "POST",
        &format!("{path}/refs"),
        Some(json!({ "url": "https://example.com/1" })),
    )
    .await;
    // A refused change is rolled back, history and all.
    let (s, _) = c
        .call("PATCH", &path, Some(json!({ "status": "nonsense" })))
        .await;
    assert!(s.is_client_error());

    let rows = entries(&c, &format!("issue={i}")).await;
    assert_eq!(
        told(&rows),
        [
            r#"task created status null > "ready""#,
            r#"task changed title "Pump" > "Pump in", status "ready" > "doing""#,
            "note created",
            "block created",
            r#"link created url null > "https://example.com/1""#,
        ]
    );
    assert!(
        rows.iter()
            .all(|r| r["via"] == "app" && r["key"] == "TI-1" && r["memberId"].is_string()),
        "{rows:?}"
    );
    assert_eq!(rows[3]["title"], "TI-2 Hose");
    // The blocked task tells it too.
    let other = entries(&c, &format!("issue={j}")).await;
    assert_eq!(other.last().unwrap()["kind"], "block");

    // Deleting leaves one entry, not one for each note and link; undo leaves one.
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let was = snap["issues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == i.as_str())
        .unwrap();
    ok(&c, "DELETE", &path, None).await;
    ok(&c, "PUT", &path, Some(was.clone())).await;
    let rows = entries(&c, &format!("issue={i}")).await;
    assert_eq!(
        told(&rows)[5..],
        ["task deleted", r#"task restored status null > "doing""#]
    );

    // Moving it shows on both projects.
    ok(&c, "PATCH", &path, Some(json!({ "projectId": q }))).await;
    for id in [&p, &q] {
        let rows = entries(&c, &format!("project={id}")).await;
        let last = rows.last().unwrap();
        assert_eq!(last["fromProjectId"], p.as_str());
        assert!(
            told(&rows)
                .last()
                .unwrap()
                .contains(r#"project "Tide" > "Other""#),
            "{rows:?}"
        );
    }

    // Pages meet without a gap or a repeat.
    let all = entries(&c, "").await;
    let (mut paged, mut before) = (Vec::new(), String::new());
    loop {
        let (_, v) = c
            .call("GET", &format!("/api/changes?limit=2{before}"), None)
            .await;
        paged.extend(v["changes"].as_array().unwrap().clone());
        let Some(next) = v["next"].as_str() else {
            break;
        };
        before = format!("&before={next}");
    }
    paged.reverse();
    assert_eq!(paged, all);
}

#[tokio::test]
async fn projects_tokens_and_merges_are_recorded() {
    let Some(c) = signed_in_empty().await else {
        return;
    };
    let p = made(&c, "/api/projects", json!({ "name": "Tide", "key": "TI" })).await;
    let q = made(&c, "/api/projects", json!({ "name": "Other", "key": "OT" })).await;
    ok(
        &c,
        "PATCH",
        &format!("/api/projects/{p}"),
        Some(json!({ "brief": "Why", "stage": "building" })),
    )
    .await;
    made(&c, "/api/tracks", json!({ "projectId": p, "name": "Hull" })).await;
    made(
        &c,
        "/api/milestones",
        json!({ "projectId": p, "name": "Beta" }),
    )
    .await;
    made(
        &c,
        "/api/issues",
        json!({ "projectId": p, "summary": "Pump" }),
    )
    .await;
    let (_, t) = c
        .call("POST", "/api/tokens", Some(json!({ "name": "Laptop" })))
        .await;
    ok(
        &c,
        "DELETE",
        &format!("/api/tokens/{}", t["id"].as_str().unwrap()),
        None,
    )
    .await;
    ok(
        &c,
        "POST",
        &format!("/api/projects/{p}/merge"),
        Some(json!({ "into": q })),
    )
    .await;

    let all = entries(&c, "").await;
    let lines = told(&all);
    let has = |s: &str| assert!(lines.iter().any(|l| l.starts_with(s)), "{s}: {lines:#?}");
    has(r#"project created stage null > "#);
    has("project changed ");
    has("track created");
    has("milestone created");
    has(r#"token created scope null > "write""#);
    has("token revoked");
    has(r#"project merged project "Tide" > "Other""#);
    assert!(
        !all.iter()
            .any(|r| r.to_string().contains(t["token"].as_str().unwrap())),
        "never the secret"
    );

    // Deleting a project is one entry, whatever was in it, and it outlives it.
    let n = all.len();
    ok(
        &c,
        "PATCH",
        &format!("/api/projects/{q}"),
        Some(json!({ "stage": "abandoned", "stageNote": "Done with it" })),
    )
    .await;
    ok(&c, "DELETE", &format!("/api/projects/{q}"), None).await;
    let rows = entries(&c, &format!("project={q}")).await;
    assert_eq!(told(&rows).last().unwrap(), "project deleted");
    assert_eq!(entries(&c, "").await.len(), n + 2);
}

#[tokio::test]
async fn an_agent_can_ask_what_changed() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let call = |name: &'static str, args: Value| {
        let (app, token, sid) = (c.app.clone(), token.clone(), sid.clone());
        async move { tool(&app, &token, &sid, name, args).await }
    };
    call("checkin", json!({ "project": "TIDE" })).await;
    // Demo projects aren't anyone's changes.
    let (err, r) = call("changes", json!({ "project": "TIDE" })).await;
    assert!(!err, "{r}");
    assert_eq!(r["totals"]["changes"], 0, "{r}");

    let (_, t) = call(
        "capture",
        json!({ "text": "Seal the pump", "project": "TIDE", "status": "ready" }),
    )
    .await;
    let key = t["key"].as_str().unwrap().to_owned();
    call("start", json!({ "task": key })).await;
    call("log", json!({ "task": key, "did": "Tried the red seal" })).await;
    call("done", json!({ "task": key })).await;
    let (_, gone) = call("capture", json!({ "text": "Old idea", "project": "TIDE" })).await;
    let gone = gone["key"].as_str().unwrap().to_owned();
    call("delete_task", json!({ "task": gone, "confirm": gone })).await;
    call("wrap_up", json!({ "summary": "Pump sealed" })).await;

    let (err, r) = call("changes", json!({ "project": "TIDE", "since": "Monday" })).await;
    assert!(!err, "{r}");
    let task = r["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["key"] == key.as_str())
        .unwrap();
    assert_eq!(task["created"], true, "{r}");
    assert_eq!(task["status"]["to"], "done", "{r}");
    assert_eq!(task["by"], json!(["test 1"]), "the agent's own name");
    assert!(
        task["log"].is_null(),
        "said once, in the session that wrote it: {r}"
    );
    let did = &r["sessions"][0]["tasks"][0];
    assert_eq!(did["key"], key.as_str(), "{r}");
    assert!(did["log"].to_string().contains("red seal"), "{r}");
    assert_eq!(r["totals"]["done"], 1);
    assert!(
        !r["tasks"].to_string().contains("Old idea"),
        "came and went: {r}"
    );
    assert_eq!(r["sessions"][0]["summary"], "Pump sealed", "{r}");
    assert!(
        r["note"].as_str().unwrap().contains("History starts"),
        "{r}"
    );
    // Other projects are quiet.
    let (_, r) = call(
        "changes",
        json!({ "project": "BOOK", "since": "yesterday" }),
    )
    .await;
    assert_eq!(r["totals"]["tasks"], 0, "{r}");

    // A task's full history, by key, also once it is gone.
    let (_, r) = call("changes", json!({ "task": gone })).await;
    assert_eq!(r["changes"][0]["action"], "deleted", "{r}");
    assert_eq!(r["changes"][0]["via"], "agent");
    assert_eq!(r["changes"][0]["sessionId"], sid.as_str());
    let (err, _) = call("changes", json!({ "task": "NOPE-1" })).await;
    assert!(err);
    let (err, r) = call("changes", json!({ "since": "whenever" })).await;
    assert!(
        err && r
            .as_str()
            .unwrap()
            .contains("can't read \"whenever\" as a time"),
        "{r}"
    );

    // Reading it needs no more than a read-only token.
    let (_, ro) = c
        .call(
            "POST",
            "/api/tokens",
            Some(json!({ "name": "ro", "scope": "read" })),
        )
        .await;
    let (err, r) = tool(
        &c.app,
        ro["token"].as_str().unwrap(),
        &sid,
        "changes",
        json!({}),
    )
    .await;
    assert!(!err, "{r}");
}

/// Days are the human's days, and a weekday is the last one before today.
#[tokio::test]
async fn times_are_read_as_people_say_them() {
    let Some(_) = signed_in_empty().await else {
        return;
    };
    let url = std::env::var("PIVOT_TEST_PG").unwrap();
    let db = Db(Arc::new(Pg::new(&url)));
    for tz in ["Asia/Bangkok", "America/Los_Angeles", "UTC"] {
        let wrong = db
            .query(
                "WITH t AS (SELECT CAST(date_trunc('day', now() AT TIME ZONE :tz) AS timestamp) AS today),
                   d AS (SELECT n, today, (today - n * interval '1 day') AT TIME ZONE :tz AS at,
                     trim(to_char(today - n * interval '1 day', 'day')) AS name FROM t, generate_series(1, 7) n)
                 SELECT CAST(jsonb_agg(name) AS text) FROM d WHERE history_time(name, :tz, false) <> at
                   OR history_time(left(name, 3), :tz, false) <> at
                   OR history_time('since last ' || initcap(name), :tz, false) IS DISTINCT FROM at
                   OR history_time(name, :tz, true) <> (today - (n - 1) * interval '1 day') AT TIME ZONE :tz
                   OR history_time(to_char(today - n * interval '1 day', 'YYYY-MM-DD'), :tz, false) <> at
                   OR history_time('today', :tz, false) <> today AT TIME ZONE :tz
                   OR history_time('3d', :tz, false) <> now() - interval '3 days'
                   OR history_time('2 hours ago', :tz, false) <> now() - interval '2 hours'
                   OR history_time('2026-12-21T09:00:00.000Z', :tz, false) <> CAST('2026-12-21 09:00:00+00' AS timestamptz)
                   OR history_time('2026-12-21 09:00', 'Asia/Bangkok', false) <> CAST('2026-12-21 02:00:00+00' AS timestamptz)",
                &[("tz", Some(tz.to_owned()))],
            )
            .await
            .unwrap();
        assert_eq!(wrong, None, "{tz}");
    }
}

#[tokio::test]
async fn everything_can_be_exported() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    tool(
        &c.app,
        &token,
        &sid,
        "log",
        json!({ "task": "TIDE-1", "did": "Exported" }),
    )
    .await;
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let tide = snap["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["key"] == "TIDE")
        .unwrap();
    let id = tide["id"].as_str().unwrap();
    for part in [
        "projects",
        "tracks",
        "milestones",
        "tasks",
        "notes",
        "links",
        "places",
        "artifacts",
        "sessions",
        "history",
    ] {
        for only in [String::new(), format!("&project={id}")] {
            let (s, v) = c
                .call("GET", &format!("/api/export?part={part}{only}"), None)
                .await;
            assert_eq!(s, StatusCode::OK, "{part}: {v}");
            let n = v["items"].as_array().unwrap().len();
            match (part, only.is_empty()) {
                ("projects", false) => assert_eq!(n, 1),
                ("tasks", true) => assert_eq!(n, snap["issues"].as_array().unwrap().len()),
                ("notes" | "history" | "tasks", _) => assert!(n > 0, "{part}"),
                _ => {}
            }
            assert_eq!(v["next"], Value::Null);
        }
    }
    let (_, v) = c.call("GET", "/api/export?part=tasks", None).await;
    assert!(v["items"][0]["blockedBy"].is_array());
    let last = v["items"].as_array().unwrap().last().unwrap()["id"].clone();
    let (_, v) = c
        .call(
            "GET",
            &format!("/api/export?part=tasks&after={}", last.as_str().unwrap()),
            None,
        )
        .await;
    assert_eq!(v["items"], json!([]));
    let (s, v) = c.call("GET", "/api/export?part=api_tokens", None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
}

/// Another connection by an agent: its session id.
async fn connect(c: &Client, token: &str, name: &str, version: &str) -> String {
    let req = Request::builder()
        .method("POST")
        .uri("/mcp")
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
                "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": name, "version": version } } })
            .to_string(),
        ))
        .unwrap();
    let res = c.app.clone().oneshot(req).await.unwrap();
    res.headers()["mcp-session-id"].to_str().unwrap().to_owned()
}

/// Move a session and all it did into the past.
async fn age(sid: &str, hours: i32) {
    let db = Db(Arc::new(Pg::new(&std::env::var("PIVOT_TEST_PG").unwrap())));
    for sql in [
        "WITH x AS (UPDATE sessions SET started_at = started_at - CAST(:h AS integer) * interval '1 hour',
           ended_at = ended_at - CAST(:h AS integer) * interval '1 hour' WHERE id = CAST(:s AS uuid) RETURNING 1)
         SELECT CAST(count(*) AS text) FROM x",
        "WITH x AS (UPDATE changes SET at = at - CAST(:h AS integer) * interval '1 hour'
           WHERE session_id = CAST(:s AS uuid) RETURNING 1) SELECT CAST(count(*) AS text) FROM x",
    ] {
        db.query(
            sql,
            &[("h", Some(hours.to_string())), ("s", Some(sid.to_owned()))],
        )
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn sessions_tell_what_they_did() {
    let Some((c, token, idle)) = mcp_client().await else {
        return;
    };
    let call = |sid: &str, name: &'static str, args: Value| {
        let (app, token, sid) = (c.app.clone(), token.clone(), sid.to_owned());
        async move {
            let (err, r) = tool(&app, &token, &sid, name, args).await;
            assert!(!err, "{name}: {r}");
            r
        }
    };
    let get = |path: String| {
        let c = &c;
        async move {
            let (s, v) = c.call("GET", &path, None).await;
            assert_eq!(s, StatusCode::OK, "{path}: {v}");
            v
        }
    };
    ok(&c, "DELETE", "/api/demo", None).await;
    let p = made(&c, "/api/projects", json!({ "name": "Hull", "key": "HU" })).await;
    let q = made(&c, "/api/projects", json!({ "name": "Mast", "key": "MA" })).await;
    let task =
        |text: &'static str, project: &'static str| json!({ "text": text, "project": project });

    // One that wrapped up, five hours ago.
    let first = connect(&c, &token, "claude-code", "2.1.357-ccs.sha.0a1b2c").await;
    call(&first, "checkin", json!({ "project": "HU" })).await;
    let a = call(&first, "capture", task("Seal the pump", "HU")).await["key"].clone();
    call(
        &first,
        "log",
        json!({ "task": a, "did": "Tried the red seal" }),
    )
    .await;
    call(&first, "done", json!({ "task": a })).await;
    call(
        &first,
        "artifact",
        json!({ "task": a, "name": "rc1", "location": "s3://b/rc1", "kind": "build" }),
    )
    .await;
    call(
        &first,
        "artifact",
        json!({ "task": a, "name": "Notes", "location": "notes.md", "kind": "doc" }),
    )
    .await;
    call(
        &first,
        "wrap_up",
        json!({ "summary": "Pump sealed", "costUsd": 1.25 }),
    )
    .await;
    age(&first, 5).await;
    // One that went quiet three hours ago, waiting for the person.
    let quiet = connect(&c, &token, "claude-code", "2.1.357").await;
    call(&quiet, "checkin", json!({ "project": "HU" })).await;
    let b = call(&quiet, "capture", task("Pick a colour", "HU")).await["key"].clone();
    call(
        &quiet,
        "needs_you",
        json!({ "task": b, "step": "Red or blue?", "where": "Decide" }),
    )
    .await;
    age(&quiet, 3).await;
    // One still going, on another project, and one that only connected.
    let going = connect(&c, &token, "some-robot", "7").await;
    call(&going, "checkin", json!({ "project": "MA" })).await;
    let m = call(&going, "capture", task("Step the mast", "MA")).await["key"].clone();

    // One call answers "what did each session do?".
    let r = call(&going, "changes", json!({ "since": "yesterday" })).await;
    let told: Vec<_> = r["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["agent"].as_str().unwrap(),
                s["project"].as_str().unwrap(),
                s["state"].as_str().unwrap(),
                &s["tasks"][0]["key"],
            )
        })
        .collect();
    assert_eq!(
        told,
        [
            ("some-robot 7", "MA", "running", &m),
            ("Claude Code", "HU", "stopped", &b),
            ("Claude Code", "HU", "wrapped", &a),
        ],
        "{r}"
    );
    assert_eq!(r["sessions"][2]["summary"], "Pump sealed");
    assert_eq!(
        r["sessions"][2]["other"].as_array().unwrap().len(),
        2,
        "{r}"
    );
    assert!(!r.to_string().contains(&idle), "it did nothing");
    let w = &r["waits"][0];
    assert_eq!((&w["key"], &w["until"]), (&b, &Value::Null), "{r}");

    // Page by page, the same sessions and no repeats.
    let one = call(
        &going,
        "changes",
        json!({ "since": "yesterday", "limit": 1 }),
    )
    .await;
    let two = call(
        &going,
        "changes",
        json!({ "since": "yesterday", "limit": 1, "before": one["next"] }),
    )
    .await;
    let three = call(
        &going,
        "changes",
        json!({ "since": "yesterday", "limit": 1, "before": two["next"] }),
    )
    .await;
    let paged: Vec<_> = [&one, &two, &three]
        .iter()
        .map(|r| &r["sessions"][0]["tasks"][0]["key"])
        .collect();
    assert_eq!(paged, [&m, &b, &a]);
    assert!(three["next"].is_null() && two["tasks"].is_null(), "{two}");

    // By whom, and what kind.
    let count = |r: &Value, k: &str| r[k].as_array().unwrap().len();
    let r = call(&going, "changes", json!({ "by": "claude code" })).await;
    assert_eq!((count(&r, "sessions"), count(&r, "tasks")), (2, 2), "{r}");
    let r = call(&going, "changes", json!({ "by": "human" })).await;
    assert_eq!((count(&r, "sessions"), count(&r, "tasks")), (0, 0), "{r}");
    assert!(r["other"].to_string().contains("Mast"), "{r}");
    let r = call(&going, "changes", json!({ "kind": "builds" })).await;
    assert_eq!((count(&r, "sessions"), count(&r, "other")), (1, 0), "{r}");
    assert_eq!(r["sessions"][0]["other"][0]["title"], "rc1");
    assert_eq!(r["totals"]["other"], 1);
    let (err, r) = tool(
        &c.app,
        &token,
        &going,
        "changes",
        json!({ "kind": "nonsense" }),
    )
    .await;
    assert!(err && r.to_string().contains("finished"), "{r}");

    // Each number in the summary is what its filter finds.
    let v = get("/api/history".into()).await;
    let s = &v["summary"];
    assert_eq!(v["lastLooked"], Value::Null);
    assert_eq!(
        (&s["finished"], &s["builds"], &s["stopped"]),
        (&json!(1), &json!(1), &json!(1)),
        "{s}"
    );
    for (kind, sid) in [
        ("finished", &first),
        ("builds", &first),
        ("stopped", &quiet),
        ("waiting", &quiet),
    ] {
        let since = s["since"].as_str().unwrap();
        let f = get(format!("/api/history?kind={kind}&since={since}")).await;
        assert_eq!(
            (count(&f, "items"), &f["items"][0]["id"]),
            (1, &json!(sid)),
            "{kind}: {f}"
        );
    }
    // Home asks for the agents' sessions alone, with what each cost.
    let h = get("/api/history?since=yesterday&agents=true".into()).await;
    let told: Vec<_> = h["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (i["id"].as_str().unwrap(), &i["costUsd"]))
        .collect();
    assert_eq!(
        told,
        [
            (going.as_str(), &Value::Null),
            (&quiet, &Value::Null),
            (&first, &json!(1.25)),
        ],
        "{h}"
    );
    assert!(h.get("summary").is_none(), "{h}");
    // What they cost, by project: one of the three said, and the one that did nothing doesn't count.
    let spent = get("/api/costs".into()).await;
    assert_eq!(count(&spent, "weeks"), 8, "{spent}");
    let of = |project: &String| {
        let rows = spent["costs"].as_array().unwrap().iter();
        let rows: Vec<_> = rows
            .filter(|r| r["projectId"] == project.as_str())
            .collect();
        let sum = |k: &str| {
            rows.iter()
                .map(|r| r[k].as_f64().unwrap_or(0.0))
                .sum::<f64>()
        };
        assert!(
            rows.iter()
                .all(|r| spent["weeks"].as_array().unwrap().contains(&r["week"]))
        );
        (sum("usd"), sum("said"), sum("sessions"))
    };
    assert_eq!(
        (of(&p), of(&q)),
        ((1.25, 1.0, 2.0), (0.0, 0.0, 1.0)),
        "{spent}"
    );
    let unsaid = spent["costs"].as_array().unwrap().iter();
    let mut unsaid = unsaid.filter(|r| r["said"] == 0);
    assert!(unsaid.all(|r| r["usd"].is_null()), "{spent}");
    // The person's own doings stand between the sessions, one run for each project.
    let mine: Vec<_> = v["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["type"] == "human")
        .collect();
    let on = |id: &String| mine.iter().any(|i| i["projectId"] == id.as_str());
    assert!(on(&p) && on(&q), "{v}");

    // Standup says since when, and so does the wait once it is over.
    let since = |v: &Value| {
        v["needsYou"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["key"] == b)
            .unwrap()["since"]
            .clone()
    };
    let r = call(&going, "standup", json!({})).await;
    assert!(
        r["needsYou"]
            .as_array()
            .unwrap()
            .iter()
            .all(|n| n["since"].is_string()),
        "{r}"
    );
    assert_eq!(since(&r), w["since"]);
    call(&going, "done", json!({ "task": b })).await;
    let r = call(&going, "changes", json!({ "project": "HU" })).await;
    assert_eq!(r["waits"][0]["since"], w["since"], "{r}");
    assert!(r["waits"][0]["until"].is_string(), "{r}");

    // "Last looked" is the visit before this one, and coming straight back is the same visit.
    let r = call(&going, "changes", json!({ "since": "last looked" })).await;
    assert!(
        r["note"]
            .as_str()
            .unwrap()
            .contains("hasn't opened History"),
        "{r}"
    );
    ok(&c, "POST", "/api/history/seen", None).await;
    ok(&c, "POST", "/api/history/seen", None).await;
    assert_eq!(get("/api/history".into()).await["lastLooked"], Value::Null);
    let db = Db(Arc::new(Pg::new(&std::env::var("PIVOT_TEST_PG").unwrap())));
    db.query(
        "WITH x AS (UPDATE members SET history_open_at = now() - interval '4 hours'
           WHERE workspace_id = (SELECT workspace_id FROM projects WHERE id = CAST(:p AS uuid)) RETURNING 1)
         SELECT CAST(count(*) AS text) FROM x",
        &[("p", Some(p.clone()))],
    )
    .await
    .unwrap();
    let before = get("/api/history".into()).await["lastLooked"].clone();
    assert!(before.is_string());
    ok(&c, "POST", "/api/history/seen", None).await;
    let v = get("/api/history".into()).await;
    assert_eq!(v["lastLooked"], before);
    assert_eq!(v["summary"]["builds"], 0, "that was before: {v}");
    // A visit that lasts keeps counting from where it began.
    let v = get("/api/history?looked=2026-01-01T00:00:00.000Z".into()).await;
    assert_eq!(v["summary"]["builds"], 1, "{v}");
    let r = call(&going, "changes", json!({ "since": "since I last looked" })).await;
    assert_eq!((&r["since"], count(&r, "sessions")), (&before, 2), "{r}");
}
