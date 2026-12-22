//! Export, damage, restore, export again: the two exports must match.
//! Runs on a fresh database next to `RELAY_TEST_PG` (restore truncates every
//! table, so it must not share the API tests' database). Skipped without it.
#![cfg(feature = "pg")]

use db::{Db, backup, pg::Pg, repo};
use std::sync::Arc;
use uuid::Uuid;

/// Create `<db>_backup_<rand>` beside the test database; returns its URL.
async fn fresh_db(url: &str) -> Option<(String, String)> {
    let name = format!("relay_backup_{}", &Uuid::new_v4().simple().to_string()[..8]);
    let admin = Pg::new(url);
    db::Backend::query(&admin, &format!("CREATE DATABASE {name}"), &[])
        .await
        .expect("create test database");
    let (base, _) = url.rsplit_once('/')?;
    Some((format!("{base}/{name}"), name))
}

#[tokio::test(flavor = "current_thread")]
async fn export_restore_round_trip() {
    let Ok(url) = std::env::var("RELAY_TEST_PG") else {
        return;
    };
    let (test_url, name) = fresh_db(&url).await.unwrap();
    let db = Db(Arc::new(Pg::new(&test_url)));
    db::migrate::run(&db).await.expect("migrations apply");
    for email in ["a@example.com", "b@example.com"] {
        let who = repo::Identity {
            sub: Uuid::new_v4().to_string(),
            email: email.into(),
            email_verified: true,
        };
        repo::ensure_workspace(&db, &who, repo::SignUps::Anyone)
            .await
            .unwrap();
    }

    let (before, counts) = backup::export(&db).await.unwrap();
    assert_eq!(before["format"], backup::FORMAT);
    assert!(counts["issues"] > 0, "{counts:?}");
    assert!(
        counts["workspaces"] == 2 && counts["tracks"] > 0,
        "{counts:?}"
    );
    assert!(!counts.contains_key("schema_migrations"));

    // Damage: rename every issue, drop a project's tracks, add a workspace.
    db.query("UPDATE issues SET summary = 'oops'", &[])
        .await
        .unwrap();
    db.query("DELETE FROM tracks", &[]).await.unwrap();
    repo::ensure_workspace(
        &db,
        &repo::Identity {
            sub: Uuid::new_v4().to_string(),
            email: "c@example.com".into(),
            email_verified: true,
        },
        repo::SignUps::Anyone,
    )
    .await
    .unwrap();

    let restored = backup::restore(&db, &before).await.unwrap();
    assert_eq!(restored, counts);
    let (after, _) = backup::export(&db).await.unwrap();
    assert_eq!(after["tables"], before["tables"]);

    // Bad documents are refused before anything changes.
    let err = backup::restore(&db, &serde_json::json!({"format": "nope"})).await;
    assert!(matches!(err, Err(db::Error::BadRequest(_))), "{err:?}");

    let admin = Pg::new(&url);
    let _ = db::Backend::query(&admin, &format!("DROP DATABASE {name} WITH (FORCE)"), &[]).await;
}

/// As deployed: the first account owns the database. Others are refused, and
/// the owner gets back in with a new Cognito account on the same email.
#[tokio::test(flavor = "current_thread")]
async fn first_account_owns_the_deployment() {
    let Ok(url) = std::env::var("RELAY_TEST_PG") else {
        return;
    };
    let (test_url, name) = fresh_db(&url).await.unwrap();
    let db = Db(Arc::new(Pg::new(&test_url)));
    db::migrate::run(&db).await.expect("migrations apply");
    let who = |email: &str, email_verified| repo::Identity {
        sub: Uuid::new_v4().to_string(),
        email: email.into(),
        email_verified,
    };
    let enter =
        async |w: &repo::Identity| repo::ensure_workspace(&db, w, repo::SignUps::OwnerOnly).await;

    // Two first sign-ins at once: exactly one wins.
    let (a, b) = (who("a@example.com", true), who("b@example.com", true));
    let (ra, rb) = tokio::join!(enter(&a), enter(&b));
    let (owner, ctx, other) = match (ra, rb) {
        (Ok(c), Err(db::Error::Forbidden(_))) => (a, c, b),
        (Err(db::Error::Forbidden(_)), Ok(c)) => (b, c, a),
        r => panic!("{r:?}"),
    };
    assert_eq!(enter(&owner).await.unwrap(), ctx);
    assert!(matches!(enter(&other).await, Err(db::Error::Forbidden(_))));

    // Same email, new sub: only a verified address gets the workspace back.
    let unverified = who(&owner.email, false);
    assert!(matches!(
        enter(&unverified).await,
        Err(db::Error::Forbidden(_))
    ));
    let again = who(&owner.email.to_uppercase(), true);
    assert_eq!(enter(&again).await.unwrap(), ctx);
    assert!(matches!(enter(&owner).await, Ok(c) if c == ctx));

    let admin = Pg::new(&url);
    let _ = db::Backend::query(&admin, &format!("DROP DATABASE {name} WITH (FORCE)"), &[]).await;
}
