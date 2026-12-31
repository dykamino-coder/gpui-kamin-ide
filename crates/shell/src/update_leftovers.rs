//! An installer that was downloaded for an update and is needed no more.
//!
//! It runs from the folder of the application, so it can delete neither itself after its
//! work nor be deleted before it ends. The application that it starts removes it.

use std::path::{Path, PathBuf};
use std::time::Duration;

const PAUSE: Duration = Duration::from_secs(5);
/// The installer lives a few seconds after it started the application.
const TRIES: u32 = 24;

/// The update did not take place.
pub(crate) fn discard(installer: &Path) {
    if !remove_unused(installer) {
        let path = installer.to_owned();
        background(move || vec![path]);
    }
}

/// Removes the downloads of earlier updates in the background.
pub(crate) fn clear_in_background() {
    let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
    else {
        return;
    };
    background(move || downloads(&dir));
}

fn background(find: impl FnOnce() -> Vec<PathBuf> + Send + 'static) {
    let started = std::thread::Builder::new()
        .name("kamin-update-clear".into())
        .spawn(move || {
            let left = clear(find(), TRIES, || std::thread::sleep(PAUSE));
            if left > 0 {
                crate::web::startup_log(format!("[update] downloads still busy: {left}"));
            }
        });
    if let Err(error) = started {
        crate::web::startup_log(format!("[update] downloads not cleared: {error}"));
    }
}

// Only retry the original candidates. A newer installer may already be waiting
// for the person to start it, with no open handle between download and launch.
fn clear(mut files: Vec<PathBuf>, tries: u32, mut pause: impl FnMut()) -> usize {
    for attempt in 0..tries {
        if files.is_empty() {
            break;
        }
        if attempt > 0 {
            pause();
        }
        files.retain(|path| !remove_unused(path));
    }
    files.len()
}

fn downloads(dir: &Path) -> Vec<PathBuf> {
    let Ok(items) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let ours = |path: &PathBuf| {
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        name.starts_with(crate::update_download::PREFIX)
            && (name.ends_with(".exe") || name.ends_with(".part"))
    };
    items
        .flatten()
        .map(|item| item.path())
        .filter(ours)
        .collect()
}

/// A file that another window still downloads or that runs is open: it stays.
fn remove_unused(path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt as _;
    use windows::Win32::Storage::FileSystem::{
        DELETE, FILE_FLAG_DELETE_ON_CLOSE, FILE_FLAG_OPEN_REPARSE_POINT,
    };
    // Keep the exclusive handle through deletion. Never follow a link to its target.
    match std::fs::File::options()
        .access_mode(DELETE.0 | 0x80000000) // DELETE and GENERIC_READ
        .share_mode(0)
        .custom_flags(FILE_FLAG_DELETE_ON_CLOSE.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
    {
        Ok(_) => true,
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

#[cfg(test)]
mod tests {
    use super::{clear, downloads};
    use std::fs;

    #[test]
    fn a_download_goes_when_its_installer_has_ended() {
        let dir = tempfile::tempdir().unwrap();
        let at = |name: &str| dir.path().join(name);
        for name in [
            "kamin-update-a.exe",
            "kamin-update-b.part",
            "kamin-update-note.txt",
            "mine.exe",
        ] {
            fs::write(at(name), "x").unwrap();
        }
        let mut running = Some(fs::File::open(at("kamin-update-a.exe")).unwrap());
        let mut pauses = 0;
        clear(downloads(dir.path()), 5, || {
            pauses += 1;
            assert!(at("kamin-update-a.exe").exists() && !at("kamin-update-b.part").exists());
            running.take();
        });
        assert_eq!(pauses, 1);
        assert!(!at("kamin-update-a.exe").exists());
        assert!(at("kamin-update-note.txt").exists() && at("mine.exe").exists());
    }

    #[test]
    fn retrying_a_failed_launch_leaves_the_next_download_alone() {
        let dir = tempfile::tempdir().unwrap();
        let failed = dir.path().join("kamin-update-failed.exe");
        let next = dir.path().join("kamin-update-next.exe");
        let mut busy = Some(fs::File::create(&failed).unwrap());
        let pending = downloads(dir.path());
        let left = clear(pending, 2, || {
            fs::write(&next, "ready").unwrap();
            busy.take();
        });
        assert_eq!(left, 0);
        assert!(!failed.exists());
        assert_eq!(fs::read(next).unwrap(), b"ready");
        assert_eq!(clear(vec![failed], 2, || panic!("already gone")), 0);
    }

    #[test]
    fn a_download_that_stays_open_ends_the_wait() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kamin-update-a.part");
        let _downloading = fs::File::create(&path).unwrap();
        let mut pauses = 0;
        assert_eq!(clear(downloads(dir.path()), 3, || pauses += 1), 1);
        assert!(path.exists());
        assert_eq!(pauses, 2);
    }
}
