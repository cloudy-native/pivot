//! Tenancy guarantees, checked against the live schema so that a new table,
//! foreign key or function can't quietly weaken them. Runs on its own
//! database next to `PIVOT_TEST_PG` (skipped without it).
#![cfg(feature = "pg")]

use db::{Db, Error, json, p, pg::Pg, repo};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

struct Env {
    url: String,
    name: String,
    db: Db,
    a: repo::Ctx,
    b: repo::Ctx,
    /// Every table except migration bookkeeping, and its workspace column.
    tables: Vec<(String, &'static str)>,
}

/// Two workspaces with the demo projects, each with at least one row in every table.
async fn env() -> Option<Env> {
    let url = std::env::var("PIVOT_TEST_PG").ok()?;
    let name = format!(
        "pivot_tenancy_{}",
        &Uuid::new_v4().simple().to_string()[..8]
    );
    db::Backend::query(&Pg::new(&url), &format!("CREATE DATABASE {name}"), &[])
        .await
        .expect("create test database");
    let (base, _) = url.rsplit_once('/')?;
    let db = Db(Arc::new(Pg::new(format!("{base}/{name}"))));
    db::migrate::run(&db).await.expect("migrations apply");
    let mut ctxs = Vec::new();
    for email in ["a@example.com", "b@example.com"] {
        let who = repo::Identity {
            sub: Uuid::new_v4().to_string(),
            email: email.into(),
            email_verified: true,
        };
        let ctx = repo::ensure_workspace(&db, &who).await.unwrap();
        repo::add_demo(&db, ctx).await.unwrap();
        fill(&db, ctx).await;
        ctxs.push(ctx);
    }
    let names: Vec<String> = json(
        db.query(
            "SELECT CAST(json_agg(table_name ORDER BY table_name) AS text) FROM information_schema.tables
             WHERE table_schema = 'public' AND table_name <> 'schema_migrations'",
            &[],
        )
        .await
        .unwrap(),
    )
    .unwrap();
    let tables = names
        .into_iter()
        .map(|t| {
            let col = if t == "workspaces" {
                "id"
            } else {
                "workspace_id"
            };
            (t, col)
        })
        .collect();
    Some(Env {
        url,
        name,
        db,
        a: ctxs[0],
        b: ctxs[1],
        tables,
    })
}

/// Rows for the tables the demo seed leaves empty.
async fn fill(db: &Db, ctx: repo::Ctx) {
    let mut tx = db.begin_ws(ctx.ws).await.unwrap();
    for sql in [
        "INSERT INTO sprints (project_id, name, state) SELECT id, 'S', 'active' FROM projects LIMIT 1",
        "INSERT INTO issue_refs (issue_id, kind, url) SELECT id, 'url', 'https://example.com' FROM issues LIMIT 1",
        "INSERT INTO issue_links (from_id, to_id, kind)
           SELECT (array_agg(id))[1], (array_agg(id))[2], 'blocks' FROM issues",
        "INSERT INTO jira_connections (site, email, secret, created_by) SELECT 's', 'e', 'x', id FROM members LIMIT 1",
        "INSERT INTO import_jobs (site, projects, dry_run, created_by) SELECT 's', '{DIN}', true, id FROM members LIMIT 1",
        "INSERT INTO api_tokens (member_id, name, token_hash) SELECT id, 't', CAST(gen_random_uuid() AS text) FROM members LIMIT 1",
        "INSERT INTO github_connections (app_id, slug, owner, login, secret, hook, created_by)
           SELECT 1, 's', 'o', 'o', 'x', gen_random_uuid(), id FROM members LIMIT 1",
        "INSERT INTO github_prs (ref, url, state) VALUES ('o/r/pull/1', 'https://github.com/o/r/pull/1', 'open')",
        "INSERT INTO github_links (issue_id, ref) SELECT id, 'o/r/pull/1' FROM issues LIMIT 1",
        "INSERT INTO builds (issue_id, repo, workflow, kind, target) SELECT id, 'o/r', 'ci.yml', 'ref', 'main' FROM issues LIMIT 1",
        "INSERT INTO github_alerts (repo, kind, number, what, state, url, issue_id)
           SELECT 'o/r', 'secret', 1, '1', 'open', 'https://github.com/o/r', id FROM issues LIMIT 1",
        "INSERT INTO issue_trash (issue_id, project_id, data) SELECT gen_random_uuid(), id, '{}' FROM projects LIMIT 1",
    ] {
        tx.exec(sql, &[]).await.unwrap();
    }
    tx.commit().await.unwrap();
}

impl Env {
    async fn admin(&self, sql: &str) -> Value {
        json(self.db.query(sql, &[]).await.unwrap()).unwrap()
    }

    async fn count(&self, table: &str, col: &str, ws: Uuid) -> u64 {
        self.admin(&format!(
            "SELECT CAST(count(*) AS text) FROM {table} WHERE {col} = '{ws}'"
        ))
        .await
        .as_u64()
        .unwrap()
    }

    async fn drop(self) {
        let _ = db::Backend::query(
            &Pg::new(&self.url),
            &format!("DROP DATABASE {} WITH (FORCE)", self.name),
            &[],
        )
        .await;
    }
}

/// Row-level security on every table, one policy each, on the workspace
/// column; every foreign key between tenant tables carries the workspace; the
/// request role can't step around any of it.
#[tokio::test(flavor = "current_thread")]
async fn schema_confines_every_table() {
    let Some(e) = env().await else { return };

    let policies = e
        .admin(
            "SELECT CAST(json_object_agg(c.relname, json_build_object('rls', c.relrowsecurity, 'policies',
               (SELECT COALESCE(json_agg(json_build_array(p.polcmd, p.polpermissive, p.polroles = '{0}',
                  pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid))), '[]')
                FROM pg_policy p WHERE p.polrelid = c.oid))) AS text)
             FROM pg_class c WHERE c.relnamespace = CAST('public' AS regnamespace) AND c.relkind IN ('r', 'p')
               AND c.relname <> 'schema_migrations'",
        )
        .await;
    assert_eq!(policies.as_object().unwrap().len(), e.tables.len());
    for (t, col) in &e.tables {
        let rule = format!("({col} = app_ws())");
        // Workspaces are read-only to requests, so they need no WITH CHECK.
        let check = (t != "workspaces").then_some(&rule);
        assert_eq!(
            policies[t],
            json!({ "rls": true, "policies": [["*", true, true, rule, check]] }),
            "{t}"
        );
    }

    let loose = e
        .admin(
            "SELECT CAST(COALESCE(json_agg(k.conname), '[]') AS text) FROM pg_constraint k
             WHERE k.contype = 'f' AND k.confrelid <> CAST('workspaces' AS regclass)
               AND NOT EXISTS (SELECT 1 FROM unnest(k.conkey, k.confkey) AS u(a, b)
                 JOIN pg_attribute x ON x.attrelid = k.conrelid AND x.attnum = u.a AND x.attname = 'workspace_id'
                 JOIN pg_attribute y ON y.attrelid = k.confrelid AND y.attnum = u.b AND y.attname = 'workspace_id')",
        )
        .await;
    assert_eq!(loose, json!([]), "foreign keys without the workspace");

    let nullable = e
        .admin(
            "SELECT CAST(COALESCE(json_agg(table_name), '[]') AS text) FROM information_schema.columns
             WHERE table_schema = 'public' AND column_name = 'workspace_id' AND is_nullable = 'YES'",
        )
        .await;
    assert_eq!(nullable, json!([]));

    // Views and SECURITY DEFINER functions run as the owner, past the policies.
    let around = e
        .admin(
            "SELECT CAST(json_build_object(
               'views', (SELECT count(*) FROM pg_class WHERE relnamespace = CAST('public' AS regnamespace) AND relkind IN ('v', 'm')),
               'definers', (SELECT count(*) FROM pg_proc WHERE pronamespace = CAST('public' AS regnamespace) AND prosecdef),
               'role', (SELECT json_build_array(rolsuper, rolbypassrls, rolcanlogin) FROM pg_roles WHERE rolname = 'pivot_app'),
               'owns', (SELECT count(*) FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'pivot_app'),
               'memberOf', (SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = 'pivot_app'),
               'writesWorkspaces', has_table_privilege('pivot_app', 'workspaces', 'INSERT, UPDATE, DELETE, TRUNCATE'),
               'readsMigrations', has_table_privilege('pivot_app', 'schema_migrations', 'SELECT')) AS text)",
        )
        .await;
    assert_eq!(
        around,
        json!({ "views": 0, "definers": 0, "role": [false, false, false], "owns": 0, "memberOf": 0,
            "writesWorkspaces": false, "readsMigrations": false })
    );
    e.drop().await;
}

/// Table by table: B sees only its own rows, can't change, delete, add or
/// give away rows across the line, and sees nothing with no workspace set.
#[tokio::test(flavor = "current_thread")]
async fn rows_never_cross_workspaces() {
    let Some(e) = env().await else { return };
    let (a, b) = (e.a.ws, e.b.ws);
    for (t, col) in &e.tables {
        let theirs = e.count(t, col, a).await;
        let own = e.count(t, col, b).await;
        assert!(
            theirs > 0 && own > 0,
            "{t} has no rows here: add it to fill()"
        );

        let mut tx = e.db.begin_ws(b).await.unwrap();
        let seen: Value = json(
            tx.query(
                &format!(
                    "SELECT CAST(json_build_array(count(*), count(*) FILTER (WHERE {col} <> CAST(:b AS uuid))) AS text) FROM {t}"
                ),
                &[("b", p(b))],
            )
            .await
            .unwrap(),
        )
        .unwrap();
        assert_eq!(seen, json!([own, 0]), "{t}");
        tx.rollback().await.unwrap();

        // Each in its own transaction: a refused statement ends it.
        let as_b = async |sql: String| {
            let mut tx = e.db.begin_ws(b).await.unwrap();
            let r = tx.exec(&sql, &[("a", p(a))]).await;
            tx.rollback().await.unwrap();
            r
        };
        let refused = |r: Result<u64, Error>, what: &str| match r {
            Err(Error::NotFound) => {}
            Err(Error::Other(m)) if m.contains("permission denied") => {}
            r => panic!("{t}: {what}: {r:?}"),
        };
        if t == "workspaces" {
            refused(
                as_b(format!("DELETE FROM {t} WHERE id = CAST(:a AS uuid)")).await,
                "delete",
            );
        } else {
            for sql in [
                format!("DELETE FROM {t} WHERE {col} = CAST(:a AS uuid)"),
                format!("UPDATE {t} SET {col} = {col} WHERE {col} = CAST(:a AS uuid)"),
            ] {
                let r = as_b(sql).await;
                // The history can't be edited or removed at all, not even one's own.
                if t == "changes" {
                    refused(r, "append only");
                } else {
                    assert_eq!(r.unwrap(), 0, "{t}");
                }
            }
            refused(
                as_b(format!("UPDATE {t} SET {col} = CAST(:a AS uuid)")).await,
                "give away",
            );
            let row = e
                .admin(&format!(
                    "SELECT CAST(to_jsonb(x) AS text) FROM {t} x WHERE {col} = '{a}' LIMIT 1"
                ))
                .await;
            let mut tx = e.db.begin_ws(b).await.unwrap();
            let r = tx
                .exec(
                    &format!("INSERT INTO {t} SELECT * FROM jsonb_populate_record(CAST(NULL AS {t}), CAST(:row AS jsonb))"),
                    &[("row", p(row))],
                )
                .await;
            tx.rollback().await.unwrap();
            refused(r, "insert");
        }
        assert_eq!(e.count(t, col, a).await, theirs, "{t}");

        // No workspace set: nothing, not everything.
        let mut tx = e.db.begin_admin().await.unwrap();
        tx.query("SELECT set_config('role', 'pivot_app', true)", &[])
            .await
            .unwrap();
        let n = tx
            .query(&format!("SELECT CAST(count(*) AS text) FROM {t}"), &[])
            .await
            .unwrap();
        assert_eq!(n.as_deref(), Some("0"), "{t} without a workspace");
        tx.rollback().await.unwrap();
    }
    e.drop().await;
}

/// Every source file under `dir`, but api/src/tests/.
fn sources(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut found = Vec::new();
    for f in std::fs::read_dir(dir).unwrap() {
        let path = f.unwrap().path();
        if !path.is_dir() {
            found.push(path);
        } else if !path.ends_with("api/src/tests") {
            found.extend(sources(&path));
        }
    }
    found
}

/// Statements outside `begin_ws` run as the owner, past row-level security.
/// Each one is listed here; adding one means arguing for it in review.
#[test]
fn owner_access_is_listed() {
    let allowed = [
        // Sign-in lookup (twice), provisioning, release, demo reset (three).
        ("db/src/repo.rs", 7),
        // Export and restore.
        ("db/src/backup.rs", 2),
        // Migrations, and the plan a new workspace starts on.
        ("db/src/migrate.rs", 2),
        // Which workspace an OAuth code or refresh token belongs to.
        ("db/src/oauth.rs", 1),
        // Token lookup by hash.
        ("db/src/pivot/tokens.rs", 1),
        // Where begin_admin is defined.
        ("db/src/lib.rs", 1),
    ];
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap();
    let mut found = Vec::new();
    for krate in [
        "api", "db", "github", "importer", "jira", "live", "ops", "push", "trackers", "worker",
    ] {
        for path in sources(&root.join(krate).join("src")) {
            let code: String = std::fs::read_to_string(&path)
                .unwrap()
                .split_whitespace()
                .collect();
            let n = ["begin_admin(", "db.query(", "db.0.", ".0.begin("]
                .iter()
                .map(|s| code.matches(s).count())
                .sum::<usize>();
            // begin_ws itself starts from the raw backend.
            let n = if path.ends_with("db/src/lib.rs") {
                n - 2
            } else {
                n
            };
            if n > 0 {
                let rel = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .into_owned();
                found.push((rel, n));
            }
        }
    }
    found.sort();
    let mut want: Vec<_> = allowed.iter().map(|(f, n)| (f.to_string(), *n)).collect();
    want.sort();
    assert_eq!(found, want);
}
