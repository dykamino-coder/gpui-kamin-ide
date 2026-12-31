//! Проверяем порядок RPC с настоящей очередью WsClient.
use super::warnings::save_warning;
use super::*;
use kamin_ws::{HostReply, RpcFrame};
use std::net::TcpListener;
use std::sync::Arc;
use tungstenite::Message;

/// For a host that answers: a busy machine must not decide the result.
const PATIENCE: Duration = Duration::from_secs(30);

#[allow(
    clippy::disallowed_methods,
    reason = "Real socket fixture uses smol::block_on without a GPUI context"
)]
fn run(active: Option<&str>, responses: Vec<(&'static str, Value)>, timeout: Duration) -> bool {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream.set_read_timeout(Some(PATIENCE)).unwrap();
        let mut socket = tungstenite::accept(stream).unwrap();
        for (expected, value) in responses {
            let text = socket.read().unwrap().into_text().unwrap();
            let RpcFrame::Req { id, method, params } = serde_json::from_str(&text).unwrap() else {
                panic!("expected request")
            };
            assert_eq!(method, expected);
            if expected == SET_STATE {
                assert_eq!(params, vec![json!("a"), json!({"layout":{"width":42}})]);
            } else {
                assert!(params.is_empty());
            }
            if value == "silent" {
                let _ = socket.read();
                return;
            }
            let frame = RpcFrame::Res {
                id,
                ok: true,
                value: Some(value),
                error: None,
            };
            socket
                .send(Message::text(serde_json::to_string(&frame).unwrap()))
                .unwrap();
        }
    });
    let client = WsClient::connect(
        port,
        "test",
        Arc::new(|_, _| {}),
        Arc::new(|_, _, _| HostReply::Later),
        Arc::new(|| {}),
    )
    .unwrap();
    let result = smol::block_on(save(
        &client,
        active,
        json!({"width":42}),
        Instant::now() + timeout,
        &async |time| {
            smol::Timer::after(time).await;
        },
    ));
    client.disconnect();
    server.join().unwrap();
    result
}

#[test]
fn layout_precedes_flush_and_transient_failure_is_retried() {
    assert!(run(
        Some("a"),
        vec![
            (SET_STATE, json!({"sessions":[{"id":"a"}]})),
            (FLUSH, json!(false)),
            (FLUSH, json!(true))
        ],
        PATIENCE
    ));
}

#[test]
fn flush_even_without_a_session() {
    assert!(run(None, vec![(FLUSH, json!(true))], PATIENCE));
}

#[test]
fn missing_session_or_missing_ack_cannot_confirm_save() {
    assert!(!run(
        Some("a"),
        vec![(SET_STATE, json!({"sessions":[]}))],
        PATIENCE
    ));
    assert!(!run(None, vec![(FLUSH, Value::Null)], PATIENCE));
    assert!(!run(
        None,
        vec![(FLUSH, json!(false)), (FLUSH, json!(false))],
        PATIENCE
    ));
    assert_eq!(save_warning().default_button(), "modal-cancel");
}

#[test]
fn silent_host_does_not_hold_exit_indefinitely() {
    let start = Instant::now();
    assert!(!run(None, vec![(FLUSH, json!("silent"))], SAVE_TIMEOUT));
    assert!(start.elapsed() < PATIENCE);
}

#[test]
fn unsaved_edits_ask_before_the_window_closes() {
    assert!(unsaved_warning(&[]).is_none());
    let one = unsaved_warning(&["C:/w/a.rs"]).unwrap();
    assert!(one.body.contains("“a.rs” has"));
    assert_eq!(one.default_button(), "modal-cancel");
    let two = unsaved_warning(&["C:/w/a.rs", "C:/w/b.rs"]).unwrap();
    assert!(two.body.contains("2 files"));
}

#[gpui::test]
fn host_grace_confirmed_exit_needs_no_frame_or_timeout(cx: &mut gpui::TestAppContext) {
    use gpui::AppContext as _;
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, cx| root.finish_quit(cx));
    cx.background_executor.run_until_parked();
    view.update(cx, |root, _| assert!(!root.pending_quit));
}

/// The page of the chosen chat is late, and nobody takes the text.
#[gpui::test]
fn typed_text_without_a_draft_keeps_the_window_and_is_named(cx: &mut gpui::TestAppContext) {
    use gpui::AppContext as _;
    let (tx, rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    let session = json!({"id": "a", "name": "Plans", "projectId": "p", "open": true,
        "lastOpened": 1, "createdAt": 1});
    view.update(cx, |root, cx| {
        root.sessions = serde_json::from_value(
            json!({"activeSessionId": "a", "projects": [], "sessions": [session]}),
        )
        .unwrap();
        root.chat_comes("a");
        crate::web::held::type_in(
            crate::host::webview_documents::CHAT_VIEW_ID,
            "half a thought",
        );
        root.save_and_quit(false, cx);
    });
    let mut asked = None;
    for _ in 0..500 {
        cx.background_executor
            .advance_clock(Duration::from_millis(20));
        cx.background_executor.run_until_parked();
        while let Ok(event) = rx.try_recv() {
            if let ShellEvent::OpenModal(modal) = event {
                asked = Some(modal);
            }
        }
        if asked.is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let asked = asked.expect("the window asks");
    assert!(asked.body.contains("“Plans”"), "{}", asked.body);
    assert_eq!(asked.default_button(), "modal-cancel");
    view.update(cx, |root, _| {
        assert!(!root.pending_quit);
        assert_eq!(root.unsaved_chats(vec!["deleted".into()]).len(), 0);
    });
}
