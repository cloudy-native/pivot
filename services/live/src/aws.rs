//! AWS wiring: the table (DynamoDB) and the open connections (API Gateway).

use crate::{Error, Live, Result, Row, Sockets, Store};
use aws_sdk_dynamodb::types::{AttributeValue as A, ReturnValue};
use std::collections::HashMap;
use std::sync::Arc;

fn err<E: std::error::Error>(what: &str, e: E) -> Error {
    Error(format!(
        "{what}: {}",
        aws_sdk_dynamodb::error::DisplayErrorContext(e)
    ))
}

pub struct Table {
    client: aws_sdk_dynamodb::Client,
    name: String,
}

impl Table {
    /// From `LIVE_TABLE`.
    pub fn new(conf: &aws_config::SdkConfig) -> Result<Self> {
        Ok(Self {
            client: aws_sdk_dynamodb::Client::new(conf),
            name: std::env::var("LIVE_TABLE").map_err(|_| Error("LIVE_TABLE is not set".into()))?,
        })
    }
}

fn row(item: HashMap<String, A>) -> Row {
    let text = |k: &str| item.get(k).and_then(|v| v.as_s().ok()).cloned();
    Row {
        value: text("val").unwrap_or_default(),
        expires: number(&item, "expires"),
    }
}

fn number(item: &HashMap<String, A>, k: &str) -> u64 {
    item.get(k)
        .and_then(|v| v.as_n().ok())
        .and_then(|n| n.parse().ok())
        .unwrap_or(0)
}

#[async_trait::async_trait]
impl Store for Table {
    async fn put(&self, pk: &str, sk: &str, value: &str, expires: u64) -> Result<()> {
        self.client
            .put_item()
            .table_name(&self.name)
            .item("pk", A::S(pk.into()))
            .item("sk", A::S(sk.into()))
            .item("val", A::S(value.into()))
            .item("expires", A::N(expires.to_string()))
            .send()
            .await
            .map_err(|e| err("put", e))?;
        Ok(())
    }

    async fn get(&self, pk: &str, sk: &str) -> Result<Option<Row>> {
        let out = self
            .client
            .get_item()
            .table_name(&self.name)
            .key("pk", A::S(pk.into()))
            .key("sk", A::S(sk.into()))
            .send()
            .await
            .map_err(|e| err("get", e))?;
        Ok(out.item.map(row))
    }

    async fn take(&self, pk: &str, sk: &str) -> Result<Option<Row>> {
        let out = self
            .client
            .delete_item()
            .table_name(&self.name)
            .key("pk", A::S(pk.into()))
            .key("sk", A::S(sk.into()))
            .return_values(ReturnValue::AllOld)
            .send()
            .await
            .map_err(|e| err("take", e))?;
        Ok(out.attributes.map(row))
    }

    async fn keys(&self, pk: &str, prefix: &str) -> Result<Vec<String>> {
        // One page (1 MB) holds thousands of connections.
        let out = self
            .client
            .query()
            .table_name(&self.name)
            .key_condition_expression("pk = :pk AND begins_with(sk, :prefix)")
            .expression_attribute_values(":pk", A::S(pk.into()))
            .expression_attribute_values(":prefix", A::S(prefix.into()))
            .projection_expression("sk")
            // A tab that just connected must be in the list.
            .consistent_read(true)
            .send()
            .await
            .map_err(|e| err("query", e))?;
        Ok(out
            .items()
            .iter()
            .filter_map(|i| i.get("sk")?.as_s().ok().cloned())
            .collect())
    }

    async fn bump(&self, pk: &str, sk: &str) -> Result<u64> {
        let out = self
            .client
            .update_item()
            .table_name(&self.name)
            .key("pk", A::S(pk.into()))
            .key("sk", A::S(sk.into()))
            .update_expression("ADD n :one")
            .expression_attribute_values(":one", A::N("1".into()))
            .return_values(ReturnValue::UpdatedNew)
            .send()
            .await
            .map_err(|e| err("bump", e))?;
        Ok(number(&out.attributes.unwrap_or_default(), "n"))
    }

    async fn tally(&self, pk: &str, sk: &str, expires: u64) -> Result<u64> {
        let out = self
            .client
            .update_item()
            .table_name(&self.name)
            .key("pk", A::S(pk.into()))
            .key("sk", A::S(sk.into()))
            .update_expression("ADD n :one SET #expires = :expires")
            .expression_attribute_names("#expires", "expires")
            .expression_attribute_values(":one", A::N("1".into()))
            .expression_attribute_values(":expires", A::N(expires.to_string()))
            .return_values(ReturnValue::UpdatedNew)
            .send()
            .await
            .map_err(|e| err("tally", e))?;
        Ok(number(&out.attributes.unwrap_or_default(), "n"))
    }

    async fn counter(&self, pk: &str, sk: &str) -> Result<u64> {
        let out = self
            .client
            .get_item()
            .table_name(&self.name)
            .key("pk", A::S(pk.into()))
            .key("sk", A::S(sk.into()))
            // A stale version would make a tab believe it missed nothing.
            .consistent_read(true)
            .send()
            .await
            .map_err(|e| err("get", e))?;
        Ok(number(&out.item.unwrap_or_default(), "n"))
    }
}

pub struct Gateway(aws_sdk_apigatewaymanagement::Client);

#[async_trait::async_trait]
impl Sockets for Gateway {
    async fn send(&self, connection: &str, body: &str) -> Result<bool> {
        let r = self
            .0
            .post_to_connection()
            .connection_id(connection)
            .data(aws_sdk_apigatewaymanagement::primitives::Blob::new(body))
            .send()
            .await;
        match r {
            Ok(_) => Ok(true),
            Err(e) if e.as_service_error().is_some_and(|e| e.is_gone_exception()) => Ok(false),
            Err(e) => Err(err("send", e)),
        }
    }
}

/// From `LIVE_TABLE` and `LIVE_URL`; None where live updates aren't set up.
pub async fn from_env() -> Result<Option<Live>> {
    let Ok(url) = std::env::var("LIVE_URL") else {
        return Ok(None);
    };
    let conf = aws_config::load_from_env().await;
    let gateway = aws_sdk_apigatewaymanagement::config::Builder::from(&conf)
        .endpoint_url(url.replacen("wss://", "https://", 1))
        .build();
    Ok(Some(Live {
        store: Arc::new(Table::new(&conf)?),
        sockets: Arc::new(Gateway(aws_sdk_apigatewaymanagement::Client::from_conf(
            gateway,
        ))),
        url: url.into(),
    }))
}
