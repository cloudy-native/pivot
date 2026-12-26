//! Router tests. The database tests run against a local Postgres with
//! pgvector when `PIVOT_TEST_PG` is set (CI sets it), e.g.
//! `PIVOT_TEST_PG=postgres://postgres@localhost:54329/pivot cargo test`.
use super::*;
use axum::{body::Body, http::Request};
use db::pg::Pg;
use http_body_util::BodyExt;
use lambda_http::aws_lambda_events::apigw::{
    ApiGatewayRequestAuthorizer, ApiGatewayRequestAuthorizerJwtDescription,
    ApiGatewayV2httpRequestContext,
};
use tower::ServiceExt;

/// Call a tool that must succeed.
macro_rules! call {
    ($c:expr, $token:expr, $sid:expr, $name:expr, $args:tt) => {{
        let (err, v) = tool(&$c.app, &$token, &$sid, $name, json!($args)).await;
        assert!(!err, "{}: {v}", $name);
        v
    }};
}

mod alerts;
mod builds;
mod demo;
mod edge;
mod github;
mod history;
mod home;
mod import;
mod limits;
mod live;
mod load;
mod mcp;
mod milestones;
mod oauth;
mod projects;
mod push;
mod releases;
mod sessions;
mod tasks;
mod tenancy;
mod trackers;

const URL: &str = "https://pivot.example.com";

/// An app with every optional service off. A test names only what it turns on: `App { live, ..base(url) }`.
fn base(url: &str) -> App {
    App {
        db: Db(Arc::new(Pg::new(url))),
        url: URL.into(),
        import: None,
        live: None,
        push: None,
        github: None,
        trackers: None,
        ctx_cache: Default::default(),
        free: false,
        edge: None,
    }
}

fn app(url: &str) -> Router {
    router(base(url))
}

fn ctx_for(sub: &str, email: &str) -> RequestContext {
    let mut jwt = ApiGatewayRequestAuthorizerJwtDescription::default();
    jwt.claims = HashMap::from([
        ("sub".into(), sub.into()),
        ("email".into(), email.into()),
        ("email_verified".into(), "true".into()),
    ]);
    let mut auth = ApiGatewayRequestAuthorizer::default();
    auth.jwt = Some(jwt);
    let mut rc = ApiGatewayV2httpRequestContext::default();
    rc.authorizer = Some(auth);
    RequestContext::ApiGatewayV2(rc)
}

struct Client {
    app: Router,
    who: Option<RequestContext>,
}

impl Client {
    async fn call(&self, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        let mut req = Request::builder().method(method).uri(path);
        if let Some(who) = &self.who {
            req = req.extension(who.clone());
        }
        let req = match body {
            Some(b) => req
                .header("content-type", "application/json")
                .body(Body::from(b.to_string())),
            None => req.body(Body::empty()),
        }
        .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let v = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap()
        };
        (status, v)
    }
}

/// A signed-in client with the demo projects, or None to skip.
async fn signed_in() -> Option<Client> {
    let c = signed_in_empty().await?;
    let (s, b) = c.call("POST", "/api/demo", None).await;
    assert_eq!(s, StatusCode::NO_CONTENT, "{b}");
    Some(c)
}

/// A signed-in client on the test database, new to Stephen, or None to skip.
async fn signed_in_empty() -> Option<Client> {
    let url = std::env::var("PIVOT_TEST_PG").ok()?;
    let _ = tracing_subscriber::fmt().with_test_writer().try_init();
    let db = Db(Arc::new(Pg::new(&url)));
    db::migrate::run(&db).await.expect("migrations apply");
    let sub = Uuid::new_v4().to_string();
    Some(Client {
        app: app(&url),
        who: Some(ctx_for(&sub, &format!("t.{}@example.com", &sub[..8]))),
    })
}

#[tokio::test]
async fn health_is_public_and_unknown_is_404() {
    let c = Client {
        app: app("postgres://unused"),
        who: None,
    };
    let (s, b) = c.call("GET", "/api/health", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b["status"], "ok");
    let (s, b) = c.call("GET", "/api/nope", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(b["error"], "not_found");
}

#[tokio::test]
async fn data_routes_need_claims() {
    let c = Client {
        app: app("postgres://unused"),
        who: None,
    };
    assert_eq!(
        c.call("GET", "/api/snapshot", None).await.0,
        StatusCode::UNAUTHORIZED
    );
}

fn by_key<'a>(list: &'a Value, key: &str) -> &'a Value {
    list.as_array()
        .unwrap()
        .iter()
        .find(|x| x["key"] == key)
        .unwrap_or_else(|| panic!("no {key}"))
}

/// Seeded demo: projects at every stage, tracks, a milestone, places, artifacts.
const SEED_ISSUES: usize = 30;

#[tokio::test]
async fn preferences_round_trip() {
    let Some(c) = signed_in().await else { return };
    let (_, snap) = c.call("GET", "/api/snapshot", None).await;
    let users = snap["users"].as_array().unwrap();
    let me = users.iter().find(|u| u["id"] == snap["me"]).unwrap();
    assert_eq!(
        (me["priorities"].as_str(), me["persona"].clone()),
        (Some(""), Value::Null)
    );

    let (s, m) = c
        .call(
            "PATCH",
            "/api/me",
            Some(json!({ "priorities": "Ship guest checkout", "persona": "lead" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{m}");
    assert_eq!(
        (
            m["priorities"].as_str(),
            m["persona"].as_str(),
            m["workStyle"].as_str()
        ),
        (Some("Ship guest checkout"), Some("lead"), Some(""))
    );
    let (_, m) = c
        .call("PATCH", "/api/me", Some(json!({ "persona": null })))
        .await;
    assert_eq!(
        (m["persona"].clone(), m["priorities"].as_str()),
        (Value::Null, Some("Ship guest checkout"))
    );
    assert_eq!(
        c.call("PATCH", "/api/me", Some(json!({ "persona": "wizard" })))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        c.call("PATCH", "/api/me", Some(json!({ "name": "Root" })))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[derive(Default)]
struct Queued(std::sync::Mutex<Vec<importer::JobMsg>>);

#[async_trait::async_trait]
impl importer::Queue for Queued {
    async fn send(&self, msg: importer::JobMsg, _delay: u32) -> importer::Result<()> {
        self.0.lock().unwrap().push(msg);
        Ok(())
    }
}

/// One MCP request with a bearer token; returns status, session header, body.
async fn mcp(
    app: &Router,
    token: &str,
    session: Option<&str>,
    body: Value,
) -> (StatusCode, Option<String>, Value) {
    let mut req = Request::builder()
        .method("POST")
        .uri("/mcp")
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .header("authorization", format!("Bearer {token}"));
    if let Some(s) = session {
        req = req.header("mcp-session-id", s);
    }
    let res = app
        .clone()
        .oneshot(req.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let sid = res
        .headers()
        .get("mcp-session-id")
        .map(|v| v.to_str().unwrap().to_owned());
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let v = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, sid, v)
}

/// tools/call; returns (isError, parsed JSON or text).
async fn tool(app: &Router, token: &str, session: &str, name: &str, args: Value) -> (bool, Value) {
    let (s, _, v) = mcp(
        app,
        token,
        Some(session),
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": args } }),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let r = &v["result"];
    let text = r["content"][0]["text"].as_str().unwrap_or("");
    (
        r["isError"] == true,
        serde_json::from_str(text).unwrap_or_else(|_| json!(text)),
    )
}

/// A signed-in client with a write token and an MCP session.
async fn mcp_client() -> Option<(Client, String, String)> {
    let c = signed_in().await?;
    let (_, t) = c
        .call("POST", "/api/tokens", Some(json!({ "name": "test" })))
        .await;
    let token = t["token"].as_str().unwrap().to_owned();
    let (_, sid, _) = mcp(
        &c.app,
        &token,
        None,
        json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": "test", "version": "1" } } }),
    )
    .await;
    Some((c, token, sid.unwrap()))
}

fn keys(v: &Value) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| x["key"].as_str().map(str::to_owned))
        .collect()
}

/// Connect as `name` and get its session id.
async fn session(c: &Client, token: &str, name: &str) -> String {
    let (_, sid, _) = mcp(
        &c.app,
        token,
        None,
        json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": name, "version": "1" } } }),
    )
    .await;
    sid.unwrap()
}
