//! Read-only Jira Cloud client for the Stephen importer.
//!
//! Stephen never changes anything in Jira. That is enforced, not promised:
//! - The [`Transport`] trait has one operation, `get`, taking a
//!   [`guard::ReadRequest`], which can only name an allowlisted read endpoint
//!   and has no method or body.
//! - [`http::HttpTransport`] is the only code in the workspace that may use an
//!   HTTP client, and it only calls `.get(...)`; redirects are not followed.
//! - `tests/read_only.rs` fails if any source file breaks either rule.
//!
//! Auth is a Jira Cloud site, an account email and an API token (basic auth).
//! An API token acts with the account's own permissions, so connect with a
//! read-only account (Browse projects only) for least privilege.

pub mod adf;
pub mod client;
pub mod guard;
pub mod http;
pub mod map;
pub mod model;
pub mod seal;
pub mod site;

pub use client::Jira;
pub use guard::ReadRequest;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// A request outside the read-only allowlist. Never sent.
    #[error("not an allowed read-only Jira endpoint: {0}")]
    NotAllowed(String),
    #[error("Jira rejected the credentials: {0}")]
    Auth(String),
    #[error("not found in Jira: {0}")]
    NotFound(String),
    #[error("Jira said the request was bad: {0}")]
    BadRequest(String),
    /// Rate limited for longer than we wait in-process; retry after this many seconds.
    #[error("Jira rate limit; retry in {0} s")]
    RateLimited(u64),
    #[error("Jira request failed: {0}")]
    Http(String),
    #[error("unexpected Jira response: {0}")]
    Decode(String),
    #[error("{0}")]
    Invalid(String),
}

pub type Result<T> = std::result::Result<T, Error>;

/// A response as the client needs it.
#[derive(Debug, Clone)]
pub struct RawResponse {
    pub status: u16,
    /// `Retry-After` in seconds, when present.
    pub retry_after: Option<u64>,
    pub body: String,
}

/// Sends read requests to one Jira site. GET is the only verb there is.
#[async_trait::async_trait]
pub trait Transport: Send + Sync {
    async fn get(&self, req: &ReadRequest) -> Result<RawResponse>;
}
