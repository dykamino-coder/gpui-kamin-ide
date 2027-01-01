//! Проверка обратного транспорта и состояния редактора на настоящем WS-получателе.
use kamin_ws::{RpcFrame, WsClient};
use serde_json::{Value, json};
use std::sync::{Arc, mpsc};
use tungstenite::Message;

/// The link generation of a fixture host that has no batch method.
pub(super) const LEGACY_HOST: u64 = u64::MAX - 9;

pub(super) struct Receiver {
    pub(super) client: Arc<WsClient>,
    previous: Option<crate::host_link::Link>,
    received: mpsc::Receiver<(String, Vec<Value>)>,
    server: Option<std::thread::JoinHandle<()>>,
}
impl Receiver {
    pub(super) fn new() -> Self {
        Self::with_reply(u64::MAX, true)
    }
    pub(super) fn with_reply(generation: u64, accepted: bool) -> Self {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (send, received) = mpsc::channel();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut ws = tungstenite::accept(stream).unwrap();
            while let Ok(Message::Text(text)) = ws.read() {
                let RpcFrame::Req { id, method, params } = serde_json::from_str(&text).unwrap()
                else {
                    continue;
                };
                let never = |msg: &Value| msg == "never replies";
                let batch = method == "kamin:webview:inboundBatch";
                let unanswered = match params.get(1) {
                    Some(Value::Array(msgs)) if batch => msgs.iter().any(never),
                    Some(msg) => method == "kamin:webview:inbound" && never(msg),
                    None => false,
                };
                // A batch is answered per frame, in order; "refuse me" is refused.
                let answer = |msg: &Value| json!(accepted && msg != "refuse me");
                let value = match params.get(1) {
                    Some(Value::Array(msgs)) if batch => {
                        json!(msgs.iter().map(answer).collect::<Vec<_>>())
                    }
                    Some(msg) => answer(msg),
                    None => Value::Bool(accepted),
                };
                // A host from before the batch method knows only the single one.
                let unknown = batch && generation == LEGACY_HOST;
                send.send((method.clone(), params)).unwrap();
                if unanswered {
                    continue;
                }
                ws.send(Message::text(
                    serde_json::to_string(&RpcFrame::Res {
                        id,
                        ok: !unknown,
                        value: (!unknown).then_some(value),
                        error: unknown.then(|| format!("unknown method: {method}")),
                    })
                    .unwrap(),
                ))
                .unwrap();
            }
        });
        let client = Arc::new(
            WsClient::connect(
                port,
                "audit-protocol",
                Arc::new(|_, _| {}),
                Arc::new(|_, _, _| kamin_ws::HostReply::Now(Ok(Value::Null))),
                Arc::new(|| {}),
            )
            .unwrap(),
        );
        let previous = crate::host_link::client_slot()
            .lock()
            .unwrap()
            .replace((generation, client.clone()));
        Self {
            client,
            previous,
            received,
            server: Some(server),
        }
    }
    /// The method of the next inbound frame or fixture request. The host link is
    /// a process global: parallel tests' own traffic on it (state persistence,
    /// an HTML worker's flush) is not part of the caller's assertion.
    pub(super) fn next_method(&self) -> String {
        loop {
            let (method, _) = self
                .received
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap();
            if method.starts_with("kamin:webview:inbound") || method.starts_with("fixture:") {
                return method;
            }
        }
    }
    /// Which of wanted arrives first; other methods are skipped.
    pub(super) fn first_of(&self, wanted: &[&str]) -> String {
        loop {
            let (method, _) = self
                .received
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap();
            if wanted.contains(&method.as_str()) {
                return method;
            }
        }
    }
    pub(super) fn next(&self, wanted: &str) -> Vec<Value> {
        loop {
            // A deadline detects a broken route; success is synchronized by the actual RPC.
            let (method, params) = self
                .received
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap();
            if method == wanted {
                return params;
            }
        }
    }
    /// Nothing else that names view `id` has arrived. The host link is a process
    /// global, so parallel tests may send their own traffic here (for example an
    /// HTML worker's `kamin:webview:flushState` on shutdown); only this view's
    /// frames belong to the caller's assertion.
    pub(super) fn assert_nothing_more_for(&self, id: &str) {
        let mine: Vec<_> = self
            .received
            .try_iter()
            .filter(|(_, params)| params.first() == Some(&json!(id)))
            .map(|(method, _)| method)
            .collect();
        assert!(mine.is_empty(), "view {id} got more: {mine:?}");
    }
}
impl Drop for Receiver {
    fn drop(&mut self) {
        *crate::host_link::client_slot().lock().unwrap() = self.previous.take();
        self.client.disconnect();
        self.server.take().unwrap().join().unwrap();
    }
}

#[test]
fn host_audit_bridge_attachment_reaches_native_ws_receiver_once_after_post_retry() {
    let _serial = super::view_resolution::serial_test();
    let receiver = Receiver::new();
    let id = "audit-attachment-receiver";
    let owner = json!(["editor", "audit.extension", "attachment", id, false]).to_string();
    assert!(super::webview_page::register_editor(id, &owner));
    super::webview_state::begin_document(&owner);
    let document = super::webview_state::document(&owner).unwrap();
    // Same wire shape emitted by BridgeTransport.inv(save-dropped-file, base64, name, operation).
    // 1.5 MiB of binary data -> 2 MiB of base64. The TS companion uses the real producer.
    let invoke = json!({"kind":"invoke","id":1,"generation":"audit-document",
        "channel":"save-dropped-file","args":["QUFB".repeat(512 * 1024),"audit.pdf","audit-operation"]});
    let body = json!({"__kaminWebview":true,"__view":id,"document":document,
        "transportSequence":1,"msg":invoke})
    .to_string();
    // `ok` = journaled; the host still receives it exactly once.
    assert_eq!(super::webview_inbound::submit(body.clone()), "ok");
    super::webview_inbound::tick();
    assert_eq!(
        receiver.next("kamin:webview:inboundBatch"),
        vec![json!(id), json!([invoke]), json!(owner)]
    );
    assert_eq!(super::webview_inbound::submit(body.clone()), "ok");
    // The duplicate returns before admission to the worker. This barrier completes all prior sends.
    receiver.client.request("fixture:barrier", vec![]).unwrap();
    super::webview_inbound::tick();
    assert_eq!(super::webview_inbound::submit(body), "ok");
    assert_eq!(receiver.next("fixture:barrier"), Vec::<Value>::new());
    receiver.assert_nothing_more_for(id);
    super::webview_editor::close(id);
}

#[test]
fn host_audit_renderer_visibility_cannot_override_editor_focus_and_column() {
    let _serial = super::view_resolution::serial_test();
    let receiver = Receiver::new();
    let id = "audit-editor-state-authority";
    let owner = json!(["editor", "audit.extension", "focus", id, false]).to_string();
    assert!(super::webview_page::register_editor(id, &owner));
    super::webview_editor::view_state(id, false, true, 2);
    crate::web::notify_view_state(id, true);
    receiver.client.request("fixture:barrier", vec![]).unwrap();
    assert_eq!(
        receiver.next("kamin:webview:viewState"),
        vec![json!(id), json!(false), json!(true), json!(2)]
    );
    receiver.next("fixture:barrier");
    receiver.assert_nothing_more_for(id);
    super::webview_editor::close(id);
}
