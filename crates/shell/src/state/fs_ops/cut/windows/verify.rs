//! Verify the staged object with both streams held, then publish that exact
//! handle without replacing an existing name. No path lookup grants deletion.
use super::{Guard, Stamp};
use std::{
    ffi::OsString,
    fs::File,
    io::{self, Read},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
    },
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};
use windows::{Win32::Storage::FileSystem::*, core::HSTRING};

fn streams(path: &Path) -> io::Result<Vec<OsString>> {
    let mut row = WIN32_FIND_STREAM_DATA::default();
    let mut result = Vec::new();
    // SAFETY: each call writes a WIN32_FIND_STREAM_DATA and the search handle is closed once.
    unsafe {
        let search = match FindFirstStreamW(
            &HSTRING::from(path),
            FindStreamInfoStandard,
            (&raw mut row).cast(),
            None,
        ) {
            Ok(h) => h,
            // No streams, or no stream support on this volume.
            Err(e) if matches!(e.code().0 & 0xffff, 38 | 1 | 50) => return Ok(result),
            Err(e) => return Err(io::Error::other(e)),
        };
        loop {
            let end = row
                .cStreamName
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(row.cStreamName.len());
            let name = OsString::from_wide(&row.cStreamName[..end]);
            if name != "::$DATA" {
                result.push(name);
            }
            if let Err(e) = FindNextStreamW(search, (&raw mut row).cast()) {
                FindClose(search).map_err(io::Error::other)?;
                if e.code().0 & 0xffff != 38 {
                    return Err(io::Error::other(e));
                }
                break;
            }
        }
    }
    result.sort();
    Ok(result)
}

fn compare(mut a: &File, mut b: &File) -> io::Result<()> {
    let (mut left, mut right) = (vec![0; 128 * 1024], vec![0; 128 * 1024]);
    loop {
        let n = a.read(&mut left)?;
        b.read_exact(&mut right[..n])?;
        if left[..n] != right[..n] || (n == 0 && b.read(&mut right[..1])? != 0) {
            return Err(io::Error::other("The copied data changed"));
        }
        if n == 0 {
            return Ok(());
        }
    }
}

impl Guard {
    pub(in super::super) fn check_folder(&self) -> io::Result<()> {
        if !streams(&self.1)?.is_empty() {
            return Err(io::Error::other(format!(
                "{} has named directory streams. The folder was kept.",
                self.1.display()
            )));
        }
        Ok(())
    }

    fn stream(&self, suffix: &OsString) -> io::Result<File> {
        let mut name = self.1.clone().into_os_string();
        name.push(suffix);
        File::options()
            .read(true)
            .share_mode((FILE_SHARE_READ | FILE_SHARE_DELETE).0)
            .open(PathBuf::from(name))
    }

    pub(in super::super) fn verify(&self, other: &Self) -> io::Result<()> {
        let names = streams(&self.1)?;
        if names != streams(&other.1)? {
            return Err(super::super::changed(&other.1));
        }
        compare(&self.0, &other.0)?;
        for name in names {
            compare(&self.stream(&name)?, &other.stream(&name)?)?;
        }
        Ok(())
    }

    pub(in super::super) fn publish(&self, dst: &Path) -> io::Result<Stamp> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let path = dst.with_file_name(format!(
            ".kamin-cut-{}-{}.tmp",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        super::super::super::copy_new(&self.1, &path)?;
        self.publish_staged(&path, dst).map_err(|e| {
            io::Error::other(format!(
                "Could not verify or publish {}. Check {}. {e}",
                dst.display(),
                path.display()
            ))
        })
    }
    fn publish_staged(&self, path: &Path, dst: &Path) -> io::Result<Stamp> {
        let output = Guard::open(path, true)?;
        let before = output.stamp()?;
        if before.link || before.directory {
            return Err(super::super::changed(path));
        }
        self.verify(&output)?;
        if before != output.stamp()? {
            return Err(super::super::changed(path));
        }
        output.rename_to(dst)?;
        output.stamp()
    }

    fn rename_to(&self, dst: &Path) -> io::Result<()> {
        let wide: Vec<u16> = std::path::absolute(dst)?
            .as_os_str()
            .encode_wide()
            .collect();
        let bytes = wide.len() * 2;
        let size = size_of::<FILE_RENAME_INFO>() + bytes;
        let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
        let info = storage.as_mut_ptr().cast::<FILE_RENAME_INFO>();
        // SAFETY: aligned zeroed header (no replacement) followed by the full UTF-16 name.
        unsafe {
            (*info).FileNameLength = bytes as u32;
            std::ptr::copy_nonoverlapping(
                wide.as_ptr(),
                (&raw mut (*info).FileName).cast::<u16>(),
                wide.len(),
            );
            SetFileInformationByHandle(self.handle(), FileRenameInfo, info.cast(), size as u32)
        }
        .map_err(io::Error::other)
    }
}
