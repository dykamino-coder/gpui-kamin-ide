//! Give a launch to the program that has this profile open.
use super::instance::Running;
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::path::Path;
use std::time::Duration;

const CONNECT: Duration = Duration::from_millis(700);
/// The answer comes from a thread of its own, but the machine may be busy.
const ANSWER: Duration = Duration::from_secs(3);
/// Between two looks at whether the profile is free.
const STILL: Duration = Duration::from_millis(250);

/// The launch is with the running program, which has not answered yet. It is asked
/// once: a second question could open the folder twice.
pub(super) struct Asked {
    key: String,
    answer: BufReader<std::io::Take<std::net::TcpStream>>,
    line: String,
}

/// Whether the program took it. Anybody else on its old port does not count.
#[cfg(test)]
pub(crate) fn forward_to(to: &Running, folder: Option<&Path>) -> bool {
    offer(to, folder, &mut None)
}

/// Asks the program, or goes on listening for what it has not said yet: one that
/// hung answers when it is back.
pub(super) fn offer(to: &Running, folder: Option<&Path>, asked: &mut Option<Asked>) -> bool {
    if asked.as_ref().is_none_or(|it| it.key != to.key) {
        *asked = ask(to, folder);
    }
    asked.as_mut().is_some_and(|it| it.taken(to.pid))
}

impl Asked {
    fn taken(&mut self, pid: u32) -> bool {
        // What has come of a line stays for the next look.
        let heard = self.answer.read_line(&mut self.line);
        let _ = self
            .answer
            .get_ref()
            .get_ref()
            .set_read_timeout(Some(STILL));
        if heard.is_err() {
            return false;
        }
        let line = std::mem::take(&mut self.line);
        let taken = serde_json::from_str::<serde_json::Value>(&line)
            .is_ok_and(|it| it["ok"] == true && it["instance"] == *self.key);
        if taken {
            eprintln!("[win] the running program {pid} took the launch");
        }
        taken
    }
}

fn ask(to: &Running, folder: Option<&Path>) -> Option<Asked> {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], to.port));
    // Порт свободен — живого инстанса нет. Соединением это не узнать быстро:
    // Windows повторяет SYN на закрытый порт, и каждый запуск ждал весь таймаут.
    if std::net::TcpListener::bind(addr).is_ok() {
        return None;
    }
    // A record can survive a crash and its port can be reused.
    #[cfg(windows)]
    if super::legacy::listener(to.port).ok().flatten() != Some(to.pid) {
        return None;
    }
    let Ok(mut stream) = std::net::TcpStream::connect_timeout(&addr, CONNECT) else {
        return None;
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
    writeln!(stream, "{req}").ok()?;
    Some(Asked {
        key: to.key.clone(),
        answer: BufReader::new(stream.take(4096)),
        line: String::new(),
    })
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
