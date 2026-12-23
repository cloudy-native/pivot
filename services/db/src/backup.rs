//! Logical backups: every row of every table as one JSON document, and a
//! restore that replaces the database contents with such a document.
//!
//! The export reads one REPEATABLE READ snapshot, so it is consistent across
//! tables. Tables are read in pages because a Data API response is capped at
//! 1 MiB; a page that is too big is halved and retried.
//!
//! Restore runs in one transaction: truncate every table, then insert the
//! exported rows with triggers and foreign-key checks off
//! (`session_replication_role = replica`), so insert order does not matter.
//! Any failure rolls back and leaves the database as it was. An export from an
//! older schema restores when the later migrations only added tables or
//! columns with defaults; anything else fails and rolls back.

use crate::{Db, Error, Result, Tx, finish, json, p};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub const FORMAT: &str = "pivot-export";
pub const VERSION: u64 = 1;

/// Migration bookkeeping; restore keeps the database's own.
const SKIP: &str = "schema_migrations";
/// Rows per export page before any halving.
const PAGE: usize = 500;
/// Serialized bytes per restore insert (Data API requests are capped).
const INSERT_BYTES: usize = 512 * 1024;

/// Export every table. Returns the document and rows per table.
pub async fn export(db: &Db) -> Result<(Value, BTreeMap<String, usize>)> {
    let mut tx = db.begin_admin().await?;
    let r = export_tx(&mut *tx).await;
    finish(tx, r).await
}

async fn export_tx(tx: &mut dyn Tx) -> Result<(Value, BTreeMap<String, usize>)> {
    tx.exec(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY",
        &[],
    )
    .await?;
    let meta: Value = json(
        tx.query(
            "SELECT CAST(json_build_object(
               'exported_at', (to_json(date_trunc('second', now() AT TIME ZONE 'UTC')) #>> '{}') || 'Z',
               'migrations', (SELECT COALESCE(json_agg(version ORDER BY version), '[]') FROM schema_migrations)
             ) AS text)",
            &[],
        )
        .await?,
    )?;
    let mut tables = Map::new();
    let mut counts = BTreeMap::new();
    for name in table_names(tx).await? {
        let rows = read_table(tx, &name).await?;
        counts.insert(name.clone(), rows.len());
        tables.insert(name, Value::Array(rows));
    }
    let doc = json!({
        "format": FORMAT,
        "version": VERSION,
        "exported_at": meta["exported_at"],
        "migrations": meta["migrations"],
        "tables": tables,
    });
    Ok((doc, counts))
}

/// Base tables in the current schema, minus migration bookkeeping.
async fn table_names(tx: &mut dyn Tx) -> Result<Vec<String>> {
    let names: Vec<String> = json(
        tx.query(
            "SELECT CAST(COALESCE(json_agg(table_name ORDER BY table_name), '[]') AS text)
             FROM information_schema.tables
             WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'",
            &[],
        )
        .await?,
    )?;
    Ok(names.into_iter().filter(|n| n != SKIP).collect())
}

async fn read_table(tx: &mut dyn Tx, name: &str) -> Result<Vec<Value>> {
    let sql = format!(
        "SELECT CAST(COALESCE(json_agg(r), '[]') AS text) FROM (
           SELECT to_jsonb(t) AS r FROM {} t ORDER BY t.ctid
           OFFSET CAST(:offset AS bigint) LIMIT CAST(:limit AS bigint)) s",
        ident(name)
    );
    let mut rows = Vec::new();
    let mut limit = PAGE;
    loop {
        let page = tx
            .query(&sql, &[("offset", p(rows.len())), ("limit", p(limit))])
            .await;
        let page: Vec<Value> = match page {
            Err(e) if limit > 1 && too_big(&e) => {
                limit /= 2;
                continue;
            }
            r => json(r?)?,
        };
        let n = page.len();
        rows.extend(page);
        if n < limit {
            return Ok(rows);
        }
    }
}

/// The Data API refuses responses over 1 MiB.
pub(crate) fn too_big(e: &Error) -> bool {
    matches!(e, Error::Other(m) if m.to_ascii_lowercase().contains("size"))
}

/// Replace every table's rows with the export's. Returns rows per table.
pub async fn restore(db: &Db, doc: &Value) -> Result<BTreeMap<String, usize>> {
    if doc["format"] != FORMAT || doc["version"] != VERSION {
        return Err(Error::BadRequest(format!(
            "not a {FORMAT} v{VERSION} document"
        )));
    }
    let tables = doc["tables"]
        .as_object()
        .ok_or_else(|| Error::BadRequest("export has no tables".into()))?;
    let mut tx = db.begin_admin().await?;
    let r = restore_tx(&mut *tx, doc, tables).await;
    finish(tx, r).await
}

async fn restore_tx(
    tx: &mut dyn Tx,
    doc: &Value,
    tables: &Map<String, Value>,
) -> Result<BTreeMap<String, usize>> {
    // The export's migrations must all be applied here: a database ahead of
    // the export can take its rows, one behind cannot.
    let have: BTreeSet<String> = json(
        tx.query(
            "SELECT CAST(COALESCE(json_agg(version), '[]') AS text) FROM schema_migrations",
            &[],
        )
        .await?,
    )?;
    let missing: Vec<&str> = doc["migrations"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|v| !have.contains(*v))
        .collect();
    if !missing.is_empty() {
        return Err(Error::BadRequest(format!(
            "export needs migrations this database lacks: {}; deploy first",
            missing.join(", ")
        )));
    }
    let current = table_names(tx).await?;
    if let Some(extra) = tables.keys().find(|t| !current.contains(t)) {
        return Err(Error::BadRequest(format!(
            "export has table {extra}, which this database lacks"
        )));
    }

    tx.exec("SET LOCAL session_replication_role = replica", &[])
        .await?;
    if !current.is_empty() {
        let all = current
            .iter()
            .map(|t| ident(t))
            .collect::<Vec<_>>()
            .join(", ");
        tx.exec(&format!("TRUNCATE {all}"), &[]).await?;
    }

    let mut counts = BTreeMap::new();
    for (name, rows) in tables {
        let rows = rows.as_array().map(Vec::as_slice).unwrap_or_default();
        counts.insert(name.clone(), rows.len());
        if rows.is_empty() {
            continue;
        }
        let cols = columns(tx, name, rows).await?;
        let list = cols.iter().map(|c| ident(c)).collect::<Vec<_>>().join(", ");
        let sql = format!(
            "INSERT INTO {t} ({list}) SELECT {list} FROM jsonb_populate_recordset(CAST(NULL AS {t}), CAST(:rows AS jsonb))",
            t = ident(name)
        );
        for chunk in chunks(rows) {
            tx.exec(&sql, &[("rows", p(Value::Array(chunk.to_vec())))])
                .await?;
        }
    }
    Ok(counts)
}

/// Columns both in the exported rows and in the table now. Columns added
/// since the export are left to their defaults.
async fn columns(tx: &mut dyn Tx, table: &str, rows: &[Value]) -> Result<Vec<String>> {
    let now: Vec<String> = json(
        tx.query(
            "SELECT CAST(COALESCE(json_agg(column_name ORDER BY ordinal_position), '[]') AS text)
             FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = :t",
            &[("t", p(table))],
        )
        .await?,
    )?;
    let mut seen = BTreeSet::new();
    for r in rows {
        if let Some(o) = r.as_object() {
            seen.extend(o.keys().cloned());
        }
    }
    if let Some(gone) = seen.iter().find(|c| !now.contains(c)) {
        return Err(Error::BadRequest(format!(
            "export has column {table}.{gone}, which this database lacks"
        )));
    }
    Ok(now.into_iter().filter(|c| seen.contains(c)).collect())
}

/// Split rows into runs of at most `INSERT_BYTES` serialized.
fn chunks(rows: &[Value]) -> Vec<&[Value]> {
    let mut out = Vec::new();
    let (mut start, mut size) = (0, 0);
    for (i, r) in rows.iter().enumerate() {
        let n = r.to_string().len() + 1;
        if i > start && size + n > INSERT_BYTES {
            out.push(&rows[start..i]);
            (start, size) = (i, 0);
        }
        size += n;
    }
    out.push(&rows[start..]);
    out
}

/// Quote an identifier.
fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_identifiers() {
        assert_eq!(ident("issues"), "\"issues\"");
        assert_eq!(ident("a\"b"), "\"a\"\"b\"");
    }

    #[test]
    fn chunks_by_size() {
        let big = Value::String("x".repeat(INSERT_BYTES / 2));
        let rows = vec![big.clone(), big.clone(), big.clone()];
        let c = chunks(&rows);
        assert_eq!(c.iter().map(|c| c.len()).collect::<Vec<_>>(), vec![1, 1, 1]);
        let small = vec![json!({"a": 1}); 10];
        assert_eq!(chunks(&small).len(), 1);
    }

    #[test]
    fn size_errors_are_retried() {
        assert!(too_big(&Error::Other(
            "BadRequestException: Database returned more than the allowed response size limit"
                .into()
        )));
        assert!(!too_big(&Error::Other("boom".into())));
    }
}
