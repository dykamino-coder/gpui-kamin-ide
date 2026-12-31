//! The program that has this profile open. It writes down how a second start
//! reaches it. A port by itself says nothing: a program with another profile, or
//! a stranger, may listen there, and a launch given to it would end with nothing
//! on the screen.

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// A late listener cannot reopen a closing window.
enum Listener {
    Starting,
    Listening(String),
    Closing,
}

static MINE: Mutex<Listener> = Mutex::new(Listener::Starting);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Running {
    pub pid: u32,
    pub port: u16,
    pub key: String,
}

fn path() -> PathBuf {
    crate::host_link::data_dirs().1.join("running.json")
}

/// This program listens on `port`. A later call only moves it to another port.
pub(crate) fn publish(port: u16) {
    let pid = std::process::id();
    let key = {
        let mut mine = MINE.lock().unwrap();
        match &*mine {
            Listener::Closing => return,
            Listener::Listening(key) => key.clone(),
            Listener::Starting => {
                let now = std::time::UNIX_EPOCH.elapsed().unwrap_or_default();
                let key = format!("{pid}-{}", now.as_nanos());
                *mine = Listener::Listening(key.clone());
                key
            }
        }
    };
    if let Err(error) = write(&path(), &Running { pid, port, key }) {
        eprintln!("[launch] a second start cannot find this window: {error}");
    }
}

fn write(path: &Path, it: &Running) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let text = json!({"pid": it.pid, "port": it.port, "key": it.key}).to_string();
    crate::atomic_file::replace(path, text.as_bytes())
}

/// The window closes: a launch belongs to the next program.
pub(crate) fn withdraw() {
    *MINE.lock().unwrap() = Listener::Closing;
}

/// Whether a launch was meant for this program, and it still takes one.
pub(crate) fn takes(key: Option<&str>) -> bool {
    matches!(&*MINE.lock().unwrap(), Listener::Listening(ours) if Some(ours.as_str()) == key)
}

/// What the last program with this profile wrote. It may have ended since.
pub(super) fn last() -> Option<Running> {
    read(&path())
}

fn read(path: &Path) -> Option<Running> {
    let all: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    Some(Running {
        pid: all["pid"].as_u64()?.try_into().ok()?,
        port: all["port"].as_u64()?.try_into().ok()?,
        key: all["key"].as_str()?.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_written_is_read_and_a_torn_file_names_nobody() {
        let path = crate::test_temp::dir("running").join("running.json");
        assert_eq!(read(&path), None);
        let it = Running {
            pid: 7,
            port: 9333,
            key: "7-1".into(),
        };
        write(&path, &it).unwrap();
        assert_eq!(read(&path), Some(it));
        std::fs::write(&path, "{\"pid\":7").unwrap();
        assert_eq!(read(&path), None);
    }

    #[test]
    fn a_closing_program_takes_no_launch() {
        publish(1);
        let key = last().unwrap().key;
        assert!(takes(Some(&key)));
        assert!(!takes(Some("another")) && !takes(None));
        withdraw();
        publish(2);
        assert!(!takes(Some(&key)) && !takes(None));
        assert!(matches!(*MINE.lock().unwrap(), Listener::Closing));
    }
}
