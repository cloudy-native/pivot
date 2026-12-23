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
    assert!(task["log"].to_string().contains("red seal"), "{r}");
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
    let url = std::env::var("RELAY_TEST_PG").unwrap();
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
