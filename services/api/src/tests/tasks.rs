//! Tasks: their life over REST and MCP, steps and answers, and claims.
use super::*;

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
