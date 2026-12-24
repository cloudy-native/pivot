//! Forward-only migrations, embedded in the binary. Each runs in its own
//! transaction under an advisory lock, so concurrent runners are safe.

use crate::{Db, Result, finish, json, p, sqlsplit};

/// `migrations/*.sql` by name, listed by `build.rs`. A name that has run somewhere never changes: it is how a database
/// knows what it has.
pub const MIGRATIONS: &[(&str, &str)] = include!(concat!(env!("OUT_DIR"), "/migrations.rs"));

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
