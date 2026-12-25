//! One workspace attacks another through every door: each REST route that
//! takes an id, and each MCP tool, called by B with A's ids, keys and session.
//! Nothing of A's may come back, and none of A's rows may change.
use super::*;

/// Every row A's workspace holds, in every table.
async fn dump(db: &Db, ws: &str) -> Value {
    let tables: Vec<String> = db::json(
        db.query(
            "SELECT CAST(json_agg(table_name ORDER BY table_name) AS text) FROM information_schema.columns
             WHERE table_schema = 'public' AND column_name = 'workspace_id'",
            &[],
        )
        .await
        .unwrap(),
    )
    .unwrap();
    let mut out = json!({});
    for t in tables {
        let rows = db
            .query(
                &format!("SELECT CAST(jsonb_agg(x ORDER BY CAST(x AS text)) AS text) FROM (SELECT to_jsonb(t) AS x FROM {t} t WHERE workspace_id = '{ws}') s"),
                &[],
            )
            .await
            .unwrap();
        out[&t] = rows.map_or(Value::Null, |r| serde_json::from_str(&r).unwrap());
    }
    out
}

struct Attack {
    a: Client,
    b: Client,
    b_token: String,
    a_session: String,
    b_session: String,
    db: Db,
    a_ws: String,
    /// In every text A wrote.
    marker: String,
    /// A's ids by name.
    ids: HashMap<&'static str, String>,
    /// B's own project and task.
    own_project: String,
    own_issue: String,
}

const KEY: &str = "ZSEC";

async fn a_workspace(url: &str, project: &str) -> Uuid {
    Db(Arc::new(Pg::new(url)))
        .query(
            "SELECT CAST(workspace_id AS text) FROM projects WHERE id = CAST(:p AS uuid)",
            &[("p", db::p(project))],
        )
        .await
        .unwrap()
        .unwrap()
        .parse()
        .unwrap()
}

async fn attack() -> Option<Attack> {
    let mut a = signed_in().await?;
    let url = std::env::var("PIVOT_TEST_PG").unwrap();
    let sealer = jira::seal::Sealer::new("api-test-secret-api-test-secret-api-test").unwrap();
    let keys = Arc::new(importer::StaticKeys(Arc::new(sealer)));
    a.app = router(App {
        import: Some(importer::Services {
            keys: keys.clone(),
            queue: Arc::new(Queued::default()),
            connect: importer::fixtures::Fixtures::new().connector(),
        }),
        github: Some(crate::github::GitHub {
            client: ::github::Client::new(Arc::new(::github::fixtures::Fake::default())),
            keys,
            live: ::live::fixtures::live().0,
        }),
        ..base(&url)
    });
    // B shares A's Lambda instance, and so its workspace cache.
    let mut b = signed_in().await?;
    b.app = a.app.clone();

    let marker = format!("hush{}", Uuid::new_v4().simple());
    let mut ids = HashMap::new();
    let make = async |c: &Client, method: &str, path: String, body: Value| {
        let (s, v) = c.call(method, &path, Some(body)).await;
        assert!(s.is_success(), "{method} {path}: {s} {v}");
        v
    };
    let id = |v: &Value| v["id"].as_str().unwrap().to_owned();
    let m = &marker;
    let p = id(&make(&a, "POST", "/api/projects".into(),
        json!({ "name": format!("Vault {m}"), "key": KEY, "stage": "building", "brief": m, "rules": m })).await);
    let t = id(&make(
        &a,
        "POST",
        "/api/tracks".into(),
        json!({ "projectId": p, "name": m }),
    )
    .await);
    let ms = id(&make(
        &a,
        "POST",
        "/api/milestones".into(),
        json!({ "projectId": p, "name": m }),
    )
    .await);
    let pl = id(&make(&a, "POST", "/api/places".into(),
        json!({ "projectId": p, "kind": "git", "location": "github.com/zsec/vault", "description": m })).await);
    let ar = id(&make(&a, "POST", "/api/artifacts".into(),
        json!({ "projectId": p, "name": "vault build", "kind": "build", "location": m, "description": m })).await);
    let i = id(&make(&a, "POST", "/api/issues".into(),
        json!({ "projectId": p, "summary": m, "description": m, "trackId": t, "milestoneId": ms, "status": "ready" })).await);
    let i2 = id(&make(
        &a,
        "POST",
        "/api/issues".into(),
        json!({ "projectId": p, "summary": m }),
    )
    .await);
    let gone = id(&make(
        &a,
        "POST",
        "/api/issues".into(),
        json!({ "projectId": p, "summary": m }),
    )
    .await);
    a.call("DELETE", &format!("/api/issues/{gone}"), None).await;
    make(
        &a,
        "POST",
        format!("/api/issues/{i}/comments"),
        json!({ "body": m }),
    )
    .await;
    let r = id(&make(
        &a,
        "POST",
        format!("/api/issues/{i}/refs"),
        json!({ "url": "https://example.com/zsec", "title": m }),
    )
    .await);
    a.call("PUT", &format!("/api/issues/{i}/blocks/{i2}"), None)
        .await;
    make(
        &a,
        "PUT",
        "/api/today".into(),
        json!({ "items": [{ "issueId": i }] }),
    )
    .await;
    make(
        &a,
        "PATCH",
        "/api/me".into(),
        json!({ "priorities": m, "workStyle": m }),
    )
    .await;
    make(
        &a,
        "PUT",
        "/api/import/jira/connection".into(),
        json!({ "site": "example", "email": "alice@example.com", "token": m }),
    )
    .await;
    let job = id(&make(
        &a,
        "POST",
        "/api/import/jira/jobs".into(),
        json!({ "projects": ["DIN"] }),
    )
    .await);
    // A connected GitHub, in an organization, so the person's own name is A's text too.
    let asked = json!({ "org": "zsec", "login": m });
    let form = make(&a, "POST", "/api/github/connect".into(), asked.clone()).await;
    let state = |form: &Value| {
        let url = form["url"].as_str().unwrap();
        url.split_once("state=").unwrap().1.to_owned()
    };
    make(
        &a,
        "POST",
        "/api/github/registered".into(),
        json!({ "code": "good-code", "state": state(&form) }),
    )
    .await;
    let mut tx = Db(Arc::new(Pg::new(&url)))
        .begin_ws(a_workspace(&url, &p).await)
        .await
        .unwrap();
    for sql in [
        "INSERT INTO github_prs (ref, url, title, state, waits)
         VALUES ('zsec/vault/pull/1', 'https://github.com/zsec/vault/pull/1', :m, 'open', true)",
        "INSERT INTO github_links (issue_id, ref) SELECT id, :m FROM issues WHERE key = 'ZSEC-1'",
        "INSERT INTO builds (issue_id, repo, workflow, kind, target)
         SELECT id, 'zsec/vault', 'ci.yml', 'ref', :m FROM issues WHERE key = 'ZSEC-1'",
        "INSERT INTO github_alerts (repo, kind, number, what, state, url, issue_id)
         SELECT 'zsec/vault', 'secret', 1, :m, 'open', 'https://github.com/zsec/vault', id FROM issues WHERE key = 'ZSEC-1'",
    ] {
        tx.exec(sql, &[("m", db::p(m))]).await.unwrap();
    }
    tx.commit().await.unwrap();
    let (_, d) = a
        .call("GET", &format!("/api/issues/{i}/detail"), None)
        .await;
    let build = id(&d["builds"][0]);
    // And a second one A has started and not finished.
    let form = make(&a, "POST", "/api/github/connect".into(), asked).await;
    let init = json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": { "clientInfo": { "name": m } } });
    let ta = make(&a, "POST", "/api/tokens".into(), json!({ "name": m })).await;
    let (_, sa, _) = mcp(&a.app, ta["token"].as_str().unwrap(), None, init).await;
    let tb = make(&b, "POST", "/api/tokens".into(), json!({ "name": "b" })).await;
    let b_token = tb["token"].as_str().unwrap().to_owned();
    let init = json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {} });
    let (_, sb, _) = mcp(&b.app, &b_token, None, init).await;
    let (_, snap) = b.call("GET", "/api/snapshot", None).await;
    let (_, sna) = a.call("GET", "/api/snapshot", None).await;
    let own = by_key(&snap["issues"], "TIDE-1");
    for (k, v) in [
        ("project", p.clone()),
        ("track", t),
        ("milestone", ms),
        ("place", pl),
        ("artifact", ar),
        ("issue", i),
        ("issue2", i2),
        ("trashed", gone),
        ("ref", r),
        ("build", build),
        ("job", job),
        ("token", id(&ta)),
        ("member", sna["me"].as_str().unwrap().to_owned()),
        ("session", sa.clone().unwrap()),
        ("github", state(&form)),
    ] {
        ids.insert(k, v);
    }
    let db = Db(Arc::new(Pg::new(&url)));
    let a_ws = a_workspace(&url, &p).await.to_string();
    Some(Attack {
        own_project: own["projectId"].as_str().unwrap().into(),
        own_issue: own["id"].as_str().unwrap().into(),
        a,
        b,
        b_token,
        a_session: sa.unwrap(),
        b_session: sb.unwrap(),
        db,
        a_ws,
        marker,
        ids,
    })
}

/// Routes with an id in the path, from the source, so a new one can't be missed.
fn id_routes() -> std::collections::BTreeSet<String> {
    [
        include_str!("../main.rs"),
        include_str!("../builds.rs"),
        include_str!("../github.rs"),
        include_str!("../routes.rs"),
        include_str!("../import.rs"),
        include_str!("../oauth.rs"),
    ]
    .iter()
    .flat_map(|s| s.split('"'))
    .filter(|s| s.starts_with("/api/") && s.contains('{'))
    .map(str::to_owned)
    .collect()
}

#[tokio::test]
async fn rest_gives_nothing_across_workspaces() {
    let Some(x) = attack().await else { return };
    let before = dump(&x.db, &x.a_ws).await;
    let id = |k: &str| x.ids[k].clone();
    let (own_p, own_i) = (&x.own_project, &x.own_issue);

    // (method, route, path ids, body)
    let mut calls: Vec<(&str, &str, Vec<String>, Option<Value>)> = vec![
        (
            "PATCH",
            "/api/issues/{id}",
            vec![id("issue")],
            Some(json!({ "summary": "x" })),
        ),
        (
            "PUT",
            "/api/issues/{id}",
            vec![id("issue")],
            Some(
                json!({ "id": id("issue"), "projectId": own_p, "key": "TIDE-900", "type": "task", "summary": "x",
                "status": "ready", "priority": "medium", "reporterId": id("member"), "rank": 1 }),
            ),
        ),
        // A's trash is A's.
        (
            "PUT",
            "/api/issues/{id}",
            vec![id("trashed")],
            Some(
                json!({ "id": id("trashed"), "projectId": id("project"), "key": "ZSEC-3", "type": "task", "summary": "x",
                "status": "ready", "priority": "medium", "reporterId": id("member"), "rank": 1 }),
            ),
        ),
        (
            "POST",
            "/api/issues/{id}/comments",
            vec![id("issue")],
            Some(json!({ "body": "x" })),
        ),
        ("GET", "/api/issues/{id}/detail", vec![id("issue")], None),
        (
            "POST",
            "/api/issues/{id}/refs",
            vec![id("issue")],
            Some(json!({ "url": "https://example.com/zsec", "title": "x" })),
        ),
        (
            "POST",
            "/api/issues/{id}/refs",
            vec![own_i.clone()],
            Some(json!({ "url": "https://example.com/1", "sessionId": id("session") })),
        ),
        (
            "DELETE",
            "/api/issues/{id}/refs/{ref}",
            vec![id("issue"), id("ref")],
            None,
        ),
        (
            "DELETE",
            "/api/issues/{id}/refs/{ref}",
            vec![own_i.clone(), id("ref")],
            None,
        ),
        (
            "POST",
            "/api/issues/{id}/builds",
            vec![id("issue")],
            Some(json!({ "workflow": "ci.yml", "ref": "main", "repository": "o/r" })),
        ),
        (
            "DELETE",
            "/api/issues/{id}/builds/{build}",
            vec![id("issue"), id("build")],
            None,
        ),
        (
            "DELETE",
            "/api/issues/{id}/builds/{build}",
            vec![own_i.clone(), id("build")],
            None,
        ),
        (
            "PUT",
            "/api/issues/{id}/blocks/{to}",
            vec![id("issue2"), id("issue")],
            None,
        ),
        (
            "PUT",
            "/api/issues/{id}/blocks/{to}",
            vec![own_i.clone(), id("issue")],
            None,
        ),
        (
            "PUT",
            "/api/issues/{id}/blocks/{to}",
            vec![id("issue"), own_i.clone()],
            None,
        ),
        (
            "PATCH",
            "/api/projects/{id}",
            vec![id("project")],
            Some(json!({ "name": "x" })),
        ),
        ("DELETE", "/api/projects/{id}", vec![id("project")], None),
        (
            "POST",
            "/api/projects/{id}/merge",
            vec![id("project")],
            Some(json!({ "into": own_p })),
        ),
        (
            "POST",
            "/api/projects/{id}/merge",
            vec![own_p.clone()],
            Some(json!({ "into": id("project") })),
        ),
        ("GET", "/api/projects/{id}/brief", vec![id("project")], None),
        (
            "PATCH",
            "/api/tracks/{id}",
            vec![id("track")],
            Some(json!({ "name": "x" })),
        ),
        (
            "PATCH",
            "/api/milestones/{id}",
            vec![id("milestone")],
            Some(json!({ "name": "x" })),
        ),
        (
            "PATCH",
            "/api/places/{id}",
            vec![id("place")],
            Some(json!({ "description": "x" })),
        ),
        ("DELETE", "/api/places/{id}", vec![id("place")], None),
        (
            "PATCH",
            "/api/artifacts/{id}",
            vec![id("artifact")],
            Some(json!({ "name": "x" })),
        ),
        ("DELETE", "/api/artifacts/{id}", vec![id("artifact")], None),
        ("DELETE", "/api/tokens/{id}", vec![id("token")], None),
        ("GET", "/api/import/jira/jobs/{id}", vec![id("job")], None),
        (
            "POST",
            "/api/import/jira/jobs/{id}/resume",
            vec![id("job")],
            None,
        ),
        // The end of a GitHub sign-up that A started.
        (
            "POST",
            "/api/github/registered",
            vec![],
            Some(json!({ "code": "good-code", "state": id("github") })),
        ),
        // B has no Jira connection of its own, and doesn't get A's.
        ("GET", "/api/import/jira/projects", vec![], None),
    ];
    // Creating inside A's project, or with an id A already uses.
    for (path, body) in [
        (
            "/api/issues",
            json!({ "projectId": id("project"), "summary": "x" }),
        ),
        (
            "/api/issues",
            json!({ "id": id("issue"), "projectId": own_p, "summary": "x" }),
        ),
        (
            "/api/projects",
            json!({ "id": id("project"), "name": "x", "key": "ZZZZ" }),
        ),
        (
            "/api/tracks",
            json!({ "projectId": id("project"), "name": "x" }),
        ),
        (
            "/api/milestones",
            json!({ "projectId": id("project"), "name": "x" }),
        ),
        // Collides with A's own place: must not merge into it.
        (
            "/api/places",
            json!({ "projectId": id("project"), "kind": "git", "location": "github.com/zsec/vault" }),
        ),
        (
            "/api/artifacts",
            json!({ "projectId": id("project"), "name": "x", "location": "x" }),
        ),
        (
            "/api/artifacts",
            json!({ "issueId": id("issue"), "name": "x", "location": "x" }),
        ),
    ] {
        calls.push(("POST", path, vec![], Some(body)));
    }
    calls.push((
        "PUT",
        "/api/today",
        vec![],
        Some(json!({ "items": [{ "issueId": id("issue") }] })),
    ));
    // Pointing B's own rows at A's.
    for (field, k) in [
        ("projectId", "project"),
        ("trackId", "track"),
        ("milestoneId", "milestone"),
        ("assigneeId", "member"),
        ("parentId", "issue"),
        ("supersededBy", "issue"),
    ] {
        calls.push((
            "PATCH",
            "/api/issues/{id}",
            vec![own_i.clone()],
            Some(json!({ field: id(k) })),
        ));
    }

    // Allowed to succeed, because they say nothing: lists come back empty
    // and deletes find nothing.
    let history = [
        format!("/api/changes?project={}", id("project")),
        format!("/api/changes?issue={}", id("issue")),
        format!("/api/history?project={}", id("project")),
        format!("/api/changes?issue={}", id("trashed")),
    ];
    let quiet: Vec<(&str, &str, Vec<String>, Option<Value>)> = vec![
        ("GET", "/api/issues/{id}/comments", vec![id("issue")], None),
        (
            "GET",
            "/api/projects/{id}/sessions",
            vec![id("project")],
            None,
        ),
        ("DELETE", "/api/issues/{id}", vec![id("issue")], None),
        (
            "DELETE",
            "/api/issues/{id}/blocks/{to}",
            vec![id("issue"), id("issue2")],
            None,
        ),
        ("GET", "/api/snapshot", vec![], None),
        ("GET", "/api/home", vec![], None),
        ("GET", "/api/standup", vec![], None),
        ("GET", "/api/today", vec![], None),
        ("GET", "/api/tokens", vec![], None),
        ("GET", "/api/import/jira", vec![], None),
        ("GET", "/api/changes", vec![], None),
        ("GET", "/api/history", vec![], None),
        ("GET", "/api/costs", vec![], None),
        ("GET", &history[0], vec![], None),
        ("GET", &history[1], vec![], None),
        ("GET", &history[2], vec![], None),
        ("GET", &history[3], vec![], None),
        ("DELETE", "/api/import/jira/connection", vec![], None),
        ("GET", "/api/github", vec![], None),
        (
            "POST",
            "/api/github/refresh",
            vec![],
            Some(json!({ "when": "now" })),
        ),
        ("DELETE", "/api/github", vec![], None),
    ];

    let mut tried = std::collections::BTreeSet::new();
    let n = calls.len();
    for (i, (method, route, ids, body)) in calls.into_iter().chain(quiet).enumerate() {
        if route.contains('{') {
            tried.insert(route.to_owned());
        }
        let mut path = route.to_owned();
        for v in ids {
            let (s, e) = (path.find('{').unwrap(), path.find('}').unwrap());
            path.replace_range(s..=e, &v);
        }
        let (s, v) = x.b.call(method, &path, body.clone()).await;
        let what = format!("{method} {route} {body:?}: {s} {v}");
        assert!(!v.to_string().contains(&x.marker), "leaked: {what}");
        if i < n {
            assert!(s.is_client_error(), "{what}");
        } else {
            assert!(s.is_success(), "{what}");
        }
    }
    assert_eq!(tried, id_routes(), "every route with an id is tried");
    // Every part of an export, whole and by A's project.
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
        for only in [String::new(), format!("&project={}", id("project"))] {
            let path = format!("/api/export?part={part}{only}");
            let (s, v) = x.b.call("GET", &path, None).await;
            assert!(s.is_success(), "{path}: {s} {v}");
            assert!(!v.to_string().contains(&x.marker), "leaked: {path}");
            if !only.is_empty() {
                assert_eq!(v["items"], json!([]), "{path}");
            }
        }
    }
    assert_eq!(dump(&x.db, &x.a_ws).await, before, "A's rows are untouched");
    // And A still sees them.
    let (_, d) =
        x.a.call("GET", &format!("/api/issues/{}/detail", id("issue")), None)
            .await;
    assert_eq!(d["summary"], x.marker);
}

#[tokio::test]
async fn mcp_gives_nothing_across_workspaces() {
    let Some(x) = attack().await else { return };
    let id = |k: &str| x.ids[k].clone();
    let (task, own) = (format!("{KEY}-1"), "TIDE-1");
    // Tools that name something of A's: all refused.
    let mut refused: Vec<(&str, Value)> = vec![
        (
            "checkin",
            json!({ "project": KEY, "remote": "https://github.com/x/y" }),
        ),
        ("whats_next", json!({ "project": KEY })),
        ("capture", json!({ "text": "x", "project": KEY })),
        (
            "capture",
            json!({ "text": "x", "project": "TIDE", "blockedBy": [task] }),
        ),
        ("plan_day", json!({ "items": [{ "task": task }] })),
        ("block", json!({ "task": own, "blocks": task })),
        ("drop", json!({ "task": own, "supersededBy": task })),
        ("update", json!({ "task": own, "before": task })),
        ("project_stage", json!({ "project": KEY, "stage": "spark" })),
        ("project_update", json!({ "project": KEY, "name": "x" })),
        ("track_add", json!({ "project": KEY, "name": "x" })),
        ("milestone_add", json!({ "project": KEY, "name": "x" })),
        (
            "milestone_update",
            json!({ "project": KEY, "milestone": "x", "state": "done" }),
        ),
        ("search", json!({ "project": KEY, "text": "" })),
        ("changes", json!({ "project": KEY })),
        ("changes", json!({ "task": task })),
        (
            "place_add",
            json!({ "project": KEY, "kind": "git", "location": "github.com/zsec/vault" }),
        ),
        ("where", json!({ "project": KEY })),
        (
            "artifact",
            json!({ "project": KEY, "name": "x", "location": "x" }),
        ),
        (
            "artifact",
            json!({ "task": task, "name": "x", "location": "x" }),
        ),
        ("merge_projects", json!({ "from": KEY, "into": "TIDE" })),
        ("merge_projects", json!({ "from": "TIDE", "into": KEY })),
        ("delete_project", json!({ "project": KEY, "confirm": KEY })),
        (
            "place_remove",
            json!({ "project": KEY, "location": "github.com/zsec/vault" }),
        ),
        (
            "artifact_remove",
            json!({ "project": KEY, "artifact": "vault build" }),
        ),
        (
            "artifact_remove",
            json!({ "project": "TIDE", "artifact": id("artifact") }),
        ),
        (
            "wrap_up",
            json!({ "summary": "x", "planTomorrow": [{ "task": task }] }),
        ),
    ];
    for t in [task.clone(), id("issue")] {
        refused.extend([
            ("get", json!({ "task": t })),
            ("start", json!({ "task": t })),
            ("log", json!({ "task": t, "did": "x" })),
            ("link", json!({ "task": t, "url": "https://example.com" })),
            ("needs_you", json!({ "task": t, "step": "x", "where": "x" })),
            ("answer", json!({ "task": t, "answer": "x" })),
            ("verify", json!({ "task": t })),
            ("done", json!({ "task": t })),
            ("drop", json!({ "task": t, "reason": "x" })),
            ("update", json!({ "task": t, "summary": "x" })),
            ("block", json!({ "task": t, "blocks": own })),
            (
                "wait_for_build",
                json!({ "task": t, "workflow": "ci.yml", "ref": "main", "repository": "o/r" }),
            ),
            ("delete_task", json!({ "task": t, "confirm": task })),
            (
                "unlink",
                json!({ "task": t, "url": "https://example.com/zsec" }),
            ),
        ]);
    }
    for name in ["get", "changes"] {
        refused.push((name, json!({ "task": id("trashed") })));
    }
    // Tools that range over everything: B's everything.
    let open = [
        // By A's git remote: not found, and B's own projects offered.
        (
            "checkin",
            json!({ "remote": "https://github.com/zsec/vault" }),
        ),
        ("whats_next", json!({ "limit": 50 })),
        ("search", json!({ "text": "hush" })),
        ("search", json!({ "text": task })),
        ("plan_day", json!({})),
        ("standup", json!({})),
        ("projects", json!({})),
        ("changes", json!({})),
    ];

    let (_, _, listed) = mcp(
        &x.b.app,
        &x.b_token,
        None,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
    )
    .await;
    let tools: std::collections::BTreeSet<&str> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    let tried = refused.iter().chain(&open).map(|(n, _)| *n).collect();
    assert_eq!(tools, tried, "every tool is tried");

    // B's token, and one B got by signing in from an app A also uses.
    oauth::connect(&x.a, "write").await;
    let (_, signed_in) = oauth::connect(&x.b, "write").await;
    let signed_in = oauth::text(&signed_in, "access_token").to_owned();
    let before = dump(&x.db, &x.a_ws).await;
    // With B's own session, and with A's session id stolen.
    for (token, session) in [
        (&x.b_token, &x.b_session),
        (&x.b_token, &x.a_session),
        (&signed_in, &x.b_session),
        (&signed_in, &x.a_session),
    ] {
        for (name, args) in &refused {
            let (err, v) = tool(&x.b.app, token, session, name, args.clone()).await;
            assert!(err, "{name} {args}: {v}");
            assert!(!v.to_string().contains(&x.marker), "{name} {args}: {v}");
            assert_ne!(v, json!("internal error"), "{name} {args}");
        }
        for (name, args) in &open {
            let (err, v) = tool(&x.b.app, token, session, name, args.clone()).await;
            assert!(!err, "{name} {args}: {v}");
            let v = v.to_string();
            assert!(
                !v.contains(&x.marker) && !v.contains(&x.ids["project"]),
                "{name} {args}: {v}"
            );
        }
    }
    // A's session takes no entries or ending from B.
    for (name, args) in [
        ("log", json!({ "task": own, "did": "x" })),
        ("wrap_up", json!({ "summary": "x" })),
    ] {
        let (err, v) = tool(&x.b.app, &x.b_token, &x.a_session, name, args).await;
        assert!(err, "{name}: {v}");
    }
    for uri in [
        "stephen://today".to_owned(),
        "stephen://needs-you".to_owned(),
        format!("stephen://project/{KEY}/brief"),
        format!("stephen://project/{KEY}/rules"),
        format!("stephen://project/{}/places", x.ids["project"]),
    ] {
        let (_, _, v) = mcp(
            &x.b.app,
            &x.b_token,
            None,
            json!({ "jsonrpc": "2.0", "id": 1, "method": "resources/read", "params": { "uri": uri } }),
        )
        .await;
        assert!(!v.to_string().contains(&x.marker), "{uri}: {v}");
        assert_eq!(
            v["error"].is_object(),
            uri.contains(KEY) || uri.ends_with("places"),
            "{uri}: {v}"
        );
    }
    let (_, _, v) = mcp(
        &x.b.app,
        &x.b_token,
        None,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "resources/list" }),
    )
    .await;
    assert!(!v.to_string().contains(&x.marker), "{v}");
    assert_eq!(dump(&x.db, &x.a_ws).await, before, "A's rows are untouched");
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
