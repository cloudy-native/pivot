//! Milestones, as agents see them.
use super::*;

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
