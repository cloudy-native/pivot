//! Today, the standup and what is next.
use super::*;

#[tokio::test]
async fn today_carries_over() {
    let Some(c) = signed_in().await else { return };
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let ready: Vec<_> = snap["issues"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["status"] == "ready")
        .take(2)
        .map(|i| i["id"].clone())
        .collect();
    let (s, plan) = c
        .call(
            "PUT",
            "/api/today",
            Some(json!({ "day": "2031-03-01", "items": [
                { "issueId": ready[0], "slot": "must" }, { "issueId": ready[1], "slot": "stretch" }] })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{plan}");
    assert_eq!(plan["items"].as_array().unwrap().len(), 2);
    // The next day starts with both, carried once.
    let (_, next) = c.call("GET", "/api/today?day=2031-03-02", None).await;
    assert_eq!(next["items"].as_array().unwrap().len(), 2, "{next}");
    assert_eq!(next["items"][0]["carried"], 1);
    // A day already planned is left alone.
    let (_, again) = c.call("GET", "/api/today?day=2031-03-02", None).await;
    assert_eq!(again["items"][0]["carried"], 1);

    let (s, _) = c
        .call(
            "PATCH",
            "/api/me",
            Some(json!({ "timeZone": "Asia/Bangkok" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(snap["users"][0]["timeZone"], "Asia/Bangkok");
}

#[tokio::test]
async fn mcp_hides_shelved_projects_from_the_standup() {
    let Some((c, token, sid)) = mcp_client().await else {
        return;
    };
    let call = |name: &'static str, args: Value| {
        let (app, token, sid) = (c.app.clone(), token.clone(), sid.clone());
        async move { tool(&app, &token, &sid, name, args).await }
    };
    let (_, tide) = call("search", json!({ "project": "TIDE", "status": ["ready"] })).await;
    let (_, book) = call("search", json!({ "project": "BOOK", "status": ["ready"] })).await;
    let (t, b) = (
        keys(&tide["items"])[0].clone(),
        keys(&book["items"])[0].clone(),
    );
    call(
        "plan_day",
        json!({ "items": [{ "task": t }, { "task": b }] }),
    )
    .await;

    let (_, st) = call("standup", json!({})).await;
    assert!(
        st["needsYou"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x["key"].as_str().unwrap().starts_with("TIDE-"))
    );
    assert!(keys(&st["today"]["items"]).contains(&t), "{st}");

    let (err, r) = call(
        "project_stage",
        json!({ "project": "TIDE", "stage": "abandoned", "note": "lost interest" }),
    )
    .await;
    assert!(!err, "{r}");
    let (_, st) = call("standup", json!({})).await;
    for list in [&st["needsYou"], &st["verify"], &st["today"]["items"]] {
        assert!(!keys(list).iter().any(|k| k.starts_with("TIDE-")), "{list}");
    }
    assert_eq!(keys(&st["today"]["items"]), vec![b.clone()]);
    // The needs-you resource reads the same list.
    let (_, _, r) = mcp(
        &c.app,
        &token,
        Some(&sid),
        json!({ "jsonrpc": "2.0", "id": 9,
        "method": "resources/read", "params": { "uri": "stephen://needs-you" } }),
    )
    .await;
    assert!(
        !r["result"]["contents"][0]["text"]
            .as_str()
            .unwrap()
            .contains("TIDE-"),
        "{r}"
    );
    // Reviving it brings them back.
    call(
        "project_stage",
        json!({ "project": "TIDE", "stage": "building" }),
    )
    .await;
    let (_, st) = call("standup", json!({})).await;
    assert!(keys(&st["today"]["items"]).contains(&t));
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
