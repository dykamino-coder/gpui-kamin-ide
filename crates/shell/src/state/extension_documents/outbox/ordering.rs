use super::*;
use tungstenite::{Message, WebSocket};
type Socket = WebSocket<std::net::TcpStream>;
fn read(ws: &mut Socket, expected: &str) -> u64 {
    let Message::Text(data) = ws.read().expect("next command before sending hover reply") else {
        panic!()
    };
    let RpcFrame::Req { id, method, .. } = serde_json::from_str(&data).unwrap() else {
        panic!()
    };
    assert_eq!(method, expected);
    id
}
fn answer(ws: &mut Socket, id: u64, ok: bool) {
    let reply = RpcFrame::Res {
        id,
        ok,
        value: Some(json!(id)),
        error: (!ok).then(|| "busy".into()),
    };
    ws.send(Message::text(serde_json::to_string(&reply).unwrap()))
        .unwrap();
}
fn fixture(
    script: impl FnOnce(&mut Socket) -> u64 + Send + 'static,
) -> (Arc<WsClient>, std::thread::JoinHandle<u64>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut ws = tungstenite::accept(socket).unwrap();
        let result = script(&mut ws);
        let _ = ws.close(None);
        result
    });
    let client = WsClient::connect(
        port,
        "fixture",
        Arc::new(|_, _| {}),
        Arc::new(|_, _, _| HostReply::Later),
        Arc::new(|| {}),
    )
    .unwrap();
    (Arc::new(client), server)
}
fn open() -> Work {
    Work::Open {
        stamp: Stamp {
            owner: "owner".into(),
            version: 1,
            dirty: true,
            complete: false,
        },
        text: Rope::from_str("text"),
    }
}
#[test]
fn extension_documents_silent_hover_does_not_block_second_document() {
    let (client, server) = fixture(|ws| {
        let first = read(ws, "kamin:doc:open");
        answer(ws, first, true);
        let hover = read(ws, "kamin:lang:hover");
        let second = read(ws, "kamin:doc:open");
        answer(ws, second, true);
        let save = read(ws, "kamin:doc:save");
        answer(ws, save, true);
        answer(ws, hover, true);
        hover
    });
    let sender = Outbox::default();
    let (query, work) = Query::pair(
        "kamin:lang:hover",
        Default::default(),
        &Rope::from_str("text"),
    );
    sender.send(&client, "A", "owner", open());
    sender.send(&client, "A", "owner", work);
    sender.send(&client, "B", "owner", open());
    sender.send(&client, "B", "owner", Work::Save(1));
    let expected = server.join().unwrap();
    assert_eq!(resolve(query).unwrap().unwrap(), json!(expected));
}

#[test]
fn extension_documents_retry_failed_publication_without_typing() {
    let (client, server) = fixture(|ws| {
        let first = read(ws, "kamin:doc:open");
        answer(ws, first, false);
        let retry = read(ws, "kamin:doc:open");
        answer(ws, retry, true);
        retry
    });
    let sender = Outbox::default();
    sender.send(&client, "A", "owner", open());
    server.join().unwrap();
}

#[test]
fn extension_documents_handoff_does_not_forget_the_survivor_on_old_close() {
    let (client, server) = fixture(|ws| {
        for method in [
            "kamin:doc:open",
            "kamin:doc:close",
            "kamin:doc:save",
            "kamin:doc:close",
        ] {
            let id = read(ws, method);
            answer(ws, id, true);
        }
        0
    });
    let sender = Outbox::default();
    sender.send(&client, "A", "owner", open());
    sender.send(&client, "A", "former", Work::Close);
    sender.send(&client, "A", "owner", Work::Save(1));
    sender.send(&client, "A", "owner", Work::Close);
    server.join().unwrap();
}
