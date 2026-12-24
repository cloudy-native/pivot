//! In-memory stand-ins for DynamoDB and API Gateway.

use crate::{Live, Result, Row, Sockets, Store};
use std::collections::{BTreeMap, HashSet};
use std::sync::{Arc, Mutex};

#[derive(Default)]
pub struct Memory {
    rows: Mutex<BTreeMap<(String, String), (String, u64)>>,
}

#[async_trait::async_trait]
impl Store for Memory {
    async fn put(&self, pk: &str, sk: &str, value: &str, expires: u64) -> Result<()> {
        self.rows
            .lock()
            .unwrap()
            .insert((pk.into(), sk.into()), (value.into(), expires));
        Ok(())
    }
    async fn get(&self, pk: &str, sk: &str) -> Result<Option<Row>> {
        let rows = self.rows.lock().unwrap();
        Ok(rows.get(&(pk.into(), sk.into())).map(|(v, e)| Row {
            value: v.clone(),
            expires: *e,
        }))
    }
    async fn take(&self, pk: &str, sk: &str) -> Result<Option<Row>> {
        let mut rows = self.rows.lock().unwrap();
        Ok(rows
            .remove(&(pk.into(), sk.into()))
            .map(|(value, expires)| Row { value, expires }))
    }
    async fn keys(&self, pk: &str, prefix: &str) -> Result<Vec<String>> {
        let rows = self.rows.lock().unwrap();
        Ok(rows
            .keys()
            .filter(|(p, s)| p == pk && s.starts_with(prefix))
            .map(|(_, s)| s.clone())
            .collect())
    }
    async fn bump(&self, pk: &str, sk: &str) -> Result<u64> {
        let n = self.counter(pk, sk).await? + 1;
        self.put(pk, sk, &n.to_string(), u64::MAX).await?;
        Ok(n)
    }
    async fn tally(&self, pk: &str, sk: &str, expires: u64) -> Result<u64> {
        let n = self.counter(pk, sk).await? + 1;
        self.put(pk, sk, &n.to_string(), expires).await?;
        Ok(n)
    }
    async fn counter(&self, pk: &str, sk: &str) -> Result<u64> {
        Ok(self
            .get(pk, sk)
            .await?
            .map_or(0, |r| r.value.parse().unwrap()))
    }
}

/// Records what was sent; connections in `gone` have closed.
#[derive(Default)]
pub struct Sent {
    pub log: Mutex<Vec<(String, serde_json::Value)>>,
    pub gone: Mutex<HashSet<String>>,
}

#[async_trait::async_trait]
impl Sockets for Sent {
    async fn send(&self, connection: &str, body: &str) -> Result<bool> {
        if self.gone.lock().unwrap().contains(connection) {
            return Ok(false);
        }
        self.log
            .lock()
            .unwrap()
            .push((connection.into(), serde_json::from_str(body).unwrap()));
        Ok(true)
    }
}

pub fn live() -> (Live, Arc<Sent>) {
    let sent = Arc::new(Sent::default());
    let live = Live {
        store: Arc::new(Memory::default()),
        sockets: sent.clone(),
        url: "wss://live.example.com/live".into(),
    };
    (live, sent)
}
