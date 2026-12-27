//! A launch waits for a closing profile before probing or initializing CEF.
//! The OS releases the exclusive handle at process exit, including on a crash.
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

pub(crate) fn closing() {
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
            crate::web::startup_log("[exit] main window closing".into());
        }
        Err(e) => crate::web::startup_log(format!("[exit] relaunch guard unavailable: {e}")),
    }
}
fn wait(path: &Path, busy: impl FnOnce()) -> io::Result<bool> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    match file.try_lock_shared() {
        Ok(()) => Ok(false),
        Err(std::fs::TryLockError::WouldBlock) => {
            busy();
            file.lock_shared()?;
            Ok(true)
        }
        Err(e) => Err(e.into()),
    }
}

pub(crate) fn wait_for_exit() -> bool {
    wait(&path(), || {}).unwrap_or_else(|e| {
        eprintln!("[launch] failed to check previous shutdown: {e}");
        false
    })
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
