//! Notifications: who gets one, and when.
use super::*;
use crate::push::Push;
use ::push::{Message, Sender};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};

/// Records messages; addresses ending in "gone" have unsubscribed.
#[derive(Default)]
struct Sent(Mutex<Vec<(String, usize)>>);

#[async_trait::async_trait]
impl Sender for Sent {
    async fn send(&self, m: Message) -> Result<u16, String> {
        assert!(m.authorization.starts_with("vapid t="));
        assert!(m.topic.len() <= 32, "{}", m.topic);
        if m.endpoint.ends_with("gone") {
            return Ok(410);
        }
        self.0.lock().unwrap().push((m.endpoint, m.body.len()));
        Ok(201)
    }
}

impl Sent {
    fn take(&self) -> Vec<String> {
        self.0.lock().unwrap().drain(..).map(|m| m.0).collect()
    }
}

fn with_push(sent: Arc<Sent>) -> Router {
    let (live, _) = ::live::fixtures::live();
    let sealer = jira::seal::Sealer::new("push-test-secret-push-test-secret-push").unwrap();
    router(App {
        db: Db(Arc::new(Pg::new(&std::env::var("PIVOT_TEST_PG").unwrap()))),
        url: URL.into(),
        import: None,
        live: None,
        push: Some(Push::new(
            live.store,
            Arc::new(importer::StaticKeys(Arc::new(sealer))),
            sent,
        )),
        github: None,
        trackers: None,
        ctx_cache: Default::default(),
        free: false,
    })
}

/// A made-up browser. Its keys are built here so that none sit in the source.
fn device(name: &str) -> Value {
    let key = ::push::Signer::new(|n| [n + 1; 32]).unwrap();
    json!({ "endpoint": format!("https://fcm.googleapis.com/fcm/send/{name}"), "keys": {
        "p256dh": key.public(), "auth": B64.encode([7; 16]) } })
}

#[tokio::test]
async fn a_step_notifies_the_devices_of_its_own_workspace() {
    let Some((mut c, token, sid)) = mcp_client().await else {
        return;
    };
    let mut b = signed_in().await.unwrap();
    let sent = Arc::new(Sent::default());
    c.app = with_push(sent.clone());
    b.app = c.app.clone();

    let (s, k) = c.call("GET", "/api/push", None).await;
    assert_eq!((s, k["key"].as_str().unwrap().len()), (StatusCode::OK, 87));
    for (who, name) in [(&c, "phone"), (&c, "phone"), (&c, "gone"), (&b, "theirs")] {
        let (s, e) = who.call("POST", "/api/push", Some(device(name))).await;
        assert_eq!(s, StatusCode::NO_CONTENT, "{e}");
    }
    let mut evil = device("x");
    evil["endpoint"] = json!("https://169.254.169.254/latest");
    let (s, _) = c.call("POST", "/api/push", Some(evil)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let phone = "https://fcm.googleapis.com/fcm/send/phone".to_owned();
    let step = json!({ "task": "RECIPE-1", "where": "Mac", "step": "Sign the build" });
    let (err, r) = tool(&c.app, &token, &sid, "needs_you", step.clone()).await;
    assert!(!err, "{r}");
    assert_eq!(
        sent.take(),
        [phone.clone()],
        "once, and not to the other workspace"
    );
    // Other work is quiet.
    tool(&c.app, &token, &sid, "start", json!({ "task": "RECIPE-1" })).await;
    assert!(sent.take().is_empty());

    // Muted.
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let p = by_key(&snap["projects"], "RECIPE");
    assert_eq!(p["notify"], true);
    let path = format!("/api/projects/{}", p["id"].as_str().unwrap());
    let (s, p) = c
        .call("PATCH", &path, Some(json!({ "notify": false })))
        .await;
    assert_eq!((s, &p["notify"]), (StatusCode::OK, &json!(false)));
    let (err, _) = tool(&c.app, &token, &sid, "needs_you", step.clone()).await;
    assert!(!err);
    assert!(sent.take().is_empty());
    c.call("PATCH", &path, Some(json!({ "notify": true })))
        .await;

    // A test message reaches this workspace only; the browser that left is forgotten.
    let (_, r) = c.call("POST", "/api/push/test", None).await;
    assert_eq!(r["sent"], 1);
    assert_eq!(sent.take(), [phone.clone()]);

    // Turned off.
    let (s, _) = b
        .call("DELETE", "/api/push", Some(json!({ "endpoint": phone })))
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (_, r) = c.call("POST", "/api/push/test", None).await;
    assert_eq!(r["sent"], 1, "someone else can't turn it off");
    c.call("DELETE", "/api/push", Some(json!({ "endpoint": phone })))
        .await;
    sent.take();
    let (err, _) = tool(&c.app, &token, &sid, "needs_you", step).await;
    assert!(!err);
    assert!(sent.take().is_empty());
}

#[tokio::test]
async fn notifications_may_be_off_and_need_a_sign_in() {
    let Some(mut c) = signed_in().await else {
        return;
    };
    assert_eq!(
        c.call("GET", "/api/push", None).await,
        (StatusCode::OK, json!({ "key": null }))
    );
    let (s, _) = c.call("POST", "/api/push", Some(device("x"))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    c.who = None;
    for (m, path, body) in [
        ("GET", "/api/push", None),
        ("POST", "/api/push", Some(device("x"))),
        ("DELETE", "/api/push", Some(device("x"))),
        ("POST", "/api/push/test", None),
    ] {
        assert_eq!(
            c.call(m, path, body).await.0,
            StatusCode::UNAUTHORIZED,
            "{m} {path}"
        );
    }
}
