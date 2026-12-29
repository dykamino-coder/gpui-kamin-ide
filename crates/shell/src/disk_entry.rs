//! Identity comes from open handles. Comparing canonical paths follows links.
use std::{
    fs::File,
    io,
    path::Path,
    time::{Duration, Instant},
};

/// How long a move waits for a file that somebody holds open.
const HELD: Duration = Duration::from_secs(2);

/// Windows refuses to rename a file, or a folder with any file inside it, while
/// a virus scanner, an indexer or our own read has it open. Such a hold is over
/// in milliseconds, so repeat the move instead of failing it. Workers only.
pub(crate) fn when_free<T>(mut act: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let end = Instant::now() + HELD;
    let mut pause = Duration::from_millis(5);
    loop {
        match act() {
            Err(e) if held(&e) && Instant::now() < end => std::thread::sleep(pause),
            result => return result,
        }
        pause = (pause * 2).min(Duration::from_millis(100));
    }
}
/// Access denied, sharing violation, lock violation.
fn held(e: &io::Error) -> bool {
    cfg!(windows) && matches!(e.raw_os_error(), Some(5 | 32 | 33))
}

#[derive(PartialEq, Eq, Clone, Copy, Debug)]
pub(crate) struct Info {
    pub(crate) device: u64,
    pub(crate) index: u64,
    pub links: u64,
}

#[cfg(unix)]
pub(crate) fn info(file: &File) -> io::Result<Info> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata()?;
    Ok(Info {
        device: m.dev(),
        index: m.ino(),
        links: m.nlink(),
    })
}
#[cfg(windows)]
pub(crate) fn info(file: &File) -> io::Result<Info> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle},
    };
    let mut m = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the borrowed file owns this handle throughout the call.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut m) }
        .map_err(io::Error::other)?;
    Ok(Info {
        device: m.dwVolumeSerialNumber.into(),
        index: (u64::from(m.nFileIndexHigh) << 32) | u64::from(m.nFileIndexLow),
        links: m.nNumberOfLinks.into(),
    })
}

#[cfg(windows)]
pub(crate) fn move_new(from: &Path, to: &Path) -> io::Result<()> {
    use windows::{
        Win32::Storage::FileSystem::{MOVE_FILE_FLAGS, MoveFileExW},
        core::HSTRING,
    };
    // SAFETY: Both paths are borrowed. No replacement and no implicit cross-device copy.
    unsafe { MoveFileExW(&HSTRING::from(from), &HSTRING::from(to), MOVE_FILE_FLAGS(0)) }
        .map_err(|e| io::Error::from_raw_os_error(e.code().0 & 0xffff))
}
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) fn move_new(from: &Path, to: &Path) -> io::Result<()> {
    use rustix::fs::{CWD, RenameFlags, renameat_with};
    renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE).map_err(Into::into)
}
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub(crate) fn move_new(_from: &Path, _to: &Path) -> io::Result<()> {
    Err(io::Error::other(
        "Exclusive rename is not supported on this platform",
    ))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn a_folder_moves_once_its_file_is_let_go() {
        let dir = crate::test_temp::dir("held-move");
        let (from, to) = (dir.join("from"), dir.join("to"));
        fs::create_dir_all(&from).unwrap();
        fs::write(from.join("a.txt"), "kept").unwrap();
        let reader = File::open(from.join("a.txt")).unwrap();
        assert!(held(&move_new(&from, &to).unwrap_err()));
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(80));
            drop(reader);
        });
        when_free(|| move_new(&from, &to)).unwrap();
        release.join().unwrap();
        assert_eq!(fs::read(to.join("a.txt")).unwrap(), b"kept");
        // A taken name is an answer, not a hold: it comes back at once.
        fs::create_dir_all(&from).unwrap();
        let mut tries = 0;
        let taken = when_free(|| {
            tries += 1;
            move_new(&from, &to)
        });
        assert_eq!(taken.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(tries, 1);
    }
}
