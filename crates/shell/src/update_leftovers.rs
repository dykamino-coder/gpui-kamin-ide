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
    if let Err(error) = std::fs::remove_file(installer) {
        crate::web::startup_log(format!("[update] download not removed: {error}"));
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
    let started = std::thread::Builder::new()
        .name("kamin-update-clear".into())
        .spawn(move || clear(&dir, TRIES, || std::thread::sleep(PAUSE)));
    if let Err(error) = started {
        crate::web::startup_log(format!("[update] downloads not cleared: {error}"));
    }
}

fn clear(dir: &Path, tries: u32, mut pause: impl FnMut()) {
    for _ in 0..tries {
        let files = downloads(dir);
        let busy = files.iter().filter(|path| !remove_unused(path)).count();
        if busy == 0 {
            return;
        }
        pause();
    }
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
    let alone = std::fs::File::options()
        .read(true)
        .write(true)
        .share_mode(0)
        .open(path);
    alone.is_ok_and(|file| {
        drop(file);
        std::fs::remove_file(path).is_ok()
    })
}

#[cfg(test)]
mod tests {
    use super::clear;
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
        clear(dir.path(), 5, || {
            pauses += 1;
            assert!(at("kamin-update-a.exe").exists() && !at("kamin-update-b.part").exists());
            running.take();
        });
        assert_eq!(pauses, 1);
        assert!(!at("kamin-update-a.exe").exists());
        assert!(at("kamin-update-note.txt").exists() && at("mine.exe").exists());
    }

    #[test]
    fn a_download_that_stays_open_ends_the_wait() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kamin-update-a.part");
        let _downloading = fs::File::create(&path).unwrap();
        let mut pauses = 0;
        clear(dir.path(), 3, || pauses += 1);
        assert!(path.exists());
        assert_eq!(pauses, 3);
    }
}
