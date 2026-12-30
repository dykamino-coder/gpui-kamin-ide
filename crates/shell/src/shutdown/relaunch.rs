//! A launch waits for a closing profile before probing or initializing CEF.
//! It is released when all is saved; the OS does it at the end of a process,
//! including after a crash.
use super::note;
use std::{
    fs::File,
    io,
    path::{Path, PathBuf},
    sync::OnceLock,
};

fn path() -> PathBuf {
    crate::host_link::data_dirs().1.join("closing.lock")
}

fn prepare(path: &Path) -> io::Result<File> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
}

static GATE: OnceLock<Option<File>> = OnceLock::new();

/// Open the handle at startup. The UI only takes the lock at final removal.
pub(super) fn prepare_exit() {
    GATE.get_or_init(|| match prepare(&path()) {
        Ok(file) => Some(file),
        Err(e) => {
            eprintln!("[launch] cannot prepare relaunch guard: {e}");
            None
        }
    });
}

/// Nothing the next program reads is written any more: it may start. `missing`
/// is what could not be saved.
pub(super) fn ended(missing: &[&str]) {
    if let Some(Some(file)) = GATE.get() {
        let _ = note::write(file, missing);
        let _ = file.unlock();
    }
}

/// The steps of the exit have their own limits, together about 20 s. This one
/// is for a window loop or a step that does not come to its end at all.
#[cfg(not(test))]
fn limit_exit() {
    const EXIT: Duration = Duration::from_secs(30);
    static ONCE: OnceLock<()> = OnceLock::new();
    ONCE.get_or_init(|| {
        let ends = std::thread::Builder::new().name("exit-limit".into());
        let spawned = ends.spawn(|| {
            std::thread::sleep(EXIT);
            crate::web::startup_log(format!("[exit] not over after {EXIT:?}, ends here"));
            crate::web::flush_startup_log(Duration::from_millis(100));
            crate::web::end_now();
        });
        if let Err(error) = spawned {
            crate::web::startup_log(format!("[exit] no thread to limit the exit: {error}"));
        }
    });
}

pub(crate) fn closing() {
    // From here on this window takes no folder and no focus.
    crate::win_integration::instance::withdraw();
    #[cfg(not(test))]
    limit_exit();
    static LOCKED: OnceLock<()> = OnceLock::new();
    // A probe may hold a short shared lock. Retry at window-closed and
    // shutdown if it raced the first attempt, without blocking the UI.
    if LOCKED.get().is_some() {
        return;
    }
    let Some(Some(file)) = GATE.get() else { return };
    match file.try_lock() {
        Ok(()) => {
            let _ = LOCKED.set(());
            let _ = note::write(file, &[note::CHATS, note::LAYOUT]);
            crate::web::startup_log("[exit] main window closing".into());
        }
        Err(e) => crate::web::startup_log(format!("[exit] relaunch guard unavailable: {e}")),
    }
}
use std::time::{Duration, Instant};
// Layout 1.5s + page worker 5s + browsers 2.6s + cookies 1s +
// page state 1s + host 8s. After a failed save: until the end of the process.
const LIMIT: Duration = Duration::from_secs(25);
const POLL: Duration = Duration::from_millis(25);

fn retry(
    deadline: Instant,
    mut attempt: impl FnMut() -> Result<(), std::fs::TryLockError>,
    busy: impl FnOnce(),
) -> io::Result<bool> {
    let mut notify = Some(busy);
    loop {
        match attempt() {
            Ok(()) => return Ok(notify.is_none()),
            Err(std::fs::TryLockError::WouldBlock) => {
                if let Some(notify) = notify.take() {
                    notify();
                }
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return Err(io::ErrorKind::TimedOut.into());
                }
                std::thread::sleep(POLL.min(left));
            }
            Err(e) => return Err(e.into()),
        }
    }
}

#[cfg(test)]
fn wait(path: &Path, busy: impl FnOnce()) -> io::Result<bool> {
    bounded(path, Instant::now() + LIMIT, busy)
}

fn bounded(path: &Path, deadline: Instant, busy: impl FnOnce()) -> io::Result<bool> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    retry(deadline, || file.try_lock_shared(), busy)
}

fn turn(path: &Path, deadline: Instant) -> io::Result<File> {
    let guard = prepare(&path.with_file_name("starting.lock"))?;
    retry(deadline, || guard.try_lock(), || {})?;
    Ok(guard)
}

// The first contender must keep the launch lock beyond the port check.
// Release it only when the server can accept the next folder or focus.
static STARTING: std::sync::Mutex<Option<File>> = std::sync::Mutex::new(None);
pub(crate) fn listening() {
    STARTING.lock().unwrap().take();
}

pub(crate) fn forward(probe: impl FnOnce() -> bool) -> bool {
    let deadline = Instant::now() + LIMIT;
    crate::web::wait_for_predecessor();
    let closing = path();
    let start = (|| -> io::Result<_> {
        bounded(&closing, deadline, || {})?;
        let ticket = turn(&closing, deadline)?;
        bounded(&closing, deadline, || {})?;
        Ok(ticket)
    })();
    let ticket = match start {
        Ok(guard) => guard,
        Err(e) => {
            crate::web::startup_log(format!(
                "[launch] previous shutdown or launch wait ended ({e}), using normal profile check"
            ));
            return false;
        }
    };
    let sent = probe();
    match bounded(&closing, deadline, || {}) {
        Ok(false) if sent => return true,
        Err(e) => crate::web::startup_log(format!(
            "[launch] closing profile after probe ({e}), using normal profile check"
        )),
        _ => {}
    }
    note::keep(&closing);
    *STARTING.lock().unwrap() = Some(ticket);
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn host_grace_waits_only_for_the_closing_profile() {
        let dir = crate::test_temp::dir("exit-lock");
        let path = dir.join("closing.lock");
        assert!(!wait(&path, || {}).unwrap());
        let guard = prepare(&path).unwrap();
        guard.try_lock().unwrap();
        let next = path.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let (blocked, waiting) = std::sync::mpsc::channel();
        let thread = std::thread::spawn(move || {
            tx.send(wait(&next, || blocked.send(()).unwrap()).unwrap())
                .unwrap();
        });
        waiting
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        assert!(rx.try_recv().is_err());
        drop(guard);
        assert!(rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap());
        thread.join().unwrap();
        assert!(!wait(&path, || {}).unwrap());
    }
}

#[cfg(test)]
mod launch_tests;
