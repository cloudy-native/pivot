//! On a hosted stack every call must come through CloudFront, where the firewall is. CloudFront adds a secret header,
//! and a call to API Gateway's own address doesn't have it (infra/lib/constructs/firewall.ts).
use crate::App;
use axum::{
    Json,
    extract::{Request, State},
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde_json::json;

const HEADER: &str = "x-stephen-edge";

/// Compares every byte, so the time taken says nothing about where a guess went wrong.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

/// Refuses a call without CloudFront's secret, before anything else looks at it.
pub async fn only(State(app): State<App>, mut req: Request, next: Next) -> Response {
    if let Some(secret) = &app.edge {
        let sent = req.headers_mut().remove(HEADER);
        if !sent.is_some_and(|v| same(v.as_bytes(), secret.as_bytes())) {
            let message = format!("Use {}", app.url);
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "forbidden", "message": message })),
            )
                .into_response();
        }
    }
    next.run(req).await
}
