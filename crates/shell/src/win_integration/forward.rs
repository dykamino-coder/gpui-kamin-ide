//! Give a launch to the program that has this profile open.
use super::instance::Running;
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::path::Path;
use std::time::Duration;

const CONNECT: Duration = Duration::from_millis(700);
/// The answer comes from a thread of its own, but the machine may be busy.
const ANSWER: Duration = Duration::from_secs(3);

/// Whether the program took it. Anybody else on its old port does not count.
#[cfg(test)]
pub(crate) fn forward_to(to: &Running, folder: Option<&Path>) -> bool {
    offer(to, folder, &mut None)
}

pub(super) fn offer(to: &Running, folder: Option<&Path>, sent: &mut Option<String>) -> bool {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], to.port));
    // Порт свободен — живого инстанса нет. Соединением это не узнать быстро:
    // Windows повторяет SYN на закрытый порт, и каждый запуск ждал весь таймаут.
    if std::net::TcpListener::bind(addr).is_ok() {
        return false;
    }
    // A record can survive a crash and its port can be reused.
    #[cfg(windows)]
    if super::legacy::listener(to.port).ok().flatten() != Some(to.pid) {
        return false;
    }
    let Ok(mut stream) = std::net::TcpStream::connect_timeout(&addr, CONNECT) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(ANSWER));
    let _ = stream.set_write_timeout(Some(ANSWER));
    may_come_forward(to.pid);
    let mut req = serde_json::json!({"cmd": "launch", "instance": to.key});
    if let Some(folder) = folder {
        req["path"] = folder.display().to_string().into();
    }
    if let Ok(token) = crate::environment::var("KAMIN_PROBE_TOKEN") {
        req["token"] = token.into();
    }
    if writeln!(stream, "{req}").is_err() {
        return false;
    }
    *sent = Some(to.key.clone());
    let mut line = String::new();
    let mut answer = BufReader::new(stream.take(4096));
    if answer.read_line(&mut line).is_err() {
        return false;
    }
    let taken = serde_json::from_str::<serde_json::Value>(&line)
        .is_ok_and(|it| it["ok"] == true && it["instance"] == *to.key);
    if taken {
        eprintln!("[win] the running program {} took the launch", to.pid);
    }
    taken
}

/// Windows lets a program in front only when the one the person started says so.
#[cfg(windows)]
fn may_come_forward(pid: u32) {
    use windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow;
    // SAFETY: takes a number; a refusal only leaves the taskbar button blinking.
    let _ = unsafe { AllowSetForegroundWindow(pid) };
}

#[cfg(not(windows))]
fn may_come_forward(_pid: u32) {}
