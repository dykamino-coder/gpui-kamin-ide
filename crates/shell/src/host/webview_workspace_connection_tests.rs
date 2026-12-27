//! Смена папки проходит через настоящий connect и WS-dispatch, без ручного resolve.
use kamin_sidecar::{HostEndpoint, HostState};
use kamin_ws::RpcFrame;
use serde_json::{Value, json};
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

#[allow(
    clippy::disallowed_methods,
    reason = "Real socket timeout on smol::block_on outside GPUI"
)]
#[test]
fn host_audit_r6_a1_workspace_event_automatically_resolves_a_b_a() {
    let _serial = super::view_resolution::serial_test();
    let recording = super::workspace_test_trace::Recording::start();
    crate::host_link::view_resolution().lock().unwrap().reset();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = HostEndpoint {
        port: listener.local_addr().unwrap().port(),
        token: "audit-workspace".into(),
    };
    let (seen_tx, seen_rx) = std::sync::mpsc::channel();
    let (shutdown_tx, shutdown_rx) = std::sync::mpsc::channel();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        shutdown_tx.send(stream.try_clone().unwrap()).unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        let mut step = 0;
        let mut hydrated = false;
        let mut trace = Vec::new();
        let projects = ["connection-A", "connection-B", "connection-A"];
        loop {
            let text = match ws.read() {
                Ok(Message::Text(text)) => text,
                Ok(_) => continue,
                Err(error) => {
                    trace.push(format!("READ ERROR {error:?}"));
                    break;
                }
            };
            let Ok(RpcFrame::Req { id, method, params }) = serde_json::from_str(&text) else {
                continue;
            };
            trace.push(format!("REQ {method} {params:?}"));
            super::workspace_test_trace::record(format_args!(
                "fixture step={step} hydrated={hydrated} request={id} {method} {params:?}"
            ));
            if method == "fixture:stop" {
                break;
            }
            // Advance only after the UI consumed the previous live document.
            // A blocking socket avoids timing-dependent Windows read errors
            // (WSA_IO_PENDING / 997) in a polling test server under CPU load.
            if method == "fixture:advance" {
                ws.send(Message::text(
                    serde_json::to_string(&RpcFrame::Evt {
                        channel: "kamin:workspace:changed".into(),
                        payload: params[0].clone(),
                    })
                    .unwrap(),
                ))
                .unwrap();
            }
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
                super::workspace_test_trace::record(format_args!(
                    "fixture resolved step={step} request={id}"
                ));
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
    super::connect::connect_ws(endpoint, tx, state.clone());
    let shutdown = shutdown_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut projects = Vec::new();
    let mut already_disconnected = false;
    while projects.len() < 3 && Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let event = smol::block_on(async {
            smol::future::or(rx.recv(), async {
                smol::Timer::after(remaining).await;
                Err(smol::channel::RecvError)
            })
            .await
        });
        if matches!(event, Ok(crate::events::ShellEvent::WsDisconnected)) {
            already_disconnected = true;
            break;
        }
        if let Ok(crate::events::ShellEvent::Term(crate::events::TermEvent::WebviewHtml(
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
                    crate::host_link::client().unwrap().send(
                        "fixture:advance",
                        vec![json!(if projects.len() == 1 {
                            "connection-B"
                        } else {
                            "connection-A"
                        })],
                    );
                }
            }
        }
    }
    state.set(HostEndpoint {
        port: 0,
        token: "gone".into(),
    });
    if projects.len() == 3 {
        crate::host_link::client()
            .unwrap()
            .send("fixture:stop", vec![]);
    } else {
        // Wake a failed fixture's blocking read before collecting its trace.
        shutdown.shutdown(std::net::Shutdown::Both).unwrap();
    }
    let trace = server.join().unwrap();
    drop(shutdown);
    let disconnected = already_disconnected
        || smol::block_on(async {
            smol::future::or(
                async {
                    while let Ok(event) = rx.recv().await {
                        if matches!(event, crate::events::ShellEvent::WsDisconnected) {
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
        "the fixture connection must stop before releasing global state: projects={projects:?} trace={trace:?}"
    );
    // The state machine is global, so release this test's trusted descriptor.
    super::webview_owner::revoke(
        "connection.owner",
        "connection-provider",
        "claudeBridgeChat",
    );
    super::webview_owner::inventory(Default::default());
    if crate::environment::var_os("KAMIN_WORKSPACE_TEST_TRACE").is_some() {
        eprintln!("workspace trace:\n{}", recording.snapshot());
    }
    assert_eq!(
        projects,
        ["connection-A", "connection-B", "connection-A"],
        "workspace events must resolve a new live provider without registry changes or manual resolve: {trace:?}\n{}",
        recording.snapshot()
    );
}
