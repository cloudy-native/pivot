//! Signing in from an MCP client: discovery to tool call, what is refused,
//! and that a grant stays in the workspace of whoever gave it.
use super::*;
use url::Url;

const CLAUDE: &str = "https://claude.ai/api/mcp/auth_callback";
// RFC 7636, appendix B.
const VERIFIER: &str = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE: &str = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

async fn send(app: &Router, method: &str, uri: &str, kind: &str, body: String) -> Reply {
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", kind)
        .body(Body::from(body))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let (parts, body) = res.into_parts();
    let bytes = body.collect().await.unwrap().to_bytes();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (parts.status, parts.headers, body)
}
type Reply = (StatusCode, axum::http::HeaderMap, Value);

async fn register(app: &Router) -> String {
    let body = json!({ "client_name": "Claude", "redirect_uris": [CLAUDE] });
    let (s, _, v) = send(
        app,
        "POST",
        "/oauth/register",
        "application/json",
        body.to_string(),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    v["client_id"].as_str().unwrap().to_owned()
}

fn request(client: &str) -> Value {
    json!({
        "response_type": "code", "client_id": client, "redirect_uri": CLAUDE, "state": "s&1",
        "code_challenge": CHALLENGE, "code_challenge_method": "S256",
        "scope": "pivot:read pivot:write", "resource": format!("{URL}/mcp"),
    })
}

fn form(pairs: &[(&str, &str)]) -> String {
    url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(pairs)
        .finish()
}

async fn token(app: &Router, pairs: &[(&str, &str)]) -> Reply {
    let kind = "application/x-www-form-urlencoded";
    send(app, "POST", "/oauth/token", kind, form(pairs)).await
}

/// The parameters on the address the person is sent back to.
fn back(v: &Value) -> HashMap<String, String> {
    let u = Url::parse(v["redirect"].as_str().unwrap_or_else(|| panic!("{v}"))).unwrap();
    assert!(u.as_str().starts_with(CLAUDE), "{u}");
    u.query_pairs().into_owned().collect()
}

async fn code(c: &Client, client: &str, allow: &str) -> String {
    let body = json!({ "request": request(client), "allow": allow });
    let (s, v) = c.call("POST", "/api/oauth/authorize", Some(body)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let q = back(&v);
    assert_eq!((q["state"].as_str(), q["iss"].as_str()), ("s&1", URL));
    q["code"].clone()
}

async fn exchange(app: &Router, client: &str, code: &str) -> Reply {
    let pairs = [
        ("grant_type", "authorization_code"),
        ("client_id", client),
        ("code", code),
        ("redirect_uri", CLAUDE),
        ("code_verifier", VERIFIER),
    ];
    token(app, &pairs).await
}

async fn refresh(app: &Router, client: &str, refresh: &str) -> Reply {
    let pairs = [
        ("grant_type", "refresh_token"),
        ("client_id", client),
        ("refresh_token", refresh),
    ];
    token(app, &pairs).await
}

/// The whole flow for `c`: (client id, token response).
pub async fn connect(c: &Client, allow: &str) -> (String, Value) {
    let client = register(&c.app).await;
    let code = code(c, &client, allow).await;
    let (s, h, v) = exchange(&c.app, &client, &code).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(h["cache-control"], "no-store");
    (client, v)
}

pub fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_else(|| panic!("no {k}: {v}"))
}

async fn works(app: &Router, access: &str) -> bool {
    let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
    mcp(app, access, None, ping).await.0 == StatusCode::OK
}

fn refused((s, _, v): Reply, error: &str) {
    assert_eq!(
        (s, text(&v, "error")),
        (StatusCode::BAD_REQUEST, error),
        "{v}"
    );
}

async fn sql(q: &str, param: &str) {
    let pg = Pg::new(std::env::var("PIVOT_TEST_PG").unwrap());
    db::Backend::query(&pg, q, &[("p", db::p(param))])
        .await
        .unwrap();
}
/// Row of a token or code, by its hash in `col`.
fn row(col: &str) -> String {
    format!("{col} = encode(sha256(convert_to(:p, 'UTF8')), 'hex')")
}

#[tokio::test]
async fn a_client_can_find_its_way_from_the_401() {
    let app = app("postgres://unused");
    let (s, h, _) = send(&app, "POST", "/mcp", "application/json", "{}".into()).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let challenge = h["www-authenticate"].to_str().unwrap();
    let meta = challenge
        .split("resource_metadata=\"")
        .nth(1)
        .and_then(|m| m.split('"').next())
        .unwrap_or_else(|| panic!("{challenge}"));
    let path = meta.strip_prefix(URL).unwrap();
    let (s, _, r) = send(&app, "GET", path, "", String::new()).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r["resource"], format!("{URL}/mcp"));
    assert_eq!(r["authorization_servers"], json!([URL]));

    let path = "/.well-known/oauth-authorization-server";
    let (_, _, a) = send(&app, "GET", path, "", String::new()).await;
    assert_eq!(a["issuer"], URL);
    assert_eq!(a["code_challenge_methods_supported"], json!(["S256"]));
    assert_eq!(a["registration_endpoint"], format!("{URL}/oauth/register"));
}

#[tokio::test]
async fn sign_in_refresh_and_revoke() {
    let Some(c) = signed_in().await else { return };
    let client = register(&c.app).await;
    let q = request(&client);
    let q: Vec<(&str, &str)> = q
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str().unwrap()))
        .collect();
    let path = format!("/api/oauth/authorize?{}", form(&q));
    let (s, v) = c.call("GET", &path, None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        v,
        json!({ "name": "Claude", "host": "claude.ai", "local": false, "write": true })
    );

    let one = code(&c, &client, "write").await;
    // Allowed but not yet collected: nothing to list.
    let (_, list) = c.call("GET", "/api/tokens", None).await;
    assert_eq!(list, json!([]));
    let (_, _, t) = exchange(&c.app, &client, &one).await;
    assert_eq!(t["token_type"], "Bearer");
    assert_eq!(t["expires_in"], 3600);
    assert_eq!(t["scope"], "pivot:read pivot:write");
    let (access, first) = (text(&t, "access_token"), text(&t, "refresh_token"));

    // It works like any other token, sessions and writing included.
    let init = json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {} });
    let (s, sid, _) = mcp(&c.app, access, None, init).await;
    assert_eq!(s, StatusCode::OK);
    let args = json!({ "text": "from claude.ai", "kind": "spark" });
    let (err, v) = tool(&c.app, access, &sid.unwrap(), "capture", args).await;
    assert!(!err, "{v}");
    // But only at /mcp, and only as itself.
    assert!(!works(&c.app, first).await);
    assert!(!works(&c.app, &one).await);

    // Refresh: a new pair, and the old one lingers only for a moment.
    let (s, _, t2) = refresh(&c.app, &client, first).await;
    assert_eq!(s, StatusCode::OK, "{t2}");
    assert_ne!(t2["refresh_token"], t["refresh_token"]);
    assert!(works(&c.app, access).await && works(&c.app, text(&t2, "access_token")).await);
    refused(
        refresh(&c.app, "someone-else", text(&t2, "refresh_token")).await,
        "invalid_grant",
    );
    // The response got lost: the same refresh token again is fine.
    let (s, _, t3) = refresh(&c.app, &client, first).await;
    assert_eq!(s, StatusCode::OK, "{t3}");

    // Expiry.
    let access = text(&t3, "access_token");
    let expire = format!(
        "UPDATE api_tokens SET expires_at = now() WHERE {}",
        row("token_hash")
    );
    sql(&expire, access).await;
    assert!(!works(&c.app, access).await);
    let (_, _, t4) = refresh(&c.app, &client, text(&t3, "refresh_token")).await;
    let access = text(&t4, "access_token");
    assert!(works(&c.app, access).await);

    // Listed and revoked with the rest.
    let (_, list) = c.call("GET", "/api/tokens", None).await;
    assert_eq!(list.as_array().unwrap().len(), 1, "{list}");
    assert_eq!(list[0]["name"], "Claude (claude.ai)");
    assert_eq!(list[0]["signedIn"], true);
    let path = format!("/api/tokens/{}", text(&list[0], "id"));
    assert_eq!(
        c.call("DELETE", &path, None).await.0,
        StatusCode::NO_CONTENT
    );
    assert!(!works(&c.app, access).await);
    refused(
        refresh(&c.app, &client, text(&t4, "refresh_token")).await,
        "invalid_grant",
    );
}

#[tokio::test]
async fn read_only_sign_in_cannot_write() {
    let Some(c) = signed_in().await else { return };
    let (_, t) = connect(&c, "read").await;
    assert_eq!(t["scope"], "pivot:read");
    let access = text(&t, "access_token");
    let (err, v) = tool(&c.app, access, "", "capture", json!({ "text": "x" })).await;
    assert!(err, "{v}");
    let (err, v) = tool(&c.app, access, "", "projects", json!({})).await;
    assert!(!err, "{v}");

    // An app that asked only to read can't be given more.
    let client = register(&c.app).await;
    let mut r = request(&client);
    r["scope"] = json!("pivot:read");
    let body = json!({ "request": r, "allow": "write" });
    let (s, _) = c.call("POST", "/api/oauth/authorize", Some(body)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn codes_and_refresh_tokens_used_twice_end_the_connection() {
    let Some(c) = signed_in().await else { return };
    let client = register(&c.app).await;
    let one = code(&c, &client, "write").await;
    let (_, _, t) = exchange(&c.app, &client, &one).await;
    refused(exchange(&c.app, &client, &one).await, "invalid_grant");
    assert!(!works(&c.app, text(&t, "access_token")).await);

    let (client, t) = connect(&c, "write").await;
    let old = text(&t, "refresh_token");
    let (_, _, t2) = refresh(&c.app, &client, old).await;
    let age = format!(
        "UPDATE api_tokens SET refreshed_at = now() - interval '2 minutes' WHERE {}",
        row("prev_refresh_hash")
    );
    sql(&age, old).await;
    assert!(!works(&c.app, text(&t, "access_token")).await);
    assert!(works(&c.app, text(&t2, "access_token")).await);
    refused(refresh(&c.app, &client, old).await, "invalid_grant");
    assert!(!works(&c.app, text(&t2, "access_token")).await);
}

#[tokio::test]
async fn bad_requests_are_refused() {
    let Some(c) = signed_in().await else { return };
    let client = register(&c.app).await;
    let ask = async |change: &[(&str, &str)], allow: Value| {
        let mut r = request(&client);
        for (k, v) in change {
            r[*k] = json!(v);
        }
        let body = json!({ "request": r, "allow": allow });
        c.call("POST", "/api/oauth/authorize", Some(body)).await
    };
    // Nothing is sent to an address the client didn't register.
    for change in [
        ("client_id", "nonsense"),
        ("redirect_uri", "https://example.com/"),
        ("redirect_uri", "https://claude.ai/other"),
    ] {
        let (s, v) = ask(&[change], json!("write")).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
        assert!(v["redirect"].is_null(), "{v}");
    }
    // The rest goes back to the client.
    for (change, error) in [
        (("response_type", "token"), "unsupported_response_type"),
        (("code_challenge_method", "plain"), "invalid_request"),
        (("code_challenge", ""), "invalid_request"),
        (("resource", "https://example.com/mcp"), "invalid_target"),
    ] {
        let (_, v) = ask(&[change], json!("write")).await;
        assert_eq!(back(&v)["error"], error);
    }
    let (_, v) = ask(&[], Value::Null).await;
    assert_eq!(back(&v)["error"], "access_denied");

    // Consent needs a signed-in person.
    let anyone = Client {
        app: c.app.clone(),
        who: None,
    };
    let body = json!({ "request": request(&client), "allow": "write" });
    let (s, _) = anyone
        .call("POST", "/api/oauth/authorize", Some(body))
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    // Exchange: every part has to match, and a failed try doesn't spend the code.
    let one = code(&c, &client, "write").await;
    let good = [
        ("grant_type", "authorization_code"),
        ("client_id", client.as_str()),
        ("code", one.as_str()),
        ("redirect_uri", CLAUDE),
        ("code_verifier", VERIFIER),
    ];
    for (i, error) in [
        (0, "unsupported_grant_type"),
        (1, "invalid_grant"),
        (2, "invalid_grant"),
        (3, "invalid_grant"),
        (4, "invalid_grant"),
    ] {
        let mut bad = good;
        bad[i].1 = "wrong";
        refused(token(&c.app, &bad).await, error);
    }
    let other = [&good[..], &[("resource", "https://example.com/mcp")]].concat();
    refused(token(&c.app, &other).await, "invalid_target");
    assert_eq!(token(&c.app, &good).await.0, StatusCode::OK);

    let late = code(&c, &client, "write").await;
    let age = format!(
        "UPDATE api_tokens SET created_at = now() - interval '6 minutes' WHERE {}",
        row("code_hash")
    );
    sql(&age, &late).await;
    refused(exchange(&c.app, &client, &late).await, "invalid_grant");

    let kind = "application/json";
    refused(
        send(&c.app, "POST", "/oauth/token", kind, "{}".into()).await,
        "invalid_request",
    );
    let body = json!({ "redirect_uris": ["http://example.com/cb"] }).to_string();
    refused(
        send(&c.app, "POST", "/oauth/register", kind, body).await,
        "invalid_redirect_uri",
    );
}

/// Two people connect the same app (same client id) to the same Stephen. Each
/// connection sees its own workspace, before and after a refresh.
#[tokio::test]
async fn a_grant_stays_in_the_workspace_of_whoever_gave_it() {
    let Some(a) = signed_in().await else { return };
    let mut b = signed_in().await.unwrap();
    b.app = a.app.clone();
    let marker = format!("hush{}", Uuid::new_v4().simple());
    let project = json!({ "name": marker, "key": "ZSEC", "brief": marker });
    let (s, _) = a.call("POST", "/api/projects", Some(project)).await;
    assert_eq!(s, StatusCode::CREATED);

    let (client, ta) = connect(&a, "write").await;
    let (client_b, tb) = connect(&b, "write").await;
    assert_eq!(client, client_b, "the client says nothing about who");
    let (_, _, ta2) = refresh(&a.app, &client, text(&ta, "refresh_token")).await;
    let (_, _, tb2) = refresh(&b.app, &client, text(&tb, "refresh_token")).await;

    for (t, sees) in [(&ta, true), (&ta2, true), (&tb, false), (&tb2, false)] {
        let access = text(t, "access_token");
        let (err, v) = tool(&a.app, access, "", "projects", json!({})).await;
        assert!(!err, "{v}");
        assert_eq!(v.to_string().contains(&marker), sees, "{v}");
        let args = json!({ "project": "ZSEC", "text": "" });
        let (err, v) = tool(&a.app, access, "", "search", args).await;
        assert_eq!(err, !sees, "{v}");
        let brief = json!({ "jsonrpc": "2.0", "id": 1, "method": "resources/read",
            "params": { "uri": "stephen://project/ZSEC/brief" } });
        let (_, _, v) = mcp(&a.app, access, None, brief).await;
        assert_eq!(v.to_string().contains(&marker), sees, "{v}");
        let args = json!({ "project": "ZSEC", "name": "taken" });
        if !sees {
            let (err, v) = tool(&a.app, access, "", "project_update", args).await;
            assert!(err, "{v}");
        }
    }

    // Neither can see or revoke the other's connection.
    let (_, la) = a.call("GET", "/api/tokens", None).await;
    let (_, lb) = b.call("GET", "/api/tokens", None).await;
    assert_eq!(
        (la.as_array().unwrap().len(), lb.as_array().unwrap().len()),
        (1, 1)
    );
    let path = format!("/api/tokens/{}", text(&la[0], "id"));
    assert_eq!(b.call("DELETE", &path, None).await.0, StatusCode::NOT_FOUND);
    assert!(works(&a.app, text(&ta2, "access_token")).await);
}
