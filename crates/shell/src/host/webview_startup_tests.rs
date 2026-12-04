//! Штатное подключение GPUI запускает восстановление до гидрации вью.

use std::net::TcpListener;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use kamin_sidecar::{HostEndpoint, HostState};
use kamin_ws::RpcFrame;
use serde_json::Value;
use tungstenite::Message;

#[test]
fn host_audit_startup_requests_panel_restore_before_hydration() {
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
    let (seen_tx, seen_rx) = std::sync::mpsc::channel();
    let stop = Arc::new(AtomicBool::new(false));
    let dead = stop.clone();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_millis(20)))
            .unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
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
            let Ok(RpcFrame::Req { id, method, .. }) = serde_json::from_str(&text) else {
                continue;
            };
            let _ = seen_tx.send(method);
            let response = RpcFrame::Res {
                id,
                ok: true,
                value: Some(Value::Null),
                error: None,
            };
            if ws
                .send(Message::text(serde_json::to_string(&response).unwrap()))
                .is_err()
            {
                break;
            }
        }
    });
    let state = HostState::default();
    state.set(endpoint.clone());
    let (tx, _rx) = smol::channel::unbounded();
    super::connect::connect_ws(endpoint, tx, state.clone());
    let first_request = seen_rx.recv_timeout(Duration::from_secs(10));
    // Закрываем только свой сервер; повтор к этому endpoint уже запрещён.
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
    assert!(crate::host_link::client().is_none());
    assert_eq!(first_request.unwrap(), "kamin:webview:restore");
}
