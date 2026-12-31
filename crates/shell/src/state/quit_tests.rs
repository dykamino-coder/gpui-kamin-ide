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
    let check_text = responses[0].0 == TYPED;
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
            } else if expected == TYPED {
                assert_eq!(params, vec![json!("claude-bridge.typedIsKept")]);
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
    let deadline = Instant::now() + timeout;
    let pause = async |time| {
        smol::Timer::after(time).await;
    };
    let result = if check_text {
        smol::block_on(typed::unsaved(Some(&client), deadline, &pause)).is_empty()
    } else {
        smol::block_on(save(&client, active, json!({"width":42}), deadline, &pause))
    };
    client.disconnect();
    server.join().unwrap();
    result
}

const TYPED: &str = "kamin:command:execute";

#[test]
fn a_console_still_waiting_needs_confirmation_before_quit() {
    assert!(run(
        None,
        vec![(TYPED, json!(false)), (TYPED, json!(true))],
        PATIENCE
    ));
    assert!(!run(
        None,
        vec![(TYPED, json!(false)), (TYPED, json!("silent"))],
        SAVE_TIMEOUT
    ));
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
fn a_file_held_for_a_moment_is_saved_without_a_question() {
    let mut answers = vec![(FLUSH, json!(false)); 5];
    answers.push((FLUSH, json!(true)));
    assert!(run(None, answers, Duration::from_millis(200)));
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
    assert_eq!(
        typed_warning(&[String::new()]).default_button(),
        "modal-cancel"
    );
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
fn a_refused_recipient_during_quit_offers_copy_and_one_warning(cx: &mut gpui::TestAppContext) {
    use crate::web::held;
    use gpui::AppContext as _;
    cx.update(gpui_component::init);
    let (tx, rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    let n = held::await_recipient();
    held::type_in("", "my last line");
    view.update(cx, |root, cx| root.request_quit(false, cx));
    cx.run_until_parked();
    view.update(cx, |root, _| {
        assert!(root.saving_for_quit.is_some());
        root.accept_recipient(n, None);
    });
    // The writer answers on its own thread, the poll timer uses GPUI time.
    let until = Instant::now() + PATIENCE;
    while view.update(cx, |root, _| root.saving_for_quit.is_some()) {
        assert!(Instant::now() < until);
        cx.background_executor
            .advance_clock(Duration::from_millis(20));
        cx.run_until_parked();
        std::thread::yield_now();
    }
    let mut warnings = vec![];
    while let Ok(event) = rx.try_recv() {
        if let ShellEvent::OpenModal(warning) = event {
            warnings.push(warning);
        }
    }
    assert_eq!(warnings.len(), 1);
    assert!(warnings[0].body.contains("lose text"));
    assert_eq!(warnings[0].default_button(), "modal-cancel");
    assert!(held::copy_uncopied(|text| text == "my last line"));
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
    names_the_chat_of_typed_text(cx);
}

/// A host that says "not kept" to everything adds a chat without a name.
#[gpui::test]
fn the_host_another_test_has_connected_is_not_asked(cx: &mut gpui::TestAppContext) {
    let (up, connected) = std::sync::mpsc::channel();
    let (done, over) = std::sync::mpsc::channel::<()>();
    let other = std::thread::Builder::new()
        .name("tests::other".into())
        .spawn(move || {
            let _serial = crate::host::view_resolution::serial_test();
            let _host = crate::host::webview_protocol_tests::Receiver::with_reply(u64::MAX, false);
            assert!(host_link::current_link().is_some());
            up.send(()).unwrap();
            let _ = over.recv();
        })
        .unwrap();
    connected.recv().unwrap();
    names_the_chat_of_typed_text(cx);
    drop(done);
    other.join().unwrap();
}

fn names_the_chat_of_typed_text(cx: &mut gpui::TestAppContext) {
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
