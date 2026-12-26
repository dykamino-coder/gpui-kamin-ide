//! Blocking startup fixture transport; shutdown uses a separate socket handle.

use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::Sender;

pub(super) fn accept(
    listener: TcpListener,
    socket_tx: Sender<TcpStream>,
) -> tungstenite::WebSocket<TcpStream> {
    let (stream, _) = listener.accept().unwrap();
    socket_tx.send(stream.try_clone().unwrap()).unwrap();
    // A read deadline can interrupt an incomplete HTTP upgrade or WebSocket frame.
    tungstenite::accept(stream).unwrap()
}

#[test]
fn startup_fixture_accepts_fragmented_upgrade_after_idle_gap() {
    use std::io::{Read, Write};
    use std::time::Duration;

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let (socket_tx, socket_rx) = std::sync::mpsc::channel();
    let server = std::thread::spawn(move || {
        let _ws = accept(listener, socket_tx);
    });
    let mut client = TcpStream::connect(address).unwrap();
    drop(socket_rx.recv_timeout(Duration::from_secs(60)).unwrap());
    client
        .set_read_timeout(Some(Duration::from_secs(60)))
        .unwrap();
    client
        .write_all(
            b"GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n",
        )
        .unwrap();
    // Fault injection: the old 20ms fixture deadline rejected this valid upgrade.
    std::thread::sleep(Duration::from_millis(100));
    client.write_all(b"\r\n").unwrap();
    let mut status = [0; 12];
    client.read_exact(&mut status).unwrap();
    server.join().unwrap();
    assert_eq!(&status, b"HTTP/1.1 101");
}
