//! Transport tests against a real loopback WebSocket host.
use super::*;
use crate::HostReply;
use std::net::TcpListener;

#[test]
fn disconnect_closes_socket_fails_pending_and_owner_reconnects_once() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (seen_tx, seen_rx) = channel();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        assert!(matches!(ws.read().unwrap(), Message::Text(_)));
        seen_tx.send(()).unwrap();
        assert!(matches!(ws.read().unwrap(), Message::Close(_)));
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut next = tungstenite::accept(stream).unwrap();
        let Message::Text(text) = next.read().unwrap() else {
            panic!("expected request")
        };
        let RpcFrame::Req { id, .. } = serde_json::from_str(text.as_str()).unwrap() else {
            panic!("expected request frame")
        };
        let reply = RpcFrame::Res {
            id,
            ok: true,
            value: Some(Value::Bool(true)),
            error: None,
        };
        next.send(Message::text(serde_json::to_string(&reply).unwrap()))
            .unwrap();
        assert!(matches!(next.read().unwrap(), Message::Close(_)));
    });
    let (closed_tx, closed_rx) = channel();
    let client = WsClient::connect(
        port,
        "fixture",
        Arc::new(|_, _| {}),
        Arc::new(|_, _, _| HostReply::Later),
        Arc::new(move || {
            let next = WsClient::connect(
                port,
                "fixture",
                Arc::new(|_, _| {}),
                Arc::new(|_, _, _| HostReply::Later),
                Arc::new(|| {}),
            )
            .unwrap();
            closed_tx.send(next).unwrap();
        }),
    )
    .unwrap();
    let pending = client.endpoint.request("pending", vec![]);
    seen_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    client.disconnect();
    client.disconnect();
    assert_eq!(
        pending.recv_timeout(Duration::from_secs(5)).unwrap(),
        Err("kamin-host connection lost".into())
    );
    let next = closed_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(
        next.request("new-generation", vec![]),
        Ok(Value::Bool(true))
    );
    assert!(closed_rx.recv_timeout(Duration::from_millis(50)).is_err());
    next.disconnect();
    server.join().unwrap();
}

/// A host that answers the first request with `reply`, then holds the socket.
fn host_replying(reply: Message) -> (u16, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        assert!(matches!(ws.read().unwrap(), Message::Text(_)));
        ws.send(reply).unwrap();
        // Hold the socket until the client goes.
        while ws.read().is_ok() {}
    });
    (port, server)
}

fn client(port: u16) -> WsClient {
    WsClient::connect(
        port,
        "fixture",
        Arc::new(|_, _| {}),
        Arc::new(|_, _, _| HostReply::Later),
        Arc::new(|| {}),
    )
    .unwrap()
}

#[test]
fn invalid_frame_from_the_host_fails_pending_calls_with_the_reason() {
    let (port, server) = host_replying(Message::text("{not json"));
    let client = client(port);
    let error = client.request("call", vec![]).unwrap_err();
    assert!(error.contains("invalid RPC frame"), "{error}");
    drop(client);
    server.join().unwrap();
}

#[test]
fn host_close_is_reported_apart_from_a_lost_connection() {
    let close = tungstenite::protocol::CloseFrame {
        code: tungstenite::protocol::frame::coding::CloseCode::Away,
        reason: "host restarting".into(),
    };
    let (port, server) = host_replying(Message::Close(Some(close)));
    let client = client(port);
    let error = client.request("call", vec![]).unwrap_err();
    assert!(error.contains("closed the connection"), "{error}");
    assert!(error.contains("host restarting"), "{error}");
    drop(client);
    server.join().unwrap();
}

#[test]
fn timed_out_request_keeps_no_pending_entry() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        while ws.read().is_ok() {}
    });
    let client = client(port);
    let error = client
        .request_within("silent", vec![], Duration::from_millis(50))
        .unwrap_err();
    assert!(error.contains("request timeout"), "{error}");
    assert_eq!(client.endpoint.pending_count(), 0);
    client.disconnect();
    server.join().unwrap();
}
