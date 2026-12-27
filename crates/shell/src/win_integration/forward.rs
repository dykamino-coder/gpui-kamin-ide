//! Send a folder or a focus request to a running instance.
use std::path::Path;
pub(crate) fn forward_to(addr: std::net::SocketAddr, folder: Option<&Path>) -> bool {
    use std::io::{BufRead as _, BufReader, Write as _};
    let timeout = std::time::Duration::from_millis(700);
    // Порт свободен — живого инстанса нет. Соединением это не узнать быстро:
    // Windows повторяет SYN на закрытый порт, и каждый запуск ждал весь таймаут.
    if std::net::TcpListener::bind(addr).is_ok() {
        return false;
    }
    let Ok(mut stream) = std::net::TcpStream::connect_timeout(&addr, timeout) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let req = match folder {
        Some(f) => serde_json::json!({"cmd": "openFolder", "path": f.display().to_string()}),
        None => serde_json::json!({"cmd": "focusWindow"}),
    };
    if writeln!(stream, "{req}").is_err() {
        return false;
    }
    let mut line = String::new();
    if BufReader::new(stream).read_line(&mut line).is_err() || line.trim().is_empty() {
        return false; // порт занят не нами / инстанс умирает — стартуем сами
    }
    eprintln!("[win] живой инстанс принял {}", req["cmd"]);
    true
}
