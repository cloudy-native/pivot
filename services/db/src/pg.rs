//! Local Postgres backend for integration tests (feature `pg`). Translates
//! Data API `:name` parameters to `$n` text parameters.

use crate::{Backend, Error, Params, Result, Tx};
use async_trait::async_trait;
use std::sync::Arc;
use tokio_postgres::{Client, NoTls, types::ToSql};

/// One connection per transaction; fine for tests.
pub struct Pg {
    url: String,
}

impl Pg {
    pub fn new(url: impl Into<String>) -> Self {
        Self { url: url.into() }
    }

    async fn connect(&self) -> Result<Client> {
        let (client, conn) = tokio_postgres::connect(&self.url, NoTls)
            .await
            .map_err(map)?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        Ok(client)
    }
}

fn map(e: tokio_postgres::Error) -> Error {
    match e.as_db_error() {
        Some(db) => Error::from_sqlstate(db.code().code(), db.message().to_owned()),
        None => Error::Other(e.to_string()),
    }
}

/// `:name` -> `CAST($n AS text)`, skipping quotes and `::`.
pub fn translate<'a>(sql: &str, params: Params<'a>) -> (String, Vec<&'a Option<String>>) {
    let mut out = String::new();
    let mut order: Vec<&str> = Vec::new();
    let mut vals = Vec::new();
    let b = sql.as_bytes();
    let mut i = 0;
    let mut quote: Option<u8> = None;
    while i < b.len() {
        let c = b[i];
        if let Some(q) = quote {
            if c == q {
                quote = None;
            }
            out.push(c as char);
            i += 1;
            continue;
        }
        if c == b'\'' || c == b'"' {
            quote = Some(c);
        } else if c == b':'
            && b.get(i + 1).is_some_and(|n| n.is_ascii_alphabetic())
            && (i == 0 || b[i - 1] != b':')
        {
            let start = i + 1;
            let mut j = start;
            while j < b.len() && (b[j].is_ascii_alphanumeric() || b[j] == b'_') {
                j += 1;
            }
            let name = &sql[start..j];
            let n = match order.iter().position(|x| *x == name) {
                Some(k) => k + 1,
                None => {
                    let v = &params
                        .iter()
                        .find(|(k, _)| *k == name)
                        .unwrap_or_else(|| panic!("missing param {name}"))
                        .1;
                    order.push(name);
                    vals.push(v);
                    order.len()
                }
            };
            out.push_str(&format!("CAST(${n} AS text)"));
            i = j;
            continue;
        }
        let ch = sql[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    (out, vals)
}

async fn first(client: &Client, sql: &str, params: Params<'_>) -> Result<(Option<String>, u64)> {
    let (sql, vals) = translate(sql, params);
    let args: Vec<&(dyn ToSql + Sync)> = vals.iter().map(|v| *v as &(dyn ToSql + Sync)).collect();
    let rows = client.query(&sql, &args).await.map_err(map)?;
    let n = rows.len() as u64;
    let v = match rows.first() {
        Some(r) if !r.is_empty() => r.try_get::<_, Option<String>>(0).map_err(map)?,
        _ => None,
    };
    Ok((v, n))
}

#[async_trait]
impl Backend for Pg {
    async fn begin(&self) -> Result<Box<dyn Tx>> {
        let c = self.connect().await?;
        c.batch_execute("BEGIN").await.map_err(map)?;
        Ok(Box::new(PgTx(Arc::new(c))))
    }

    async fn query(&self, sql: &str, params: Params<'_>) -> Result<Option<String>> {
        let c = self.connect().await?;
        Ok(first(&c, sql, params).await?.0)
    }
}

struct PgTx(Arc<Client>);

#[async_trait]
impl Tx for PgTx {
    async fn query(&mut self, sql: &str, params: Params<'_>) -> Result<Option<String>> {
        Ok(first(&self.0, sql, params).await?.0)
    }

    async fn exec(&mut self, sql: &str, params: Params<'_>) -> Result<u64> {
        let (sql, vals) = translate(sql, params);
        let args: Vec<&(dyn ToSql + Sync)> =
            vals.iter().map(|v| *v as &(dyn ToSql + Sync)).collect();
        if args.is_empty() {
            // DDL and DO blocks: simple protocol.
            self.0.batch_execute(&sql).await.map_err(map)?;
            return Ok(0);
        }
        self.0.execute(&sql, &args).await.map_err(map)
    }

    async fn commit(self: Box<Self>) -> Result<()> {
        self.0.batch_execute("COMMIT").await.map_err(map)
    }

    async fn rollback(self: Box<Self>) -> Result<()> {
        self.0.batch_execute("ROLLBACK").await.map_err(map)
    }
}
