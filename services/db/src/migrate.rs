//! Forward-only migrations, embedded in the binary. Each runs in its own
//! transaction under an advisory lock, so concurrent runners are safe.

use crate::{Db, Result, finish, json, p, sqlsplit};

pub const MIGRATIONS: &[(&str, &str)] = &[
    ("0001_init", include_str!("../migrations/0001_init.sql")),
    (
        "0002_hierarchy",
        include_str!("../migrations/0002_hierarchy.sql"),
    ),
    (
        "0003_profile",
        include_str!("../migrations/0003_profile.sql"),
    ),
    ("0004_import", include_str!("../migrations/0004_import.sql")),
    ("0005_pivot", include_str!("../migrations/0005_pivot.sql")),
    (
        "0006_project_external_kind",
        include_str!("../migrations/0006_project_external_kind.sql"),
    ),
    (
        "0007_import_mode",
        include_str!("../migrations/0007_import_mode.sql"),
    ),
    (
        "0008_project_badge",
        include_str!("../migrations/0008_project_badge.sql"),
    ),
    ("0009_rekey", include_str!("../migrations/0009_rekey.sql")),
    ("0010_trash", include_str!("../migrations/0010_trash.sql")),
    ("0011_oauth", include_str!("../migrations/0011_oauth.sql")),
    ("0012_demo", include_str!("../migrations/0012_demo.sql")),
    (
        "0013_changes",
        include_str!("../migrations/0013_changes.sql"),
    ),
    (
        "0014_handoffs",
        include_str!("../migrations/0014_handoffs.sql"),
    ),
    ("0015_notify", include_str!("../migrations/0015_notify.sql")),
    (
        "0015_sessions",
        include_str!("../migrations/0015_sessions.sql"),
    ),
    ("0016_role", include_str!("../migrations/0016_role.sql")),
    ("0017_claims", include_str!("../migrations/0017_claims.sql")),
    ("0018_github", include_str!("../migrations/0018_github.sql")),
    (
        "0019_github_past",
        include_str!("../migrations/0019_github_past.sql"),
    ),
    ("0020_limits", include_str!("../migrations/0020_limits.sql")),
    (
        "0021_milestones",
        include_str!("../migrations/0021_milestones.sql"),
    ),
    (
        "0022_milestone_progress",
        include_str!("../migrations/0022_milestone_progress.sql"),
    ),
];

/// Apply pending migrations; returns the versions applied.
pub async fn run(db: &Db) -> Result<Vec<String>> {
    let mut applied = Vec::new();
    for (version, sql) in MIGRATIONS {
        let mut tx = db.begin_admin().await?;
        let r = async {
            tx.query("SELECT CAST(pg_advisory_xact_lock(7316001) AS text)", &[]).await?;
            tx.exec(
                "CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
                &[],
            )
            .await?;
            let done: bool = json(
                tx.query(
                    "SELECT CAST(EXISTS (SELECT 1 FROM schema_migrations WHERE version = :v) AS text)",
                    &[("v", p(version))],
                )
                .await?,
            )?;
            if done {
                return Ok(false);
            }
            for stmt in sqlsplit::split(sql) {
                tx.exec(&stmt, &[]).await?;
            }
            tx.exec("INSERT INTO schema_migrations (version) VALUES (:v)", &[("v", p(version))])
                .await?;
            Ok(true)
        }
        .await;
        if finish(tx, r).await? {
            tracing::info!(version, "migrated");
            applied.push(version.to_string());
        }
    }
    Ok(applied)
}

/// The plan a new workspace starts on (0020_limits): `own` or `free`, from the stack's PIVOT_PLAN. Workspaces that
/// already exist keep theirs.
pub async fn set_plan(db: &Db, plan: &str) -> Result<()> {
    if !matches!(plan, "own" | "free") {
        return Err(crate::Error::BadRequest(format!(
            "PIVOT_PLAN must be own or free, not \"{plan}\""
        )));
    }
    db.query(
        &format!("ALTER TABLE workspaces ALTER COLUMN plan SET DEFAULT '{plan}'"),
        &[],
    )
    .await
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::MIGRATIONS;
    use crate::sqlsplit::split;

    /// The Data API binds `:name`; a stray `::cast` or `:word` would be taken
    /// for a parameter.
    #[test]
    fn migrations_have_no_colon_words() {
        for (v, sql) in MIGRATIONS {
            for stmt in split(sql) {
                let b = stmt.as_bytes();
                for i in 0..b.len().saturating_sub(1) {
                    assert!(
                        !(b[i] == b':' && (b[i + 1].is_ascii_alphabetic() || b[i + 1] == b':')),
                        "{v}: colon-word in: {stmt}"
                    );
                }
            }
        }
    }
}
