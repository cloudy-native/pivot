//! A stand-in for GitHub and Linear. Each address or query answers what it was given.
use crate::{Reply, Request, Result, Transport};
use serde_json::Value;
use std::sync::{Arc, Mutex};

#[derive(Default, Clone)]
pub struct Fake(Arc<Mutex<Inner>>);

#[derive(Default)]
struct Inner {
    /// Part of the path or query, status, body. The last match answers.
    replies: Vec<(String, u16, Value)>,
    /// Path or query, and the token.
    sent: Vec<(String, String)>,
}

impl Fake {
    pub fn on(&self, part: &str, status: u16, body: Value) {
        self.0
            .lock()
            .unwrap()
            .replies
            .push((part.into(), status, body));
    }

    pub fn sent(&self) -> Vec<(String, String)> {
        self.0.lock().unwrap().sent.clone()
    }
}

#[async_trait::async_trait]
impl Transport for Fake {
    async fn send(&self, req: &Request, token: &str) -> Result<Reply> {
        let mut f = self.0.lock().unwrap();
        let what = req.query().unwrap_or_else(|| req.path());
        f.sent.push((what.clone(), token.into()));
        let hit = f.replies.iter().rev().find(|(p, ..)| what.contains(p));
        let (status, body) = hit.map_or((404, Value::Null), |(_, s, b)| (*s, b.clone()));
        Ok(Reply {
            status,
            limited: status == 429,
            body: body.to_string(),
        })
    }
}
