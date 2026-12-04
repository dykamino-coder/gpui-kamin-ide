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
fn host_audit_r10_delayed_request_cannot_reclaim_retired_workspace() {
    let _serial = super::view_resolution::serial_test();
    let (tx, _) = smol::channel::unbounded();
    let id = "r10-delayed-request";
    super::webview_owner::workspace(Some("r10-A".into()), &tx);
    super::webview_owner::identity(
        &json!({"id":id,"provider":"r10-provider",
        "extensionId":"r10.owner","project":"r10-A"}),
        true,
    )
    .unwrap();
    let request = super::view_resolution::PreparedRequest::new(id);
    let key = request.key.clone();
    super::webview_owner::workspace(Some("r10-B".into()), &tx);
    request.run(|| Ok(()));
    assert!(
        !crate::host_link::view_resolution()
            .lock()
            .unwrap()
            .is_requested(&key),
        "a delayed A request must not recreate A's retired claim while B is active"
    );
    super::webview_owner::revoke("r10.owner", "r10-provider", id);
}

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
    let (advance_tx, advance_rx) = std::sync::mpsc::channel();
    let stop = Arc::new(AtomicBool::new(false));
    let dead = stop.clone();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_millis(20)))
            .unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        let mut step = 0;
        let mut hydrated = false;
        let mut trace = Vec::new();
        let projects = ["connection-A", "connection-B", "connection-A"];
        while !dead.load(Ordering::SeqCst) {
            if let Ok(project) = advance_rx.try_recv() {
                ws.send(Message::text(
                    serde_json::to_string(&RpcFrame::Evt {
                        channel: "kamin:workspace:changed".into(),
                        payload: json!(project),
                    })
                    .unwrap(),
                ))
                .unwrap();
            }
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
            let resolve = method == "kamin:webviewView:resolve";
            if resolve && params.first().and_then(Value::as_str) == Some("claudeBridgeChat") {
                trace.push(format!("step={step} hydrated={hydrated} params={params:?}"));
            }
            let resolved = resolve
                && hydrated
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
                    "generation":format!("connection-{step}"), "revision":1,
                    "html":format!("{project}/live-{step}")});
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
                    // Requests left by an earlier connection cannot advance
                    // this fixture before its workspace snapshot was read.
                    ok: !resolve || hydrated,
                    error: (resolve && !hydrated).then(|| "workspace not hydrated".into()),
                    value: Some(if method == "kamin:workspace:get" {
                        json!("connection-A")
                    } else {
                        Value::Null
                    }),
                })
                .unwrap(),
            ))
            .unwrap();
            if method == "kamin:workspace:get" {
                hydrated = true;
            }
        }
        trace
    });
    let state = HostState::default();
    state.set(endpoint.clone());
    let (tx, rx) = smol::channel::unbounded();
    super::connect::connect_ws(endpoint, tx.clone(), state.clone());
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut projects = Vec::new();
    while projects.len() < 3 && Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let event = smol::block_on(async {
            smol::future::or(rx.recv(), async {
                smol::Timer::after(remaining).await;
                Err(smol::channel::RecvError)
            })
            .await
        });
        if let Ok(super::events::ShellEvent::Term(super::events::TermEvent::WebviewHtml(
            key,
            html,
        ))) = event
        {
            if super::webview_owner::view_id(&key) == "claudeBridgeChat"
                // A cached A document is deliberately allowed on the return
                // visit, but it is not proof that the provider resolved again.
                && html.ends_with(&format!(
                    "{}/live-{}",
                    ["connection-A", "connection-B", "connection-A"][projects.len()],
                    projects.len()
                ))
            {
                projects.push(seen_rx.recv_timeout(remaining).unwrap());
                if projects.len() < 3 {
                    advance_tx
                        .send(if projects.len() == 1 {
                            "connection-B"
                        } else {
                            "connection-A"
                        })
                        .unwrap();
                }
            }
        }
    }
    state.set(HostEndpoint {
        port: 0,
        token: "gone".into(),
    });
    stop.store(true, Ordering::SeqCst);
    let trace = server.join().unwrap();
    let disconnected = smol::block_on(async {
        smol::future::or(
            async {
                while let Ok(event) = rx.recv().await {
                    if matches!(event, super::events::ShellEvent::WsDisconnected) {
                        return true;
                    }
                }
                false
            },
            async {
                smol::Timer::after(Duration::from_secs(10)).await;
                false
            },
        )
        .await
    });
    assert!(
        disconnected,
        "the fixture connection must stop before releasing global state"
    );
    // The state machine is global, so release this test's trusted descriptor.
    super::webview_owner::revoke(
        "connection.owner",
        "connection-provider",
        "claudeBridgeChat",
    );
    super::webview_owner::inventory(Default::default(), &tx);
    assert_eq!(
        projects,
        ["connection-A", "connection-B", "connection-A"],
        "workspace events must resolve a new live provider without registry changes or manual resolve: {trace:?}"
    );
}
