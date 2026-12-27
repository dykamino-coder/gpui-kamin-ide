use super::*;
use kamin_ws::{HostReply, RpcFrame, WsClient};
use std::{
    net::TcpListener,
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};
const WAIT: Duration = Duration::from_secs(60);

#[gpui::test]
fn extension_documents_coalesce_while_waiting_for_host(cx: &mut TestAppContext) {
    burst(cx, 1);
}

#[gpui::test]
#[ignore = "manual two MB editor change measurement"]
fn extension_documents_measure_two_mb(cx: &mut TestAppContext) {
    burst(cx, 20_000);
}

#[allow(
    clippy::print_stderr,
    reason = "report synthetic change timing with --nocapture"
)]
fn burst(cx: &mut TestAppContext, lines: usize) {
    let visual = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = visual.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let initial = ("a".repeat(99) + "\n").repeat(lines);
    let mut edit = Vec::new();
    let mut sync = Vec::new();
    let tab = fixture(&initial, visual);
    // Start the socket timeout only after GPUI and the editor are ready.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (seen, started) = mpsc::channel();
    let (release, gate) = mpsc::channel();
    let server = std::thread::spawn(move || {
        let (socket, _) = listener.accept().unwrap();
        socket.set_read_timeout(Some(WAIT)).unwrap();
        let mut ws = tungstenite::accept(socket).unwrap();
        let mut versions = Vec::new();
        while let Ok(tungstenite::Message::Text(data)) = ws.read() {
            let RpcFrame::Req { id, method, params } = serde_json::from_str(&data).unwrap() else {
                panic!()
            };
            assert_eq!(method, "kamin:doc:open");
            let version = params[0]["version"].as_u64().unwrap();
            versions.push(version);
            if version == 1 {
                seen.send(()).unwrap();
                gate.recv_timeout(WAIT).unwrap();
            }
            let reply = RpcFrame::Res {
                id,
                ok: true,
                value: None,
                error: None,
            };
            ws.send(tungstenite::Message::text(
                serde_json::to_string(&reply).unwrap(),
            ))
            .unwrap();
            if version == 100 {
                break;
            }
        }
        let _ = ws.close(None);
        versions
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
    visual.update(|window, cx| {
        root.update(cx, |root, cx| {
            root.ed.editor_tabs = vec![tab];
            for i in 1..=100 {
                let tick = Instant::now();
                let tab = &mut root.ed.editor_tabs[0];
                tab.input.update(cx, |st, cx| st.insert("x", window, cx));
                tab.edit_revision += 1;
                tab.minimap_stale = true;
                tab.dirty = true;
                root.schedule_checkpoint(cx);
                cx.notify();
                let sent = Instant::now();
                root.sync_documents_on(&client, cx);
                edit.push(sent.duration_since(tick).as_nanos());
                sync.push(sent.elapsed().as_nanos());
                if i == 1 {
                    started.recv_timeout(WAIT).unwrap();
                }
            }
        })
    });
    release.send(()).unwrap();
    let versions = server.join().unwrap();
    let mut full = edit
        .iter()
        .zip(&sync)
        .map(|(a, b)| a + b)
        .collect::<Vec<_>>();
    edit.sort();
    sync.sort();
    full.sort();
    eprintln!(
        "bytes={} edit_ns={} sync_ns={} full_ns={} p95_ns={} opens={}",
        initial.len(),
        edit[50],
        sync[50],
        full[50],
        full[94],
        versions.len()
    );
    assert_eq!(versions, [1, 100]);
}
