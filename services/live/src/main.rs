//! Runs when a browser opens the WebSocket: checks its ticket and notes the
//! connection. It can reach the live-updates table and nothing else.
use lambda_runtime::{Error, LambdaEvent, service_fn};
use live::{Store, aws::Table, connect};
use serde_json::{Value, json};

async fn handler(store: &dyn Store, event: &Value) -> Result<Value, Error> {
    let ticket = event["queryStringParameters"]["ticket"].as_str();
    let connection = event["requestContext"]["connectionId"].as_str();
    let ok = match (ticket, connection) {
        (Some(t), Some(c)) => connect(store, t, c).await?,
        _ => false,
    };
    Ok(json!({ "statusCode": if ok { 200 } else { 401 } }))
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Error> {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_target(false)
        .without_time()
        .init();
    let store = Table::new(&aws_config::load_from_env().await)?;
    let store = &store;
    lambda_runtime::run(service_fn(async |e: LambdaEvent<Value>| {
        handler(store, &e.payload).await
    }))
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn event(ticket: &str, connection: &str) -> Value {
        json!({ "queryStringParameters": { "ticket": ticket }, "requestContext": { "connectionId": connection } })
    }

    #[tokio::test]
    async fn a_ticket_opens_one_connection_to_its_own_workspace() {
        let (live, sent) = live::fixtures::live();
        let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
        let store = &*live.store;
        let t = live.ticket(a).await.unwrap();
        assert_eq!(
            handler(store, &event(&t, "one")).await.unwrap()["statusCode"],
            200
        );
        for (e, why) in [
            (event(&t, "two"), "used"),
            (event("made-up", "three"), "unknown"),
            (
                json!({ "requestContext": { "connectionId": "four" } }),
                "missing",
            ),
        ] {
            assert_eq!(
                handler(store, &e).await.unwrap()["statusCode"],
                401,
                "{why}"
            );
        }
        store.put("t#old", "t", &a.to_string(), 1).await.unwrap();
        assert_eq!(
            handler(store, &event("old", "five")).await.unwrap()["statusCode"],
            401
        );

        live.changed(b, None).await;
        assert!(sent.log.lock().unwrap().is_empty(), "another workspace");
        live.changed(a, Some("tab")).await;
        assert_eq!(
            *sent.log.lock().unwrap(),
            [("one".to_owned(), json!({ "v": 1, "from": "tab" }))]
        );
        assert_eq!(live.version(a).await.unwrap(), 1);
    }

    #[tokio::test]
    async fn closed_connections_are_forgotten() {
        let (live, sent) = live::fixtures::live();
        let ws = Uuid::new_v4();
        for c in ["open", "closed"] {
            let t = live.ticket(ws).await.unwrap();
            assert!(connect(&*live.store, &t, c).await.unwrap());
        }
        sent.gone.lock().unwrap().insert("closed".into());
        live.changed(ws, None).await;
        assert_eq!(sent.log.lock().unwrap().len(), 1);
        let left = live.store.keys(&format!("w#{ws}"), "c#").await.unwrap();
        assert_eq!(left, ["c#open"]);
    }
}
