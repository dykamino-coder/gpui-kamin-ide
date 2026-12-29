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
fn the_front_file_follows_its_document_and_only_the_last_one_waits() {
    use crate::state::extension_documents::focus::Front;
    let (client, server) = fixture(|ws| {
        let first = read(ws, "kamin:doc:open");
        // Everything below is queued while the host keeps this open waiting.
        std::thread::sleep(Duration::from_millis(300));
        answer(ws, first, true);
        for method in [
            "kamin:editor:selections",
            "kamin:editor:active",
            "kamin:doc:save",
            "kamin:editor:selections",
            "kamin:doc:save",
            "kamin:editor:active",
        ] {
            let id = read(ws, method);
            answer(ws, id, true);
        }
        0
    });
    let sender = Outbox::default();
    let front = || Work::Focus(Some(Front::fixture("A")));
    sender.send(&client, "A", "owner", open());
    for _ in 0..3 {
        sender.send(&client, "", "", front());
    }
    sender.send(&client, "A", "owner", Work::Save(1));
    // The same file is in front already: only its selection is news.
    sender.send(&client, "", "", front());
    sender.send(&client, "A", "owner", Work::Save(1));
    sender.send(&client, "", "", Work::Focus(None));
    server.join().unwrap();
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

// With the worker blocked, a later edit cannot coalesce past an outstanding
// response. Every successful response must follow the corresponding host ACK.
#[test]
fn extension_documents_replies_follow_publication_and_save() {
    let (release, gate) = std::sync::mpsc::channel();
    let (client, server) = fixture(move |ws| {
        let initial = read(ws, "kamin:doc:open");
        gate.recv_timeout(Duration::from_secs(5)).unwrap();
        answer(ws, initial, true);
        let edited = read(ws, "kamin:doc:open");
        answer(ws, edited, true);
        response(ws, 71, true);
        response(ws, 72, true); // no-op edit
        let refresh = read(ws, "kamin:doc:open");
        answer(ws, refresh, true);
        let save = read(ws, "kamin:doc:save");
        answer(ws, save, true);
        response(ws, 73, true);
        response(ws, 76, false); // Partial Save All follows the successful save.
        let next = read(ws, "kamin:doc:open");
        answer(ws, next, true);
        let failed = read(ws, "kamin:doc:save");
        answer(ws, failed, false);
        let clean = read(ws, "kamin:doc:open");
        answer(ws, clean, true);
        response(ws, 74, false);
        for _ in 0..2 {
            let rejected = read(ws, "kamin:doc:open");
            answer(ws, rejected, false);
        }
        response(ws, 75, false);
        0
    });
    let sender = Outbox::default();
    let Work::Open { mut stamp, text } = open() else {
        unreachable!()
    };
    sender.send(&client, "gate", "owner", open());
    sender.send(&client, "A", "owner", open());
    let reply = |id, stamp: &Stamp| {
        sender.reply(&client, id, vec![("A".into(), stamp.clone())], !stamp.dirty)
    };
    reply(71, &stamp);
    reply(72, &stamp);
    sender.send(&client, "A", "owner", open());
    sender.send(&client, "A", "owner", Work::Save(1));
    stamp.dirty = false;
    reply(73, &stamp);
    sender.reply(&client, 76, None, false);
    stamp.version = 2;
    stamp.dirty = true;
    sender.send(
        &client,
        "A",
        "owner",
        Work::Open {
            stamp: stamp.clone(),
            text,
        },
    );
    sender.send(&client, "A", "owner", Work::Save(2));
    stamp.dirty = false;
    sender.send(
        &client,
        "A",
        "owner",
        Work::Open {
            stamp: stamp.clone(),
            text: Rope::from_str("text"),
        },
    );
    reply(74, &stamp);
    sender.send(&client, "A", "owner", open());
    stamp.dirty = true;
    stamp.version = 1;
    reply(75, &stamp);
    release.send(()).unwrap();
    server.join().unwrap();
}

fn response(ws: &mut Socket, expected: u64, result: bool) {
    let Message::Text(frame) = ws.read().unwrap() else {
        panic!()
    };
    assert_eq!(
        serde_json::from_str::<RpcFrame>(&frame).unwrap(),
        RpcFrame::Res {
            id: expected,
            ok: true,
            value: Some(json!(result)),
            error: None
        }
    );
}

#[path = "move_delivery.rs"]
mod movement;
