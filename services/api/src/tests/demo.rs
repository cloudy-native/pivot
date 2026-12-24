//! The demo projects: opt-in, complete, and gone in one step.
use super::*;

#[tokio::test]
async fn demo_projects_are_opt_in_and_leave_in_one_step() {
    let Some(c) = signed_in_empty().await else {
        return;
    };
    let count = |v: &Value, k: &str| v[k].as_array().unwrap().len();
    let (s, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(s, StatusCode::OK, "{snap}");
    assert_eq!((count(&snap, "projects"), count(&snap, "issues")), (0, 0));
    let (_, home) = c.call("GET", "/api/home", None).await;
    assert_eq!(count(&home, "needsYou"), 0, "{home}");
    assert_eq!(home["today"]["items"], json!([]));

    assert_eq!(
        c.call("POST", "/api/demo", None).await.0,
        StatusCode::NO_CONTENT
    );
    // Not twice, and not on top of anything.
    assert_eq!(
        c.call("POST", "/api/demo", None).await.0,
        StatusCode::CONFLICT
    );
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(count(&snap, "projects"), 7);
    assert!(
        snap["projects"]
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["demo"] == true)
    );

    // Real work: a project of one's own, and one merged into a demo project.
    let mut mine = Vec::new();
    for name in ["Mine", "Folded"] {
        let (s, p) = c
            .call("POST", "/api/projects", Some(json!({ "name": name })))
            .await;
        assert!(s.is_success(), "{p}");
        assert_eq!(p["demo"], false);
        let (s, i) = c
            .call(
                "POST",
                "/api/issues",
                Some(json!({ "projectId": p["id"], "summary": name })),
            )
            .await;
        assert!(s.is_success(), "{i}");
        mine.push((p["id"].as_str().unwrap().to_owned(), i["id"].clone()));
    }
    let bot = by_key(&snap["projects"], "BOT")["id"].clone();
    let (s, merged) = c
        .call(
            "POST",
            &format!("/api/projects/{}/merge", mine[1].0),
            Some(json!({ "into": bot })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{merged}");
    assert_eq!(merged["demo"], false);

    assert_eq!(
        c.call("DELETE", "/api/demo", None).await.0,
        StatusCode::NO_CONTENT
    );
    let (_, after) = c.call("GET", "/api/snapshot", None).await;
    let left: std::collections::HashSet<_> = after["projects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap())
        .collect();
    assert_eq!(left, ["Mine", "Crypto trading bot"].into());
    for (_, issue) in &mine {
        assert!(
            after["issues"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["id"] == *issue)
        );
    }
    let (_, home) = c.call("GET", "/api/home", None).await;
    assert_eq!(count(&home, "needsYou"), 0, "{home}");
    assert_eq!(home["today"]["items"], json!([]));
}

#[tokio::test]
async fn demo_shows_every_part_of_the_model() {
    let Some(c) = signed_in().await else { return };
    let (s, snap) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(s, StatusCode::OK, "{snap}");
    assert_eq!(snap["issues"].as_array().unwrap().len(), SEED_ISSUES);
    let tide = by_key(&snap["projects"], "TIDE");
    assert_eq!(tide["stage"], "shipped");
    assert_eq!(tide["nextNumber"], 18);
    assert!(tide["rules"].as_str().unwrap().contains("hosted CI"));
    let stages: std::collections::HashSet<_> = snap["projects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["stage"].as_str().unwrap())
        .collect();
    assert_eq!(stages.len(), 7, "every stage is shown");
    assert_eq!(snap["tracks"].as_array().unwrap().len(), 6);
    assert_eq!(snap["milestones"].as_array().unwrap().len(), 4);
    assert_eq!(snap["milestones"][0]["name"], "Order the print");
    assert!(snap["milestones"][0]["due"].as_str().unwrap().len() == 10);
    assert_eq!(snap["places"].as_array().unwrap().len(), 7);
    assert_eq!(snap["artifacts"].as_array().unwrap().len(), 3);
    assert!(by_key(&snap["projects"], "CHESS")["wakeOn"].is_string());
    let users = snap["users"].as_array().unwrap();
    assert_eq!(users.len(), 1);
    assert_eq!(users[0]["id"], snap["me"]);

    // Seeded work log and note on TIDE-1.
    let t1 = by_key(&snap["issues"], "TIDE-1");
    assert_eq!(t1["status"], "needs_you");
    assert_eq!(t1["needsWhere"], "Windows laptop");
    let (s, d) = c
        .call(
            "GET",
            &format!("/api/issues/{}/detail", t1["id"].as_str().unwrap()),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["comments"][0]["kind"], "log");
    assert_eq!(d["comments"][1]["kind"], "note");
    assert_eq!(d["doneWhen"].as_array().unwrap().len(), 2);

    // Home: needs-you by place, today's plan with a carried item, a stale project.
    let (s, home) = c.call("GET", "/api/home", None).await;
    assert_eq!(s, StatusCode::OK, "{home}");
    assert_eq!(home["needsYou"].as_array().unwrap().len(), 4);
    assert_eq!(home["today"]["items"].as_array().unwrap().len(), 3);
    assert_eq!(home["today"]["items"][0]["carried"], 2);
    let book = home["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["key"] == "BOOK")
        .unwrap();
    assert_eq!(book["stale"], true, "{book}");
    assert_eq!(home["ideas"], 1);
    assert_eq!(home["shelf"]["paused"], 1);

    let (_, up) = c.call("GET", "/api/standup", None).await;
    assert!(
        up["recommendations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["project"] == "Family photo book" && r["recommend"] == "pause"),
        "{up}"
    );

    // Same workspace on the next call.
    let (_, again) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(again["projects"][0]["id"], snap["projects"][0]["id"]);
}

#[tokio::test]
async fn reset_reseeds_only_when_allowed() {
    let Some(c) = signed_in().await else { return };
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let project = snap["projects"][0]["id"].clone();
    c.call(
        "POST",
        "/api/issues",
        Some(json!({ "projectId": project, "summary": "Scratch" })),
    )
    .await;

    // SAFETY: only this test touches ALLOW_DEMO_RESET.
    unsafe { std::env::remove_var("ALLOW_DEMO_RESET") };
    let (s, b) = c.call("POST", "/api/admin/reset", None).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{b}");

    unsafe { std::env::set_var("ALLOW_DEMO_RESET", "true") };
    assert_eq!(
        c.call("POST", "/api/admin/reset", None).await.0,
        StatusCode::NO_CONTENT
    );
    let (_, after) = c.call("GET", "/api/snapshot", None).await;
    assert_eq!(after["issues"].as_array().unwrap().len(), SEED_ISSUES);
    assert_eq!(after["me"], snap["me"], "the signed-in member survives");
    assert_eq!(by_key(&after["projects"], "TIDE")["nextNumber"], 18);
    assert_eq!(after["users"].as_array().unwrap().len(), 1);
}
