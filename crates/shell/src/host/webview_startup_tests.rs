//! Штатное подключение GPUI запускает восстановление до гидрации вью.

use std::net::TcpListener;
use std::time::{Duration, Instant};

use kamin_sidecar::{HostEndpoint, HostState};
use kamin_ws::RpcFrame;
use serde_json::Value;
use tungstenite::Message;

#[path = "webview_startup_socket.rs"]
mod socket;

#[allow(
    clippy::disallowed_methods,
    reason = "Real socket timeout on smol::block_on outside GPUI"
)]
#[test]
fn host_audit_startup_restores_without_blocking_hydration_and_retries_state() {
    let _serial = super::view_resolution::serial_test();
    super::super::host_link::view_resolution()
        .lock()
        .unwrap()
        .reset();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = HostEndpoint {
        port: listener.local_addr().unwrap().port(),
        token: "audit-startup".into(),
    };
    let view = "host-audit-offline-ack";
    super::webview_state::bind_project(view, "audit-owner", serde_json::json!("project-A"));
    super::webview_state::begin_document(view);
    let bootstrap = super::webview_state::bootstrap(view);
    let document: u64 = bootstrap
        .split("window.__kaminDocument=")
        .nth(1)
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    assert!(super::webview_state::receive(
        &serde_json::json!({"__view":view,"document":document,"sequence":1,"state":"offline"})
    ));
    // The page of a closed chat: the host refuses it and nobody names it again.
    let closed = "host-audit-closed-page";
    super::webview_state::bind_project(closed, "audit-owner", serde_json::json!("project-A"));
    let its_document = super::webview_state::document(closed).unwrap();
    assert!(super::webview_state::receive(
        &serde_json::json!({"__view":closed,"document":its_document,"sequence":1,"state":"closed"})
    ));
    let (seen_tx, seen_rx) = std::sync::mpsc::channel();
    let (socket_tx, socket_rx) = std::sync::mpsc::channel();
    let server = std::thread::spawn(move || {
        let mut ws = socket::accept(listener, socket_tx);
        let mut held_restore = None;
        let mut restore_attempts = 0;
        let mut hydration = std::collections::HashSet::new();
        let mut persisted = 0;
        loop {
            let text = match ws.read() {
                Ok(Message::Text(text)) => text,
                Ok(_) => continue,
                Err(_) => break,
            };
            let Ok(RpcFrame::Req { id, method, params }) = serde_json::from_str(&text) else {
                continue;
            };
            let _ = seen_tx.send((method.clone(), params.clone()));
            let is_restore = method == "kamin:webview:restore";
            if is_restore {
                restore_attempts += 1;
                if restore_attempts == 1 && hydration.len() < 2 {
                    held_restore = Some(id);
                    continue;
                }
            }
            if matches!(
                method.as_str(),
                "kamin:sessions:list" | "kamin:workspace:get"
            ) {
                hydration.insert(method.clone());
            }
            let is_state = method == "kamin:webview:persistState"
                && params.first().and_then(Value::as_str) == Some(view);
            if is_state {
                persisted += 1;
                if persisted == 2 {
                    // Resolved while the refusal is on its way: it is asked again.
                    super::webview_state::bind_project(
                        view,
                        "audit-owner",
                        serde_json::json!("project-A"),
                    );
                }
                if persisted == 3 {
                    super::webview_state::receive(
                        &serde_json::json!({"__view":view,"document":document,"sequence":2,"state":"newer-than-ack"}),
                    );
                }
            }
            let response = RpcFrame::Res {
                id,
                ok: (!is_state || persisted != 1) && (!is_restore || restore_attempts != 1),
                value: Some(if is_state {
                    Value::Bool(persisted >= 3)
                } else {
                    Value::Null
                }),
                error: ((is_state && persisted == 1) || (is_restore && restore_attempts == 1))
                    .then(|| "transient request failure".into()),
            };
            if ws
                .send(Message::text(serde_json::to_string(&response).unwrap()))
                .is_err()
            {
                break;
            }
            if hydration.len() == 2 {
                if let Some(id) = held_restore.take() {
                    let response = RpcFrame::Res {
                        id,
                        ok: false,
                        value: None,
                        error: Some("transient restore failure".into()),
                    };
                    ws.send(Message::text(serde_json::to_string(&response).unwrap()))
                        .unwrap();
                }
            }
        }
    });
    let state = HostState::default();
    state.set(endpoint.clone());
    let (tx, rx) = smol::channel::unbounded();
    super::connect::connect_ws(endpoint, tx, state.clone());
    let shutdown = socket_rx.recv_timeout(Duration::from_secs(60)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    let mut requests = Vec::new();
    while let Ok(request) = seen_rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
    {
        requests.push(request);
        let restored = requests
            .iter()
            .filter(|(m, _)| m == "kamin:webview:restore")
            .count()
            >= 2;
        let state = requests.iter().any(|(m, p)| {
            m == "kamin:webview:persistState"
                && p.get(1) == Some(&serde_json::json!("newer-than-ack"))
        });
        if restored && state {
            break;
        }
    }
    // Закрываем только свой сервер; повтор к этому endpoint уже запрещён.
    state.set(HostEndpoint {
        port: 0,
        token: "gone".into(),
    });
    shutdown.shutdown(std::net::Shutdown::Both).unwrap();
    server.join().unwrap();
    drop(shutdown);
    let disconnected = smol::block_on(smol::future::or(
        async {
            while let Ok(event) = rx.recv().await {
                if matches!(event, crate::events::ShellEvent::WsDisconnected) {
                    return true;
                }
            }
            false
        },
        async {
            smol::Timer::after(Duration::from_secs(60)).await;
            false
        },
    ));
    assert!(
        disconnected,
        "fixture must disconnect before releasing global state"
    );
    assert!(crate::host_link::client().is_none());
    super::webview_state::bind_project(view, "audit-owner", serde_json::json!("project-B"));
    assert_eq!(super::webview_state::for_provider(view)["hasState"], false);
    assert!(!super::webview_state::receive(
        &serde_json::json!({"__view":view,"document":document,"sequence":3,"state":"late A"})
    ));
    super::webview_state::forget(view);
    super::webview_state::forget(closed);
    let asked = |id: &str| {
        let of = |(m, p): &&(String, Vec<Value>)| {
            m == "kamin:webview:persistState" && p.first().and_then(Value::as_str) == Some(id)
        };
        requests.iter().filter(of).count()
    };
    assert_eq!(asked(closed), 1, "a refused page is asked for once");
    for method in ["kamin:sessions:list", "kamin:workspace:get"] {
        assert!(
            requests.iter().any(|(m, _)| m == method),
            "restore blocked {method}: {requests:?}"
        );
    }
    assert!(
        requests
            .iter()
            .filter(|(m, _)| m == "kamin:webview:restore")
            .count()
            >= 2,
        "restore was not retried on the same connection: {requests:?}"
    );
    assert!(
        requests
            .iter()
            .any(|(m, p)| m == "kamin:webview:persistState"
                && p.get(1) == Some(&serde_json::json!("newer-than-ack"))
                && p.get(3) == Some(&Value::Bool(true))),
        "offline/rejected/racing snapshot was lost: {requests:?}"
    );
    assert!(
        requests
            .iter()
            .filter(|(m, p)| m == "kamin:webview:persistState"
                && p.first().and_then(Value::as_str) == Some(view))
            .count()
            >= 4,
        "negative acceptance ACK was treated as success: {requests:?}"
    );
    assert!(
        requests
            .iter()
            .filter(|(m, p)| m == "kamin:webview:persistState"
                && p.first().and_then(Value::as_str) == Some(view))
            .all(|(_, p)| p.get(4) == Some(&serde_json::json!("project-A")))
    );
}
