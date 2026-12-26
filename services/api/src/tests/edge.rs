//! A hosted stack answers only calls that came through CloudFront.
use super::*;

async fn health(edge: Option<&str>, sent: Option<&str>) -> StatusCode {
    let app = router(App {
        edge: edge.map(Into::into),
        ..base("postgres://nobody@localhost/none")
    });
    let mut req = Request::get("/api/health");
    if let Some(s) = sent {
        req = req.header("x-stephen-edge", s);
    }
    app.oneshot(req.body(Body::empty()).unwrap())
        .await
        .unwrap()
        .status()
}

#[tokio::test]
async fn calls_that_skip_cloudfront_are_refused() {
    assert_eq!(health(Some("s3cret"), Some("s3cret")).await, StatusCode::OK);
    for sent in [None, Some(""), Some("s3cre"), Some("s3creT")] {
        assert_eq!(
            health(Some("s3cret"), sent).await,
            StatusCode::FORBIDDEN,
            "{sent:?}"
        );
    }
}

#[tokio::test]
async fn your_own_stack_asks_for_nothing() {
    assert_eq!(health(None, None).await, StatusCode::OK);
}
