//! Projects and their places.
use super::*;

#[tokio::test]
async fn project_lifecycle_and_places() {
    let Some(c) = signed_in().await else { return };
    let (s, p) = c
        .call(
            "POST",
            "/api/projects",
            Some(json!({ "name": "Garden robot" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{p}");
    assert_eq!(
        (p["stage"].as_str(), p["key"].as_str()),
        (Some("spark"), Some("GR"))
    );
    let id = p["id"].as_str().unwrap();
    // Badge: derived from the name, with a palette colour; unique per workspace.
    assert_eq!(p["short"], "GR", "{p}");
    assert!(p["color"].as_str().unwrap().starts_with('#'), "{p}");
    let (s, p2) = c
        .call(
            "POST",
            "/api/projects",
            Some(json!({ "name": "Green roof", "color": "#AABBCC" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{p2}");
    assert_eq!(
        (p2["short"].as_str(), p2["color"].as_str()),
        (Some("GE"), Some("#aabbcc"))
    );
    let path2 = format!("/api/projects/{}", p2["id"].as_str().unwrap());
    let (s, _) = c
        .call("PATCH", &path2, Some(json!({ "short": "gr" })))
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, _) = c
        .call("PATCH", &path2, Some(json!({ "short": "9X" })))
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, r) = c
        .call(
            "PATCH",
            &path2,
            Some(json!({ "short": "rf", "color": "#123456" })),
        )
        .await;
    assert_eq!(
        (s, r["short"].as_str(), r["color"].as_str()),
        (StatusCode::OK, Some("RF"), Some("#123456"))
    );

    let path = format!("/api/projects/{id}");
    let stage = |body: Value| c.call("PATCH", &path, Some(body));
    let (s, e) = stage(json!({ "stage": "abandoned" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(e["message"].as_str().unwrap().contains("abandoned"), "{e}");
    let (s, e) = stage(json!({ "stage": "paused" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    let (s, paused) = stage(json!({ "stage": "paused", "wakeOn": "2030-01-01" })).await;
    assert_eq!(
        (s, paused["wakeOn"].as_str()),
        (StatusCode::OK, Some("2030-01-01"))
    );
    let (_, revived) = stage(json!({ "stage": "building" })).await;
    assert_eq!(
        revived["wakeOn"],
        Value::Null,
        "reviving clears the wake date"
    );
    let (_, idle) = stage(json!({ "idleDays": 30, "rules": "Be nice" })).await;
    assert_eq!(
        (idle["idleDays"].as_i64(), idle["rules"].as_str()),
        (Some(30), Some("Be nice"))
    );

    let (s, t) = c
        .call(
            "POST",
            "/api/tracks",
            Some(json!({ "projectId": id, "name": "Hardware" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{t}");
    let (_, t2) = c
        .call(
            "PATCH",
            &format!("/api/tracks/{}", t["id"].as_str().unwrap()),
            Some(json!({ "state": "done" })),
        )
        .await;
    assert_eq!(t2["state"], "done");
    let (s, m) = c
        .call(
            "POST",
            "/api/milestones",
            Some(json!({ "projectId": id, "name": "v1", "due": "2030-02-01" })),
        )
        .await;
    assert_eq!(
        (s, m["due"].as_str()),
        (StatusCode::CREATED, Some("2030-02-01"))
    );

    let (s, pl) = c
        .call(
            "POST",
            "/api/places",
            Some(
                json!({ "projectId": id, "kind": "local", "location": "~/src/robot",
                "description": "Firmware", "paths": { "MacBook": "~/src/robot" } }),
            ),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{pl}");
    // Same place again merges paths.
    let (_, pl2) = c
        .call(
            "POST",
            "/api/places",
            Some(
                json!({ "projectId": id, "kind": "local", "location": "~/src/robot",
                "paths": { "Windows laptop": "C:\\src\\robot" } }),
            ),
        )
        .await;
    assert_eq!(pl2["id"], pl["id"]);
    assert_eq!(pl2["paths"].as_object().unwrap().len(), 2);
    assert_eq!(pl2["description"], "Firmware");

    let (s, a) = c
        .call(
            "POST",
            "/api/artifacts",
            Some(json!({ "projectId": id, "name": "Firmware 0.1", "kind": "build", "location": "s3://b/fw.bin",
                "placeId": pl["id"], "milestoneId": m["id"], "expiresAt": "2030-01-15T00:00:00Z" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{a}");
    let (_, a2) = c
        .call(
            "PATCH",
            &format!("/api/artifacts/{}", a["id"].as_str().unwrap()),
            Some(json!({ "status": "final" })),
        )
        .await;
    assert_eq!(a2["status"], "final");

    let (_, brief) = c
        .call("GET", &format!("/api/projects/{id}/brief"), None)
        .await;
    assert_eq!(brief["project"]["rules"], "Be nice");
    assert_eq!(brief["places"].as_array().unwrap().len(), 1);

    // Merge into another project: loose tasks become a track named after it.
    let (_, task) = c
        .call(
            "POST",
            "/api/issues",
            Some(json!({ "projectId": id, "summary": "Solder" })),
        )
        .await;
    let (_, host) = c
        .call(
            "POST",
            "/api/projects",
            Some(json!({ "name": "Home lab", "stage": "building" })),
        )
        .await;
    let host_id = host["id"].as_str().unwrap();
    let (s, merged) = c
        .call(
            "POST",
            &format!("/api/projects/{id}/merge"),
            Some(json!({ "into": host_id })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{merged}");
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    assert!(
        snap["projects"]
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["id"] != id)
    );
    let moved = snap["issues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == task["id"])
        .unwrap();
    assert_eq!(moved["projectId"], host_id);
    assert_eq!(moved["key"], "GR-1", "keys keep their numbers");
    let tr = snap["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == moved["trackId"])
        .unwrap();
    assert_eq!(tr["name"], "Garden robot");
    assert_eq!(
        c.call("DELETE", &format!("/api/projects/{host_id}"), None)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
}
