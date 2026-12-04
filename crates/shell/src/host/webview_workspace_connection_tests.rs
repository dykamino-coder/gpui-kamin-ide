//! Смена папки проходит через настоящий connect и WS-dispatch, без ручного resolve.
use kamin_sidecar::{HostEndpoint, HostState};
use kamin_ws::RpcFrame;
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};
use tungstenite::Message;

#[test]
fn host_audit_r6_a1_workspace_event_automatically_resolves_a_b_a() {
    let _serial = super::view_resolution::serial_test();
    crate::host_link::view_resolution().lock().unwrap().reset();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = HostEndpoint {
        port: listener.local_addr().unwrap().port(),
        token: "audit-workspace".into(),
    };
    let (seen_tx, seen_rx) = std::sync::mpsc::channel();
    let stop = Arc::new(AtomicBool::new(false));
    let dead = stop.clone();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_millis(20)))
            .unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        let mut step = 0;
        let projects = ["connection-A", "connection-B", "connection-A"];
        while !dead.load(Ordering::SeqCst) {
            let text = match ws.read() {
                Ok(Message::Text(text)) => text,
                Ok(_) => continue,
                Err(tungstenite::Error::Io(e))
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) =>
                {
                    continue;
                }
                Err(_) => break,
            };
            let Ok(RpcFrame::Req { id, method, params }) = serde_json::from_str(&text) else {
                continue;
            };
            let resolved = method == "kamin:webviewView:resolve"
                && params.first().and_then(Value::as_str) == Some("claudeBridgeChat")
                && step < projects.len()
                && (step == 0
                    || params.get(1).and_then(|v| v.get("project"))
                        == Some(&json!(projects[step])));
            if resolved {
                let project = projects[step];
                // Fake extension provider responds over the production event route.
                let payload = json!({"id":"claudeBridgeChat", "provider":"connection-provider",
                    "extensionId":"connection.owner", "project":project,
                    "generation":format!("connection-{step}"), "revision":1, "html":project});
                for channel in ["kamin:webviewView:identity", "kamin:webviewView:html"] {
                    ws.send(Message::text(
                        serde_json::to_string(&RpcFrame::Evt {
                            channel: channel.into(),
                            payload: payload.clone(),
                        })
                        .unwrap(),
                    ))
                    .unwrap();
                }
                seen_tx.send(project).unwrap();
                step += 1;
            }
            ws.send(Message::text(
                serde_json::to_string(&RpcFrame::Res {
                    id,
                    ok: true,
                    error: None,
                    value: Some(if method == "kamin:workspace:get" {
                        json!("connection-A")
                    } else {
                        Value::Null
                    }),
                })
                .unwrap(),
            ))
            .unwrap();
            if resolved && step < projects.len() {
                ws.send(Message::text(
                    serde_json::to_string(&RpcFrame::Evt {
                        channel: "kamin:workspace:changed".into(),
                        payload: json!(projects[step]),
                    })
                    .unwrap(),
                ))
                .unwrap();
            }
        }
    });
    let state = HostState::default();
    state.set(endpoint.clone());
    let (tx, _rx) = smol::channel::unbounded();
    super::connect::connect_ws(endpoint, tx.clone(), state.clone());
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut projects = Vec::new();
    while projects.len() < 3 && Instant::now() < deadline {
        if let Ok(project) = seen_rx.recv_timeout(Duration::from_millis(20)) {
            projects.push(project);
        }
    }
    state.set(HostEndpoint {
        port: 0,
        token: "gone".into(),
    });
    stop.store(true, Ordering::SeqCst);
    server.join().unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while crate::host_link::client().is_some() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    // The state machine is global, so release this test's trusted descriptor.
    super::webview_owner::inventory(Default::default(), &tx);
    assert_eq!(
        projects,
        ["connection-A", "connection-B", "connection-A"],
        "workspace events must resolve a new live provider without registry changes or manual resolve"
    );
}
