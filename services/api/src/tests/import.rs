//! The Jira import.
use super::*;

#[tokio::test]
async fn jira_connect_and_start_a_dry_run() {
    let Some(mut c) = signed_in().await else {
        return;
    };
    let url = std::env::var("PIVOT_TEST_PG").unwrap();
    let fake = importer::fixtures::Fixtures::new();
    let queue = Arc::new(Queued::default());
    let sealer = jira::seal::Sealer::new("api-test-secret-api-test-secret-api-test").unwrap();
    c.app = router(App {
        import: Some(importer::Services {
            keys: Arc::new(importer::StaticKeys(Arc::new(sealer))),
            queue: queue.clone(),
            connect: fake.connector(),
        }),
        ..base(&url)
    });

    let (s, b) = c.call("GET", "/api/import/jira", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b["connection"], Value::Null);
    assert_eq!(b["readOnly"], true);

    let (s, _) = c
        .call(
            "POST",
            "/api/import/jira/jobs",
            Some(json!({"projects": ["DIN"]})),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "connect first");

    let (s, b) = c
        .call(
            "PUT",
            "/api/import/jira/connection",
            Some(json!({"site": "https://evil.example.com", "email": "a@b.c", "token": "t"})),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{b}");

    let (s, b) = c
        .call(
            "PUT",
            "/api/import/jira/connection",
            Some(json!({"site": "example", "email": "alice@example.com", "token": "ATATT-secret"})),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(b["site"], "https://example.atlassian.net");
    assert_eq!(b["account"]["displayName"], "Alice Ng");
    assert!(
        !b.to_string().contains("ATATT"),
        "the token never comes back"
    );

    let (s, b) = c.call("GET", "/api/import/jira/projects", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b.as_array().unwrap().len(), 2);

    let (s, job) = c
        .call(
            "POST",
            "/api/import/jira/jobs",
            Some(json!({"projects": ["din"]})),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{job}");
    assert_eq!(job["dryRun"], true, "dry run unless asked otherwise");
    assert_eq!(job["projects"], json!(["DIN"]));
    assert_eq!(queue.0.lock().unwrap().len(), 1);
    let (s, b) = c
        .call(
            "GET",
            &format!("/api/import/jira/jobs/{}", job["id"].as_str().unwrap()),
            None,
        )
        .await;
    assert_eq!((s, b["status"].clone()), (StatusCode::OK, json!("queued")));

    // Starting fresh deletes data: a real run needs the keys typed back.
    let (s, b) = c
        .call(
            "POST",
            "/api/import/jira/jobs",
            Some(json!({"projects": ["DIN"], "dryRun": false, "mode": "fresh", "confirm": "yes"})),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{b}");
    let (s, job) = c
        .call(
            "POST",
            "/api/import/jira/jobs",
            Some(
                json!({"projects": ["DIN"], "dryRun": false, "mode": "fresh", "confirm": " din "}),
            ),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{job}");
    assert_eq!(job["mode"], "fresh");
    assert_eq!(queue.0.lock().unwrap().len(), 2);

    // Only reads went to Jira.
    for r in fake.requests() {
        assert!(jira::guard::is_allowed(r.split('?').next().unwrap()), "{r}");
    }

    let (s, _) = c.call("DELETE", "/api/import/jira/connection", None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (_, b) = c.call("GET", "/api/import/jira", None).await;
    assert_eq!(b["connection"], Value::Null);
}
