//! RDS Data API backend: HTTPS calls, no connections, no VPC.

use crate::{Backend, Error, Params, Result, Tx};
use async_trait::async_trait;
use aws_sdk_rdsdata::{
    Client,
    error::{ProvideErrorMetadata, SdkError},
    types::{Field, SqlParameter},
};
use std::time::Duration;

#[derive(Clone)]
pub struct DataApi {
    client: Client,
    cluster_arn: String,
    secret_arn: String,
    database: String,
    /// Wait out an auto-pause resume instead of failing fast (ops Lambda).
    wait_for_resume: bool,
}

impl DataApi {
    /// From `DB_CLUSTER_ARN`, `DB_SECRET_ARN`, `DB_NAME`.
    pub async fn from_env(wait_for_resume: bool) -> Result<Self> {
        let var = |k: &str| std::env::var(k).map_err(|_| Error::Other(format!("{k} is not set")));
        let conf = aws_config::load_from_env().await;
        Ok(Self {
            client: Client::new(&conf),
            cluster_arn: var("DB_CLUSTER_ARN")?,
            secret_arn: var("DB_SECRET_ARN")?,
            database: var("DB_NAME")?,
            wait_for_resume,
        })
    }

    async fn execute(
        &self,
        tx: Option<&str>,
        sql: &str,
        params: Params<'_>,
    ) -> Result<(Option<String>, u64)> {
        let params = params
            .iter()
            .map(|(name, v)| {
                SqlParameter::builder()
                    .name(*name)
                    .value(match v {
                        Some(s) => Field::StringValue(s.clone()),
                        None => Field::IsNull(true),
                    })
                    .build()
            })
            .collect::<Vec<_>>();
        let out = self
            .client
            .execute_statement()
            .resource_arn(&self.cluster_arn)
            .secret_arn(&self.secret_arn)
            .database(&self.database)
            .set_transaction_id(tx.map(str::to_owned))
            .sql(sql)
            .set_parameters(Some(params))
            .send()
            .await
            .map_err(map_err)?;
        let first = out
            .records()
            .first()
            .and_then(|r| r.first())
            .and_then(|f| match f {
                Field::StringValue(s) => Some(s.clone()),
                Field::LongValue(n) => Some(n.to_string()),
                Field::BooleanValue(b) => Some(b.to_string()),
                Field::DoubleValue(d) => Some(d.to_string()),
                _ => None,
            });
        Ok((first, out.number_of_records_updated().max(0) as u64))
    }

    async fn begin_once(&self) -> Result<String> {
        let out = self
            .client
            .begin_transaction()
            .resource_arn(&self.cluster_arn)
            .secret_arn(&self.secret_arn)
            .database(&self.database)
            .send()
            .await
            .map_err(map_err)?;
        out.transaction_id()
            .map(str::to_owned)
            .ok_or_else(|| Error::Other("no transaction id".into()))
    }
}

/// Map Data API failures: resume-in-progress, then SQLSTATE classes.
fn map_err<E: ProvideErrorMetadata + std::fmt::Debug>(e: SdkError<E>) -> Error {
    let code = e.code().unwrap_or_default().to_owned();
    let msg = e.message().unwrap_or_default().to_owned();
    if code == "DatabaseResumingException" {
        return Error::Resuming;
    }
    // Postgres errors arrive as "ERROR: ...; SQLState: 23505".
    if let Some(state) = msg
        .rsplit("SQLState: ")
        .next()
        .filter(|_| msg.contains("SQLState: "))
    {
        let state = state.trim().chars().take(5).collect::<String>();
        return Error::from_sqlstate(&state, msg);
    }
    tracing::error!(code, msg, err = ?e, "data api error");
    Error::Other(if msg.is_empty() {
        code.to_string()
    } else {
        format!("{code}: {msg}")
    })
}

#[async_trait]
impl Backend for DataApi {
    async fn begin(&self) -> Result<Box<dyn Tx>> {
        // Resume takes ~15 s; allow up to ~2 min when asked to wait.
        let mut tries = if self.wait_for_resume { 24 } else { 1 };
        let id = loop {
            match self.begin_once().await {
                Err(Error::Resuming) if tries > 1 => {
                    tries -= 1;
                    tracing::info!("database resuming; waiting");
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
                r => break r?,
            }
        };
        Ok(Box::new(DataApiTx {
            api: self.clone(),
            id,
        }))
    }

    async fn query(&self, sql: &str, params: Params<'_>) -> Result<Option<String>> {
        Ok(self.execute(None, sql, params).await?.0)
    }
}

struct DataApiTx {
    api: DataApi,
    id: String,
}

#[async_trait]
impl Tx for DataApiTx {
    async fn query(&mut self, sql: &str, params: Params<'_>) -> Result<Option<String>> {
        Ok(self.api.execute(Some(&self.id), sql, params).await?.0)
    }

    async fn exec(&mut self, sql: &str, params: Params<'_>) -> Result<u64> {
        Ok(self.api.execute(Some(&self.id), sql, params).await?.1)
    }

    async fn commit(self: Box<Self>) -> Result<()> {
        let a = &self.api;
        a.client
            .commit_transaction()
            .resource_arn(&a.cluster_arn)
            .secret_arn(&a.secret_arn)
            .transaction_id(&self.id)
            .send()
            .await
            .map_err(map_err)?;
        Ok(())
    }

    async fn rollback(self: Box<Self>) -> Result<()> {
        let a = &self.api;
        a.client
            .rollback_transaction()
            .resource_arn(&a.cluster_arn)
            .secret_arn(&a.secret_arn)
            .transaction_id(&self.id)
            .send()
            .await
            .map_err(map_err)?;
        Ok(())
    }
}
