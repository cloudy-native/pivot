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
        let ctx = repo::ensure_workspace(&db, &who).await.unwrap();
        repo::add_demo(&db, ctx).await.unwrap();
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

/// Every account gets its own workspace, and one is only ever handed to a new
/// account after the operator releases it (a restore into a fresh stack).
#[tokio::test(flavor = "current_thread")]
async fn each_account_owns_one_workspace() {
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
    let enter = async |w: &repo::Identity| repo::ensure_workspace(&db, w).await.unwrap();

    // Two at once get one each; one account's parallel first calls share one.
    let (a, b) = (who("a@example.com", true), who("b@example.com", true));
    let (ca, cb, ca2) = tokio::join!(enter(&a), enter(&b), enter(&a));
    assert_ne!(ca.ws, cb.ws);
    assert_eq!(ca, ca2);

    // The same address on a new account is not enough to get in.
    let heir = who("a@example.com", true);
    let ch = enter(&heir).await;
    assert_ne!(ch.ws, ca.ws);
    assert_eq!(enter(&a).await, ca, "the owner keeps their workspace");

    // An unverified address is not kept, so it can't be released to anyone.
    enter(&who("b@example.com", false)).await;
    let n = repo::release_workspaces(&db, Some("B@example.com")).await;
    assert_eq!(n.unwrap(), 1);

    // Released: an unverified or different address still gets its own.
    assert_ne!(enter(&who("b@example.com", false)).await.ws, cb.ws);
    assert_ne!(enter(&who("c@example.com", true)).await.ws, cb.ws);
    // The verified one takes it, once, even with two first calls at a time.
    let back = who("B@EXAMPLE.com", true);
    let (r1, r2) = tokio::join!(enter(&back), enter(&back));
    assert_eq!((r1, r2), (cb, cb));
    assert_ne!(enter(&who("b@example.com", true)).await.ws, cb.ws);
    assert_eq!(enter(&a).await, ca, "others are untouched");

    // Everyone, after a restore into a fresh stack.
    assert!(repo::release_workspaces(&db, None).await.unwrap() >= 4);
    assert_eq!(enter(&who("b@example.com", true)).await, cb);

    let admin = Pg::new(&url);
    let _ = db::Backend::query(&admin, &format!("DROP DATABASE {name} WITH (FORCE)"), &[]).await;
}
