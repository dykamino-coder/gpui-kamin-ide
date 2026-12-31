//! Кто владеет пунктом «Open with KaminIDE»: только копия из папки установки.

use super::instance::Running;
use super::{forward_to, owns_context_menu};
use std::io::{BufRead as _, Write as _};
use std::path::Path;

const INSTALLED: &str = r"C:\Users\u\AppData\Local\Programs\KaminIDE-GPUI";

fn owns(exe: &str, dir: Option<&str>) -> bool {
    owns_context_menu(Path::new(exe), dir.map(Path::new))
}

#[test]
fn установленная_копия_владеет_меню() {
    assert!(owns(
        r"C:\Users\u\AppData\Local\Programs\KaminIDE-GPUI\kaminide-gpui.exe",
        Some(INSTALLED)
    ));
}

#[test]
fn тот_же_путь_в_другой_записи_тоже_установка() {
    assert!(owns(
        r"\\?\c:\users\U\appdata\local\programs\kaminide-gpui\kaminide-gpui.exe",
        Some(r"C:/Users/u/AppData/Local/Programs/KaminIDE-GPUI/")
    ));
}

#[test]
fn тестовый_или_портативный_запуск_меню_не_трогает() {
    // Распакованный тестовый экземпляр перехватывал меню владельца.
    assert!(!owns(
        r"C:\diag\agents\cbx\empty\x\kaminide-gpui.exe",
        Some(INSTALLED)
    ));
    assert!(!owns(
        r"C:\Users\u\AppData\Local\Programs\KaminIDE-GPUI\sub\kaminide-gpui.exe",
        Some(INSTALLED)
    ));
}

#[test]
fn без_установки_владельца_нет() {
    assert!(!owns(r"C:\dev\target\agent\kaminide-gpui.exe", None));
    assert!(!owns(r"C:\dev\kaminide-gpui.exe", Some("")));
}

#[test]
fn свободный_порт_не_держит_запуск() {
    let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = free.local_addr().unwrap();
    drop(free);
    let started = std::time::Instant::now();
    assert!(!forward_to(&at(addr), None));
    // Соединение с закрытым портом ждало бы все 700 мс.
    assert!(started.elapsed() < std::time::Duration::from_millis(350));
    // Порт остаётся свободным для собственного probe-сервера.
    assert!(std::net::TcpListener::bind(addr).is_ok());
}

fn at(addr: std::net::SocketAddr) -> Running {
    Running {
        pid: std::process::id(),
        port: addr.port(),
        key: "ours".into(),
    }
}

/// Somebody on a port who says `answer` to the first line, and what it heard.
fn answers(answer: &'static str) -> (Running, std::thread::JoinHandle<String>) {
    let live = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let to = at(live.local_addr().unwrap());
    let served = std::thread::spawn(move || {
        let (stream, _) = live.accept().unwrap();
        let mut line = String::new();
        std::io::BufReader::new(&stream)
            .read_line(&mut line)
            .unwrap();
        writeln!(&stream, "{answer}").unwrap();
        line
    });
    (to, served)
}

#[test]
fn живой_инстанс_получает_папку() {
    let (to, served) = answers("{\"ok\":true,\"instance\":\"ours\"}");
    assert!(forward_to(&to, Some(Path::new("proj"))));
    let asked: serde_json::Value = serde_json::from_str(&served.join().unwrap()).unwrap();
    assert_eq!(
        asked,
        serde_json::json!({"cmd": "launch", "instance": "ours", "path": "proj"})
    );
}

#[test]
fn a_stranger_on_the_port_does_not_swallow_the_launch() {
    for answer in [
        "HTTP/1.1 400 Bad Request",
        "{\"ok\":true}",
        "{\"ok\":true,\"instance\":\"another profile\"}",
        "{\"ok\":false,\"err\":\"not this program\"}",
        "",
    ] {
        let (to, served) = answers(answer);
        assert!(!forward_to(&to, None), "{answer}");
        served.join().unwrap();
    }
}

#[test]
fn a_program_that_hung_is_asked_once_and_heard_when_it_is_back() {
    let live = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let to = at(live.local_addr().unwrap());
    let (wake, asleep) = std::sync::mpsc::channel::<()>();
    let served = std::thread::spawn(move || {
        asleep.recv().unwrap();
        let (stream, _) = live.accept().unwrap();
        let mut heard = std::io::BufReader::new(&stream);
        heard.read_line(&mut String::new()).unwrap();
        writeln!(&stream, "{{\"ok\":true,\"instance\":\"ours\"}}").unwrap();
        live.set_nonblocking(true).unwrap();
        assert!(live.accept().is_err(), "the folder came once");
    });
    let mut asked = None;
    let folder = Some(Path::new("proj"));
    assert!(!super::forward::offer(&to, folder, &mut asked));
    assert!(!super::forward::offer(&to, folder, &mut asked));
    wake.send(()).unwrap();
    let mut looks = 0..40;
    assert!(looks.any(|_| super::forward::offer(&to, folder, &mut asked)));
    served.join().unwrap();
}
