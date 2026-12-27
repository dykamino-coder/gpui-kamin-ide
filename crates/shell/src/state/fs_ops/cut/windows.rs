//! Publish regular files and junctions through the creating handle. The
//! staging name is never reopened, replaced or removed by path.
use std::{
    fs::File,
    io,
    os::windows::{
        ffi::OsStrExt,
        fs::{FileTypeExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle},
    },
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};
use windows::{
    Wdk::{
        Foundation::OBJECT_ATTRIBUTES,
        Storage::FileSystem::{
            FILE_CREATE, FILE_DIRECTORY_FILE, FILE_SYNCHRONOUS_IO_NONALERT, NtCreateFile,
        },
    },
    Win32::{
        Foundation::{HANDLE, UNICODE_STRING},
        Storage::FileSystem::*,
        System::IO::DeviceIoControl,
    },
    core::PWSTR,
};

fn handle(file: &File) -> HANDLE {
    HANDLE(file.as_raw_handle())
}

// CreateDirectoryW does not return the new handle. Opening by name after it
// succeeds would let another directory receive our junction or children.
pub(super) fn directory(dst: &Path) -> io::Result<File> {
    let parent = File::options()
        .access_mode(FILE_READ_ATTRIBUTES.0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(dst.parent().unwrap_or(Path::new(".")))?;
    let mut name: Vec<_> = dst
        .file_name()
        .ok_or(io::ErrorKind::InvalidInput)?
        .encode_wide()
        .collect();
    let bytes = u16::try_from(name.len() * 2).map_err(|_| io::ErrorKind::InvalidInput)?;
    let leaf = UNICODE_STRING {
        Length: bytes,
        MaximumLength: bytes,
        Buffer: PWSTR(name.as_mut_ptr()),
    };
    let attrs = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: handle(&parent),
        ObjectName: &leaf,
        ..Default::default()
    };
    let mut result = HANDLE::default();
    // SAFETY: the name, parent and status block live through synchronous creation.
    let status = unsafe {
        NtCreateFile(
            &mut result,
            FILE_GENERIC_WRITE | FILE_READ_ATTRIBUTES | DELETE,
            &attrs,
            &mut Default::default(),
            None,
            FILE_ATTRIBUTE_NORMAL,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            FILE_CREATE,
            FILE_DIRECTORY_FILE | FILE_SYNCHRONOUS_IO_NONALERT,
            None,
            0,
        )
    };
    if status.0 < 0 {
        return Err(io::Error::other(format!(
            "Cannot create {} ({status:?})",
            dst.display()
        )));
    }
    // SAFETY: successful FILE_CREATE returns one owned synchronous handle.
    Ok(unsafe { File::from_raw_handle(result.0) })
}

fn stage(
    dst: &Path,
    create: impl FnOnce(&Path) -> io::Result<File>,
    fill: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let path = dst.with_file_name(format!(
        ".kamin-cut-{}-{}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut output = create(&path)?;
    #[cfg(test)]
    super::super::cut_tests::exchange(&path);
    fill(&mut output)
        .and_then(|_| rename_to(&output, dst))
        .map_err(|e| {
            io::Error::other(format!(
                "Could not publish {}. Check {}. {e}",
                dst.display(),
                path.display()
            ))
        })
}

pub(super) fn publish(src: &Path, dst: &Path) -> io::Result<()> {
    let mut input = File::open(src)?;
    stage(
        dst,
        |path| {
            File::options()
                .access_mode((FILE_GENERIC_WRITE | FILE_READ_ATTRIBUTES | DELETE).0)
                .write(true)
                .create_new(true)
                .share_mode(FILE_SHARE_READ.0)
                .open(path)
        },
        |output| {
            io::copy(&mut input, output)?;
            let meta = input.metadata()?;
            output.set_modified(meta.modified()?)?;
            output.set_permissions(meta.permissions())?;
            output.sync_all()
        },
    )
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
        0xa0000003 if count >= 8 => stage(dst, directory, |output| {
            // SAFETY: replay the junction record on our own unpublished directory.
            unsafe {
                DeviceIoControl(
                    handle(output),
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
        }),
        _ => Err(io::Error::other("Unsupported link. The original was kept.")),
    }
}

fn rename_to(file: &File, dst: &Path) -> io::Result<()> {
    let wide: Vec<u16> = std::path::absolute(dst)?
        .as_os_str()
        .encode_wide()
        .collect();
    let bytes = wide.len() * 2;
    let size = size_of::<FILE_RENAME_INFO>() + bytes;
    let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
    let info = storage.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // SAFETY: aligned zeroed header (no replacement) and full UTF-16 name.
    unsafe {
        (*info).FileNameLength = bytes as u32;
        std::ptr::copy_nonoverlapping(
            wide.as_ptr(),
            (&raw mut (*info).FileName).cast::<u16>(),
            wide.len(),
        );
        SetFileInformationByHandle(handle(file), FileRenameInfo, info.cast(), size as u32)
    }
    .map_err(io::Error::other)
}
