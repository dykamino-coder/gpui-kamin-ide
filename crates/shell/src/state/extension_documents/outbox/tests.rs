use super::*;
use kamin_ws::{HostReply, RpcFrame};
use std::{net::TcpListener, time::Duration};

#[test]
fn extension_documents_queries_and_save_wait_for_their_open() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let mut ws = tungstenite::accept(socket).unwrap();
        let mut names = Vec::new();
        loop {
            let tungstenite::Message::Text(data) = ws.read().unwrap() else {
                panic!()
            };
            let RpcFrame::Req { id, method, params } = serde_json::from_str(&data).unwrap() else {
                panic!()
            };
            let mut name = method.clone();
            if method == "kamin:doc:open" {
                name.push_str(&params[0]["version"].to_string());
            }
            names.push(name);
            // A failed publication must not authorize a query.
            let ok = params[0]["version"] != json!(4);
            let reply = RpcFrame::Res {
                id,
                ok,
                value: Some(json!(true)),
                error: (!ok).then(|| "refused".into()),
            };
            ws.send(tungstenite::Message::text(
                serde_json::to_string(&reply).unwrap(),
            ))
            .unwrap();
            if method == "kamin:doc:close" {
                break;
            }
        }
        let _ = ws.close(None);
        names
    });
    let client = Arc::new(
        WsClient::connect(
            port,
            "fixture",
            Arc::new(|_, _| {}),
            Arc::new(|_, _, _| HostReply::Later),
            Arc::new(|| {}),
        )
        .unwrap(),
    );
    let sender = Outbox::default();
    let send = |work| sender.send(&client, "document", "owner", work);
    let open = |version| {
        send(Work::Open {
            stamp: Stamp {
                owner: "owner".into(),
                version,
                complete: false,
                dirty: true,
            },
            text: Rope::from_str("text"),
        })
    };
    let query = |method| {
        let (reply, rx) = bounded(1);
        send(Work::Query {
            method,
            at: Default::default(),
            text: Rope::from_str("text"),
            reply,
        });
        rx
    };
    open(1);
    let hover = query("kamin:lang:hover");
    open(2);
    let definition = query("kamin:lang:definition");
    open(3);
    send(Work::Save(3));
    open(4);
    let rejected = query("kamin:lang:hover");
    send(Work::Close);
    assert_eq!(
        server.join().unwrap(),
        [
            "kamin:doc:open1",
            "kamin:lang:hover",
            "kamin:doc:open2",
            "kamin:lang:definition",
            "kamin:doc:open3",
            "kamin:doc:save",
            "kamin:doc:open4",
            "kamin:doc:close"
        ]
    );
    assert_eq!(hover.recv_blocking().unwrap().unwrap(), json!(true));
    assert_eq!(definition.recv_blocking().unwrap().unwrap(), json!(true));
    assert!(rejected.recv_blocking().is_err());
}
