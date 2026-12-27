//! Identity comes from open handles. Comparing canonical paths follows links.
use std::{fs::File, io, path::Path};

#[derive(PartialEq, Eq, Clone, Copy, Debug)]
pub(crate) struct Info {
    device: u64,
    index: u64,
    pub links: u64,
}

impl Info {
    #[cfg(windows)]
    pub(crate) fn same_object(self, other: Self) -> bool {
        self.device == other.device && self.index == other.index
    }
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
