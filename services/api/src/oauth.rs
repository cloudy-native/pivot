//! OAuth 2.1 for the MCP endpoint, so clients that can only sign in through
//! a browser (claude.ai's custom connectors) can use it. Follows the MCP
//! authorization spec: protected resource metadata, authorization server
//! metadata, dynamic client registration, code + PKCE, refresh.
//!
//! Stephen is its own authorization server because Cognito has no client
//! registration, which claude.ai needs. People still sign in with Cognito:
//! `/oauth/authorize` is a page of the web app, and its Allow button calls
//! `/api/oauth/authorize` with the ID token like any other app request. That
//! is where a grant gets its workspace.
use crate::{ApiError, ApiResult, App, Caller, mcp::awake};
use axum::{
    Form, Json, Router,
    extract::{Query, State, rejection::FormRejection},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use db::{Error, oauth};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use url::{Host, Url};

pub const SCOPES: &str = "pivot:read pivot:write";

pub fn routes() -> Router<App> {
    Router::new()
        .route("/.well-known/oauth-protected-resource", get(resource))
        .route("/.well-known/oauth-protected-resource/mcp", get(resource))
        .route("/.well-known/oauth-authorization-server", get(server))
        .route("/oauth/register", post(register))
        .route("/oauth/token", post(token))
        .route("/api/oauth/authorize", get(describe).post(authorize))
}

// ---------- Discovery ----------

async fn resource(State(app): State<App>) -> Json<Value> {
    let base = &app.url;
    Json(json!({
        "resource": format!("{base}/mcp"),
        "resource_name": "Stephen",
        "authorization_servers": [&**base],
        "scopes_supported": SCOPES.split(' ').collect::<Vec<_>>(),
        "bearer_methods_supported": ["header"],
    }))
}

async fn server(State(app): State<App>) -> Json<Value> {
    let base = &app.url;
    Json(json!({
        "issuer": &**base,
        "authorization_endpoint": format!("{base}/oauth/authorize"),
        "token_endpoint": format!("{base}/oauth/token"),
        "registration_endpoint": format!("{base}/oauth/register"),
        "scopes_supported": SCOPES.split(' ').collect::<Vec<_>>(),
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": ["none"],
        "code_challenge_methods_supported": ["S256"],
        "authorization_response_iss_parameter_supported": true,
    }))
}

// ---------- Clients ----------

/// A registered client. Its id *is* this, encoded: registration is open to
/// anyone and gives out no secret, so there is nothing to store or to forge.
/// It also means the name is only what the app calls itself; the consent page
/// shows where the code will be sent, which is what counts.
#[derive(Serialize, Deserialize)]
struct Client {
    #[serde(rename = "n")]
    name: String,
    #[serde(rename = "r")]
    redirects: Vec<String>,
}

const MAX_REDIRECTS: usize = 5;
const MAX_URI: usize = 300;
const MAX_NAME: usize = 60;

impl Client {
    fn new(name: &str, redirects: Vec<String>) -> Option<Self> {
        if redirects.is_empty()
            || redirects.len() > MAX_REDIRECTS
            || !redirects.iter().all(|r| redirect(r).is_some())
        {
            return None;
        }
        // Letters, digits and plain punctuation: nothing invisible, nothing
        // that reorders the text around it.
        let name: String = name
            .chars()
            .filter(|c| c.is_alphanumeric() || " -_.,:()[]/&+'".contains(*c))
            .take(MAX_NAME)
            .collect();
        let name = name.trim();
        Some(Self {
            name: if name.is_empty() { "An app" } else { name }.to_owned(),
            redirects,
        })
    }

    fn id(&self) -> String {
        URL_SAFE_NO_PAD.encode(serde_json::to_vec(self).expect("a client is JSON"))
    }

    fn from_id(id: &str) -> Option<Self> {
        let c: Self = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(id).ok()?).ok()?;
        Self::new(&c.name, c.redirects)
    }

    /// Exact match, except that a loopback address may use any port
    /// (RFC 8252 section 7.3).
    fn allows(&self, uri: &str) -> bool {
        let Some(want) = redirect(uri) else {
            return false;
        };
        self.redirects.iter().any(|r| {
            r == uri
                || redirect(r).is_some_and(|mut r| {
                    let mut want = want.clone();
                    is_loopback(&r)
                        && is_loopback(&want)
                        && r.set_port(None).is_ok()
                        && want.set_port(None).is_ok()
                        && r == want
                })
        })
    }
}

fn is_loopback(u: &Url) -> bool {
    match u.host() {
        Some(Host::Domain(d)) => d == "localhost",
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// A usable redirect address: https, or http to this very computer.
fn redirect(uri: &str) -> Option<Url> {
    let u = Url::parse(uri).ok()?;
    let ok = uri.len() <= MAX_URI
        && (u.scheme() == "https" || (u.scheme() == "http" && is_loopback(&u)))
        && u.host().is_some()
        && u.username().is_empty()
        && u.password().is_none()
        && u.fragment().is_none();
    ok.then_some(u)
}

async fn register(body: String) -> Response {
    let refuse = |code: &str, message: &str| oauth_error(StatusCode::BAD_REQUEST, code, message);
    let Ok(v) = serde_json::from_str::<Value>(&body) else {
        return refuse("invalid_client_metadata", "the body must be JSON");
    };
    let redirects = v["redirect_uris"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| r.as_str().unwrap_or_default().to_owned())
        .collect();
    let Some(c) = Client::new(v["client_name"].as_str().unwrap_or_default(), redirects) else {
        return refuse(
            "invalid_redirect_uri",
            "redirect_uris must hold 1 to 5 addresses, each https, or http on localhost",
        );
    };
    let body = json!({
        "client_id": c.id(),
        "client_name": c.name,
        "redirect_uris": c.redirects,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
        "scope": SCOPES,
    });
    no_store((StatusCode::CREATED, Json(body)))
}

// ---------- Consent (called by the web app, signed in) ----------

/// The authorization request, as the client put it in the page's address.
#[derive(Deserialize)]
struct Request {
    #[serde(default)]
    response_type: String,
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    redirect_uri: String,
    #[serde(default)]
    code_challenge: String,
    #[serde(default)]
    code_challenge_method: String,
    #[serde(default)]
    scope: String,
    state: Option<String>,
    resource: Option<String>,
}

impl Request {
    /// The client and where to send the answer. Until both hold, nothing may
    /// be sent anywhere: the person is told instead.
    fn client(&self) -> Result<(Client, Url), ApiError> {
        let bad = |m: &str| ApiError(Error::BadRequest(m.into()));
        let client = Client::from_id(&self.client_id).ok_or_else(|| {
            bad("This app isn't registered with Stephen. Start again from the app.")
        })?;
        if !client.allows(&self.redirect_uri) {
            return Err(bad(
                "This request would send you to an address the app didn't register.",
            ));
        }
        let to = redirect(&self.redirect_uri).expect("allowed, so valid");
        Ok((client, to))
    }

    /// What is wrong with the rest of it, as an OAuth error for the client.
    fn problem(&self, app: &App) -> Option<(&'static str, &'static str)> {
        if self.response_type != "code" {
            return Some(("unsupported_response_type", "response_type must be code"));
        }
        let c = &self.code_challenge;
        let b64 = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
        if self.code_challenge_method != "S256" || c.len() != 43 || !c.bytes().all(b64) {
            return Some(("invalid_request", "PKCE with S256 is required"));
        }
        if !for_us(app, self.resource.as_deref()) {
            return Some(("invalid_target", "resource must be this Stephen's /mcp"));
        }
        None
    }

    /// Whether the app asked to write. One that names no scope we know gets
    /// the choice of both.
    fn wants_write(&self) -> bool {
        let asked: Vec<_> = self.scope.split(' ').collect();
        asked.contains(&"pivot:write") || !asked.contains(&"pivot:read")
    }

    /// The client's address with our answer on it.
    fn answer(&self, app: &App, mut to: Url, params: &[(&str, &str)]) -> Json<Value> {
        {
            let mut q = to.query_pairs_mut();
            q.extend_pairs(params);
            if let Some(s) = &self.state {
                q.append_pair("state", s);
            }
            q.append_pair("iss", &app.url);
        }
        Json(json!({ "redirect": to.as_str() }))
    }
}

/// Is `resource` (RFC 8707) our MCP endpoint? Clients from before the
/// parameter leave it out; the tokens open nothing else either way.
fn for_us(app: &App, resource: Option<&str>) -> bool {
    let norm = |s: &str| Url::parse(s).map(|u| u.as_str().trim_end_matches('/').to_owned());
    resource.is_none_or(|r| norm(r).is_ok_and(|r| Ok(r) == norm(&format!("{}/mcp", app.url))))
}

/// What the consent page shows, or where to go if the request is no good.
async fn describe(
    State(app): State<App>,
    Caller(_): Caller,
    Query(r): Query<Request>,
) -> ApiResult<Json<Value>> {
    let (client, to) = r.client()?;
    if let Some((code, message)) = r.problem(&app) {
        return Ok(r.answer(&app, to, &[("error", code), ("error_description", message)]));
    }
    Ok(Json(json!({
        "name": client.name,
        "host": to.host_str(),
        "local": is_loopback(&to),
        "write": r.wants_write(),
    })))
}

#[derive(Deserialize)]
struct Decision {
    request: Request,
    /// "read", "write", or null for no.
    allow: Option<String>,
}

/// The person's answer. Returns the address to send them back to.
async fn authorize(
    State(app): State<App>,
    Caller(ctx): Caller,
    Json(d): Json<Decision>,
) -> ApiResult<Json<Value>> {
    let r = &d.request;
    let (client, to) = r.client()?;
    if let Some((code, message)) = r.problem(&app) {
        return Ok(r.answer(&app, to, &[("error", code), ("error_description", message)]));
    }
    let scope = match d.allow.as_deref() {
        None => return Ok(r.answer(&app, to, &[("error", "access_denied")])),
        Some("write") if r.wants_write() => "write",
        Some("read") => "read",
        Some(_) => return Err(ApiError(Error::BadRequest("invalid access".into()))),
    };
    let host = to.host_str().unwrap_or_default();
    let name: String = format!("{} ({host})", client.name)
        .chars()
        .take(100)
        .collect();
    let code = oauth::approve(
        &app.db,
        ctx,
        &oauth::Approval {
            name: &name,
            scope,
            client_id: &r.client_id,
            redirect_uri: &r.redirect_uri,
            challenge: &r.code_challenge,
        },
    )
    .await?;
    Ok(r.answer(&app, to, &[("code", &code)]))
}

// ---------- Tokens ----------

fn no_store(r: impl IntoResponse) -> Response {
    let mut r = r.into_response();
    r.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

fn oauth_error(status: StatusCode, code: &str, message: &str) -> Response {
    no_store((
        status,
        Json(json!({ "error": code, "error_description": message })),
    ))
}

async fn token(
    State(app): State<App>,
    form: Result<Form<HashMap<String, String>>, FormRejection>,
) -> Response {
    let refuse = |code: &str, message: &str| oauth_error(StatusCode::BAD_REQUEST, code, message);
    let Ok(Form(f)) = form else {
        return refuse("invalid_request", "send application/x-www-form-urlencoded");
    };
    let get = |k: &str| f.get(k).map_or("", String::as_str);
    if !for_us(&app, f.get("resource").map(String::as_str)) {
        return refuse("invalid_target", "resource must be this Stephen's /mcp");
    }
    let client = get("client_id");
    let issued = match get("grant_type") {
        "authorization_code" => {
            let (code, to, verifier) = (get("code"), get("redirect_uri"), get("code_verifier"));
            awake(|| oauth::exchange(&app.db, code, client, to, verifier)).await
        }
        "refresh_token" => awake(|| oauth::refresh(&app.db, get("refresh_token"), client)).await,
        _ => {
            return refuse(
                "unsupported_grant_type",
                "use authorization_code or refresh_token",
            );
        }
    };
    match issued {
        Ok(Some(t)) => no_store(Json(json!({
            "access_token": t.access,
            "token_type": "Bearer",
            "expires_in": oauth::ACCESS_SECS,
            "refresh_token": t.refresh,
            "scope": if t.scope == "write" { SCOPES } else { "pivot:read" },
        }))),
        Ok(None) => refuse("invalid_grant", "unknown, expired or already used"),
        Err(e) => no_store(ApiError(e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redirects_are_https_or_this_computer() {
        for ok in [
            "https://claude.ai/api/mcp/auth_callback",
            "http://localhost:3118/callback",
            "http://127.0.0.1/callback",
            "http://[::1]:9/cb",
        ] {
            assert!(redirect(ok).is_some(), "{ok}");
        }
        for bad in [
            "",
            "/callback",
            "http://example.com/cb",
            "http://localhost.example.com/cb",
            "https://claude.ai@example.com/cb",
            "https://example.com/cb#x",
            "javascript:alert(1)",
            "data:text/html,x",
        ] {
            assert!(redirect(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn redirects_match_exactly_but_for_a_loopback_port() {
        let c = Client::new(
            "x",
            vec![
                "https://claude.ai/api/mcp/auth_callback".into(),
                "http://localhost/callback".into(),
            ],
        )
        .unwrap();
        assert!(c.allows("https://claude.ai/api/mcp/auth_callback"));
        assert!(c.allows("http://localhost:3118/callback"));
        for bad in [
            "https://claude.ai:444/api/mcp/auth_callback",
            "https://claude.ai/api/mcp/auth_callback/",
            "https://claude.ai/api/mcp/auth_callback?x=1",
            "http://localhost:3118/other",
            "http://127.0.0.1:3118/callback",
            "https://localhost/callback",
        ] {
            assert!(!c.allows(bad), "{bad}");
        }
    }

    #[test]
    fn client_ids_hold_the_client_and_are_checked_again() {
        let c = Client::new("Clau\u{202e}de\n<b>", vec!["https://claude.ai/cb".into()]).unwrap();
        assert_eq!(c.name, "Claudeb");
        let back = Client::from_id(&c.id()).unwrap();
        assert_eq!((back.name, back.redirects), (c.name, c.redirects));
        // Made by hand, skipping registration.
        let forged = Client {
            name: "x".into(),
            redirects: vec!["http://example.com/".into()],
        };
        assert!(Client::from_id(&forged.id()).is_none());
        assert!(Client::from_id("nonsense").is_none());
    }
}
