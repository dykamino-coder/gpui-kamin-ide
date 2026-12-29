//! The file operations that wait for the disk: opening, flushing and removing.
//!
//! While another program writes, one of them takes seconds. Threads that only
//! work with files call them; the window thread and the threads that serve pages
//! never do. Tests put a slow disk in their place (`slow`).
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::Path;

/// The file for writing from its end, made with its folder when absent.
pub(crate) fn open(path: &Path) -> io::Result<File> {
    wait(path);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
}

pub(crate) fn read(path: &Path) -> io::Result<Vec<u8>> {
    wait(path);
    fs::read(path)
}

/// Everything written so far outlives a power cut once this returns.
pub(crate) fn flush(path: &Path, file: &File) -> io::Result<()> {
    wait(path);
    file.sync_all()
}

/// An absent file is as good as a removed one.
pub(crate) fn remove(path: &Path) -> io::Result<()> {
    wait(path);
    match fs::remove_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

#[cfg(not(test))]
fn wait(_: &Path) {}

#[cfg(test)]
pub(crate) use slow_disk::slow;
#[cfg(test)]
use slow_disk::wait;

#[cfg(test)]
mod slow_disk {
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::time::Duration;

    static SLOW: Mutex<Vec<(PathBuf, Duration)>> = Mutex::new(Vec::new());

    /// Until it is dropped, each operation under `folder` takes this long.
    pub(crate) struct Slow(PathBuf);

    pub(crate) fn slow(folder: &Path, time: Duration) -> Slow {
        SLOW.lock().unwrap().push((folder.into(), time));
        Slow(folder.into())
    }

    impl Drop for Slow {
        fn drop(&mut self) {
            SLOW.lock().unwrap().retain(|(folder, _)| *folder != self.0);
        }
    }

    pub(super) fn wait(path: &Path) {
        let time = SLOW
            .lock()
            .unwrap()
            .iter()
            .find(|(folder, _)| path.starts_with(folder))
            .map(|(_, time)| *time);
        if let Some(time) = time {
            std::thread::sleep(time);
        }
    }
}
