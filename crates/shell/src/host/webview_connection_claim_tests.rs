//! A retired connection must not reserve a current workspace's resolve claim.
use kamin_ws::{RpcFrame, WsClient};
use serde_json::{Value, json};
use std::sync::{Arc, mpsc};
use tungstenite::Message;

fn connection(
    label: &'static str,
    deliveries: mpsc::Sender<(&'static str, String)>,
) -> (Arc<WsClient>, std::thread::JoinHandle<()>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        while let Ok(Message::Text(text)) = ws.read() {
            if let RpcFrame::Req { id, method, params } = serde_json::from_str(&text).unwrap() {
                if method == "kamin:webviewView:resolve" {
                    deliveries
                        .send((label, params[0].as_str().unwrap().into()))
                        .unwrap();
                }
                ws.send(Message::text(
                    serde_json::to_string(&RpcFrame::Res {
                        id,
                        ok: true,
                        value: Some(
                            if matches!(
                                method.as_str(),
                                "kamin:webview:persistState" | "kamin:webview:flushState"
                            ) {
                                Value::Bool(true)
                            } else {
                                Value::Null
                            },
                        ),
                        error: None,
                    })
                    .unwrap(),
                ))
                .unwrap();
            }
        }
    });
    let client = WsClient::connect(
        port,
        "connection-claim",
        Arc::new(|_, _| {}),
        Arc::new(|_, _, _| kamin_ws::HostReply::Now(Ok(Value::Null))),
        Arc::new(|| {}),
    )
    .unwrap();
    (Arc::new(client), server)
}

#[test]
fn discovery_does_not_start_unopened_providers_or_forget_open_ones() {
    use super::connect::{mark_open, open_views, register_dynamic_webview, webview_known};
    let page = "lazy-customize-page";
    mark_open(page);
    assert!(!webview_known(page));
    register_dynamic_webview(page);
    assert!(webview_known(page));
    assert!(!open_views().iter().any(|id| id == page));
    mark_open(page);
    register_dynamic_webview(page);
    register_dynamic_webview("claudeBridgeChat");
    mark_open("claudeBridgeChat");
    for id in [page, "claudeBridgeChat"] {
        assert_eq!(open_views().iter().filter(|view| *view == id).count(), 1);
    }
}

/// A chat was closed and is opened again: its page is asked for a second time.
#[test]
fn a_view_that_comes_again_is_asked_for_again() {
    use super::connect::{forget_dynamic_webview, register_dynamic_webview};
    let _serial = super::view_resolution::serial_test();
    let (deliveries, received) = mpsc::channel();
    let (client, server) = connection("again", deliveries);
    let (tx, _) = smol::channel::unbounded();
    let id = "claim-again.one";
    super::webview_owner::workspace(Some("claim-again".into()), &tx);
    let seen = json!({"id":id,"extensionId":"claim.again","provider":"again-provider",
        "project":null,"scope":"window"});
    super::webview_owner::identity(&seen, true).unwrap();
    let previous = crate::host_link::client_slot()
        .lock()
        .unwrap()
        .replace((u64::MAX, client.clone()));
    for _ in 0..2 {
        register_dynamic_webview(id);
        super::connect::request_view(&client, id);
        super::connect::request_view(&client, id);
        forget_dynamic_webview(id);
    }
    *crate::host_link::client_slot().lock().unwrap() = previous;
    super::webview_owner::revoke("claim.again", "again-provider", id);
    client.disconnect();
    server.join().unwrap();
    let asked = received.into_iter().filter(|(_, view)| view == id).count();
    assert_eq!(asked, 2);
}

#[test]
fn retired_connection_cannot_claim_current_workspace_view() {
    let _serial = super::view_resolution::serial_test();
    let (deliveries, received) = mpsc::channel();
    let (old, old_server) = connection("old", deliveries.clone());
    let (new, new_server) = connection("new", deliveries);
    let (tx, _) = smol::channel::unbounded();
    let id = "connection-claim-view";
    super::webview_owner::workspace(Some("connection-claim-A".into()), &tx);
    super::webview_owner::identity(
        &json!({"id":id,"extensionId":"connection.claim","provider":"claim-provider",
            "project":"connection-claim-A"}),
        true,
    )
    .unwrap();
    let key = super::webview_owner::key(id);
    let previous = crate::host_link::client_slot()
        .lock()
        .unwrap()
        .replace((u64::MAX - 1, old.clone()));
    // A retry already owns `old`. Retire its connection before that retry runs.
    *crate::host_link::client_slot().lock().unwrap() = Some((u64::MAX, new.clone()));
    crate::host_link::view_resolution()
        .lock()
        .unwrap()
        .forget(&key);
    super::connect::request_view(&old, id);
    super::connect::request_view(&new, id);
    *crate::host_link::client_slot().lock().unwrap() = previous;
    super::webview_owner::revoke("connection.claim", "claim-provider", id);
    old.disconnect();
    new.disconnect();
    old_server.join().unwrap();
    new_server.join().unwrap();
    // Workspace publication can also schedule unrelated registered views. Both
    // synchronous RPCs and both server joins completed, so this needs no timer.
    let deliveries: Vec<_> = received.into_iter().collect();
    let recipients: Vec<_> = deliveries
        .iter()
        .filter(|(_, view)| view == id)
        .map(|(host, _)| *host)
        .collect();
    assert_eq!(
        recipients,
        ["new"],
        "target recipients; all RPCs: {deliveries:?}"
    );
}
