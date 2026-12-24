//! Notifications: when an agent hands the human a step, each device that asked
//! for it gets a push message (Web Push, RFC 8030) through its browser maker's
//! service. The `push` crate encrypts it for that one browser and sends it.
//!
//! Devices live in the live-updates table, not in Aurora: `w#<workspace>` /
//! `p#<hash of the address>`, as long as the app is opened there twice a year.
use super::*;
use ::push::{Device, Message, Sender, Signer, encrypt};
use axum::routing::post;
use futures_util::future::join_all;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::OnceCell;

const DEVICE_S: u64 = 180 * 24 * 3600;
const MAX_DEVICES: usize = 20;
/// On a hosted Free stack.
const MAX_FREE_DEVICES: usize = 3;
/// The agent's call waits for this, so not for long.
const PATIENCE: Duration = Duration::from_secs(4);

#[derive(Clone)]
pub struct Push {
    pub store: Arc<dyn ::live::Store>,
    pub keys: Arc<dyn importer::Keys>,
    pub sender: Arc<dyn Sender>,
    signer: Arc<OnceCell<Signer>>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn other(what: &str) -> Error {
    Error::Other(format!("push: {what}"))
}

fn slot(endpoint: &str) -> String {
    format!("p#{}", ::push::hash(endpoint))
}

impl Push {
    pub fn new(
        store: Arc<dyn ::live::Store>,
        keys: Arc<dyn importer::Keys>,
        sender: Arc<dyn Sender>,
    ) -> Self {
        Self {
            store,
            keys,
            sender,
            signer: Default::default(),
        }
    }

    async fn signer(&self) -> Result<&Signer, Error> {
        self.signer
            .get_or_try_init(|| async {
                let sealer = self
                    .keys
                    .sealer()
                    .await
                    .map_err(|e| other(&e.to_string()))?;
                Signer::new(|n| sealer.derive(&format!("pivot web push {n}"))).map_err(crypto)
            })
            .await
    }

    async fn add(&self, ws: Uuid, d: &Device, most: usize) -> Result<(), Error> {
        let pk = format!("w#{ws}");
        let sk = slot(&d.endpoint);
        let known = self.store.keys(&pk, "p#").await.map_err(store)?;
        if known.len() >= most && !known.contains(&sk) {
            return Err(Error::BadRequest(format!(
                "at most {most} devices can get notifications; turn one off first"
            )));
        }
        let value = serde_json::to_string(d).map_err(|e| other(&e.to_string()))?;
        self.store
            .put(&pk, &sk, &value, now() + DEVICE_S)
            .await
            .map_err(store)
    }

    async fn remove(&self, ws: Uuid, endpoint: &str) -> Result<(), Error> {
        self.store
            .take(&format!("w#{ws}"), &slot(endpoint))
            .await
            .map_err(store)?;
        Ok(())
    }

    async fn devices(&self, ws: Uuid) -> Result<Vec<Device>, Error> {
        let pk = format!("w#{ws}");
        let keys = self.store.keys(&pk, "p#").await.map_err(store)?;
        let rows = join_all(keys.iter().map(|k| self.store.get(&pk, k))).await;
        Ok(rows
            .into_iter()
            .filter_map(|r| r.ok().flatten())
            .filter(|r| r.expires > now())
            .filter_map(|r| serde_json::from_str(&r.value).ok())
            .collect())
    }

    /// Send to every device; how many the push services took it for. A device
    /// that has turned notifications off is forgotten.
    async fn send(&self, app: &App, ws: Uuid, topic: &str, note: &Value) -> Result<usize, Error> {
        let devices = self.devices(ws).await?;
        if devices.is_empty() {
            return Ok(0);
        }
        let signer = self.signer().await?;
        let plain = note.to_string();
        let sent = join_all(devices.iter().map(async |d| {
            let m = Message {
                endpoint: d.endpoint.clone(),
                authorization: signer
                    .authorization(&d.endpoint, &app.url)
                    .map_err(crypto)?,
                topic: topic.to_owned(),
                body: encrypt(d, plain.as_bytes()).map_err(crypto)?,
            };
            match self.sender.send(m).await {
                Ok(200..=299) => Ok(true),
                Ok(404 | 410) => {
                    self.remove(ws, &d.endpoint).await?;
                    Ok(false)
                }
                Ok(status) => Err(other(&format!("the service answered {status}"))),
                Err(e) => Err(other(&e)),
            }
        }))
        .await;
        Ok(sent
            .into_iter()
            .filter(|r: &Result<bool, Error>| match r {
                Ok(ok) => *ok,
                Err(e) => {
                    tracing::warn!(error = %e, "one device not notified");
                    false
                }
            })
            .count())
    }

    /// Tell the human's devices about the step an agent handed over. Never
    /// fails: the step is saved, and Home shows it.
    pub async fn needs_you(&self, app: &App, ctx: repo::Ctx, issue: &Value) {
        let work = async {
            // Devices first: without one, the database isn't asked.
            if self
                .store
                .keys(&format!("w#{}", ctx.ws), "p#")
                .await
                .map_err(store)?
                .is_empty()
            {
                return Ok(0);
            }
            let id = |k: &str| issue[k].as_str().and_then(|s| s.parse::<Uuid>().ok());
            let (Some(task), Some(project)) = (id("id"), id("projectId")) else {
                return Ok(0);
            };
            if !db::pivot::notifies(&app.db, ctx, project).await? {
                return Ok(0);
            }
            self.send(app, ctx.ws, &task.simple().to_string(), &note(issue))
                .await
        };
        match tokio::time::timeout(PATIENCE, work).await {
            Ok(Ok(_)) => {}
            Ok(Err(e)) => tracing::warn!(error = %e, "notification not sent"),
            Err(_) => tracing::warn!("notification timed out"),
        }
    }
}

fn crypto(e: ::push::Error) -> Error {
    other(&e.to_string())
}

fn store(e: ::live::Error) -> Error {
    other(&e.to_string())
}

/// What the notification says. Push services take 4 KB, so long steps are cut.
fn note(issue: &Value) -> Value {
    let text = |k: &str| issue[k].as_str().unwrap_or("").trim();
    let place = match text("needsWhere") {
        "" => String::new(),
        w => format!(" ({})", cut(w, 60)),
    };
    let body = match text("needsStep") {
        "" => text("summary"),
        step => step,
    };
    json!({
        "title": format!("{} needs you{place}", text("key")),
        "body": cut(body, 400),
        "task": text("id"),
    })
}

fn cut(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", s[..i].trim_end()),
        None => s.to_owned(),
    }
}

// ---------- Routes ----------

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/push", get(key).post(add).delete(remove))
        .route("/api/push/test", post(test))
}

fn service(app: &App) -> Result<&Push, Error> {
    app.push
        .as_ref()
        .ok_or_else(|| Error::BadRequest("notifications aren't set up on this server".into()))
}

/// The key a browser needs to sign up; null where notifications aren't set up.
async fn key(State(app): State<App>, _: live::Workspace) -> ApiResult<Json<Value>> {
    let key = match &app.push {
        Some(push) => Some(push.signer().await?.public().to_owned()),
        None => None,
    };
    Ok(Json(json!({ "key": key })))
}

async fn add(
    State(app): State<App>,
    ws: live::Workspace,
    Json(d): Json<Device>,
) -> ApiResult<StatusCode> {
    d.check().map_err(|e| Error::BadRequest(e.to_string()))?;
    let most = if app.free {
        MAX_FREE_DEVICES
    } else {
        MAX_DEVICES
    };
    service(&app)?.add(ws.0, &d, most).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Gone {
    endpoint: String,
}

async fn remove(
    State(app): State<App>,
    ws: live::Workspace,
    Json(d): Json<Gone>,
) -> ApiResult<StatusCode> {
    service(&app)?.remove(ws.0, &d.endpoint).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Send a sample to every device.
async fn test(State(app): State<App>, ws: live::Workspace) -> ApiResult<Json<Value>> {
    let note = json!({ "title": "Stephen can reach you", "body": "You'll hear when an agent needs you.", "task": "" });
    let sent = service(&app)?.send(&app, ws.0, "test", &note).await?;
    Ok(Json(json!({ "sent": sent })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_steps_fit() {
        let n = note(
            &json!({ "key": "TIDE-1", "id": "x", "needsWhere": "é".repeat(200),
            "needsStep": "字".repeat(2000), "summary": "s" }),
        );
        assert!(n.to_string().len() < 3000);
        let n = note(
            &json!({ "key": "TIDE-1", "id": "x", "needsWhere": null, "needsStep": "", "summary": "Try it" }),
        );
        assert_eq!(
            (&n["title"], &n["body"]),
            (&json!("TIDE-1 needs you"), &json!("Try it"))
        );
    }
}
