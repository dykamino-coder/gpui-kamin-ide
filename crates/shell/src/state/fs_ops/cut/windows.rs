//! Duplicate the link itself without walking the target.
use std::{
    fs::File,
    io,
    os::windows::{
        fs::{FileTypeExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::Path,
};
use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::*, System::IO::DeviceIoControl};

fn handle(file: &File) -> HANDLE {
    HANDLE(file.as_raw_handle())
}

pub(super) fn link(src: &Path, dst: &Path) -> io::Result<()> {
    let input = File::options()
        .read(true)
        .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
        .open(src)?;
    let mut data = [0u8; 16384];
    let mut count = 0;
    // SAFETY: synchronous read into an owned MAXIMUM_REPARSE_DATA_BUFFER_SIZE buffer.
    unsafe {
        DeviceIoControl(
            handle(&input),
            0x000900a8,
            None,
            0,
            Some(data.as_mut_ptr().cast()),
            data.len() as u32,
            Some(&raw mut count),
            None,
        )
    }
    .map_err(io::Error::other)?;
    match u32::from_le_bytes(data[..4].try_into().unwrap()) {
        0xa000000c if input.metadata()?.file_type().is_symlink_dir() => {
            std::os::windows::fs::symlink_dir(std::fs::read_link(src)?, dst)
        }
        0xa000000c => std::os::windows::fs::symlink_file(std::fs::read_link(src)?, dst),
        0xa0000003 if count >= 8 => {
            std::fs::create_dir(dst)?;
            let output = File::options()
                .write(true)
                .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
                .share_mode(FILE_SHARE_READ.0)
                .open(dst)?;
            if !output.metadata()?.is_dir() {
                return Err(super::changed(dst));
            }
            // SAFETY: replay the junction record on the newly created directory.
            unsafe {
                DeviceIoControl(
                    handle(&output),
                    0x000900a4,
                    Some(data.as_ptr().cast()),
                    count,
                    None,
                    0,
                    Some(&mut 0),
                    None,
                )
            }
            .map_err(io::Error::other)
        }
        _ => Err(io::Error::other("Unsupported link. The original was kept.")),
    }
}
