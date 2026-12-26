//! A host gets the shell's panel snapshots before anything the connection sends
//! after asking for them: a view resolved first would start without its state.
//! The first `kamin:webview:restore` used to be sent from a spawned thread, so
//! under load the view resolves of the same connection could overtake it
//! (`rebind_tests`: "GPUI must request panel restoration before view resolve").

#[test]
fn restore_is_sent_before_what_the_connection_sends_next() {
    let _serial = super::view_resolution::serial_test();
    let receiver = super::webview_protocol_tests::Receiver::new();
    for _ in 0..20 {
        super::webview_state::restore_panels(&receiver.client);
        receiver.client.send("fixture:after-restore", vec![]);
        assert_eq!(
            receiver.first_of(&["kamin:webview:restore", "fixture:after-restore"]),
            "kamin:webview:restore"
        );
        assert_eq!(
            receiver.first_of(&["fixture:after-restore"]),
            "fixture:after-restore"
        );
    }
}

/// A connection that ends after a newer one took the client slot (a replaced
/// host) leaves the newer one in place.
#[test]
fn a_stale_disconnect_keeps_the_newer_connection() {
    use std::sync::Arc;
    use std::time::{Duration, Instant};
    let _serial = super::view_resolution::serial_test();
    // Whatever link is already in the global slot (an earlier test that failed
    // before its cleanup) is not this test's connection.
    let before = crate::host_link::client();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (closed_tx, closed) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        // Answer nothing; the socket closes when the test says so.
        while ws.read().is_ok() {}
        let _ = closed_tx.send(());
    });
    let state = kamin_sidecar::HostState::default();
    let endpoint = kamin_sidecar::HostEndpoint {
        port,
        token: "stale".into(),
    };
    state.set(endpoint.clone());
    let (tx, _rx) = smol::channel::unbounded();
    super::connect::connect_ws(endpoint, tx, state.clone());
    let deadline = Instant::now() + Duration::from_secs(10);
    let old = loop {
        if let Some(link) = crate::host_link::current_link()
            && !before.as_ref().is_some_and(|b| Arc::ptr_eq(b, &link.1))
        {
            break link;
        }
        assert!(Instant::now() < deadline, "the connection never came up");
        std::thread::sleep(Duration::from_millis(10));
    };
    // A newer connection owns the slot; then the old socket dies.
    let newer = super::webview_protocol_tests::Receiver::new();
    state.set(kamin_sidecar::HostEndpoint {
        port: 0,
        token: "gone".into(),
    });
    old.1.disconnect();
    closed
        .recv_timeout(Duration::from_secs(10))
        .expect("the disconnected link's socket did not close within 10 s");
    std::thread::sleep(Duration::from_millis(kamin_ws::RETRY_DELAY_MS + 200));
    let live = crate::host_link::client().expect("the stale disconnect cleared the slot");
    assert!(Arc::ptr_eq(&live, &newer.client));
    // The fixture puts back what it replaced: the old, closed link. Nothing is
    // connected after this test.
    drop(newer);
    *crate::host_link::client_slot().lock().unwrap() = None;
}
