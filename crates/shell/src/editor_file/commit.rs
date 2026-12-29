//! Flush the complete revision before publishing its name. Return before any in-place fallback.
use crate::disk_entry;
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

struct Stage(PathBuf);
impl Stage {
    fn new(destination: &Path) -> io::Result<(Self, File)> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        for _ in 0..128 {
            let name = format!(
                ".kamin-{}-{}.tmp",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            );
            let path = destination.with_file_name(name);
            match crate::state::editor_journal::private_file::create(&path) {
                Ok(file) => return Ok((Stage(path), file)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::other(
            "Cannot reserve a temporary file for saving",
        ))
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = fs::remove_file(&self.0);
        }
    }
}

pub(super) fn install(path: &Path, bytes: &[u8], before: Option<(&File, &[u8])>) -> io::Result<()> {
    let dest = if before.is_some() {
        path.canonicalize()?
    } else {
        path.to_owned()
    };
    if let Some((old, _)) = before
        && disk_entry::info(old)?.links != 1
    {
        return Err(io::ErrorKind::Unsupported.into());
    }
    let (mut stage, mut writer) = Stage::new(&dest)?;
    writer.write_all(bytes)?;
    #[cfg(test)]
    super::tests::interrupt_here();
    #[cfg(unix)]
    if let Some((old, _)) = before {
        use std::os::unix::fs::{MetadataExt, fchown};
        let m = old.metadata()?;
        let new = writer.metadata()?;
        if new.uid() != m.uid() || new.gid() != m.gid() {
            fchown(&writer, Some(m.uid()), Some(m.gid()))?;
        }
        if m.mode() & 0o6000 != 0 {
            return Err(io::Error::other(
                "Cannot preserve set-ID permissions on a new revision",
            ));
        }
        writer.set_permissions(m.permissions())?;
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        permissions(old, &writer)?;
        if writer.metadata()?.mode() & 0o7777 != m.mode() & 0o7777 {
            return Err(io::Error::other("Cannot preserve file permissions"));
        }
    }
    writer.sync_all()?;
    drop(writer);
    if let Some((old, original)) = before {
        // The check goes with every try: the wait must not hide a foreign write.
        let done = disk_entry::when_free(|| {
            let current = File::open(&dest)?;
            let mut check = Vec::with_capacity(original.len());
            use std::io::Read as _;
            let info = disk_entry::info(&current)?;
            (&current)
                .take(original.len() as u64 + 1)
                .read_to_end(&mut check)?;
            if check != original
                || info.links != 1
                || info != disk_entry::info(old)?
                || path.canonicalize()? != dest
            {
                return Err(io::Error::other(
                    "File changed during save. Your edits are still in this tab.",
                ));
            }
            drop(current);
            replace(&stage.0, &dest)
        });
        if let Err(error) = done {
            repair(&mut stage, &dest, error)?;
        }
    } else {
        disk_entry::move_new(&stage.0, &dest)?;
    }
    stage.0.clear();
    Ok(())
}

// ReplaceFileW with no backup: 1175 retains both original names.
// 1176 removes the destination and 1177 moves it to a different name.
// Never delete the remaining staged revision in either of those cases.
fn repair(stage: &mut Stage, dest: &Path, error: io::Error) -> io::Result<()> {
    if !cfg!(windows) || !matches!(error.raw_os_error(), Some(1176 | 1177)) {
        return Err(error);
    }
    let preserved = std::mem::take(&mut stage.0);
    disk_entry::move_new(&preserved, dest).map_err(|e| {
        io::Error::other(format!(
            "Could not restore the file name ({error}, {e}). Your complete revision is at {}",
            preserved.display()
        ))
    })
}

#[cfg(windows)]
fn replace(from: &Path, to: &Path) -> io::Result<()> {
    // Merge the existing ACL, attributes and named streams. Fail if they cannot be preserved.
    use windows::Win32::Storage::FileSystem::{REPLACE_FILE_FLAGS, ReplaceFileW};
    use windows::core::HSTRING;
    // SAFETY: both UTF-16 paths live for the call. No backup or optional buffers.
    unsafe {
        ReplaceFileW(
            &HSTRING::from(to),
            &HSTRING::from(from),
            None,
            REPLACE_FILE_FLAGS(0),
            None,
            None,
        )
    }
    .map_err(|e| io::Error::from_raw_os_error(e.code().0 & 0xffff))
}
#[cfg(unix)]
fn replace(from: &Path, to: &Path) -> io::Result<()> {
    fs::rename(from, to)
}

#[cfg(target_os = "linux")]
fn permissions(old: &File, new: &File) -> io::Result<()> {
    use xattr::FileExt;
    // Do not inherit a broader default ACL from the parent directory.
    let acl = "system.posix_acl_access";
    let desired = old.get_xattr(acl)?;
    if desired != new.get_xattr(acl)? {
        match desired {
            Some(bytes) => new.set_xattr(acl, &bytes)?,
            None => new.remove_xattr(acl)?,
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn permissions(old: &File, new: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    // SAFETY: both descriptors are live. COPYFILE_ACL copies only access control.
    if unsafe {
        libc::fcopyfile(
            old.as_raw_fd(),
            new.as_raw_fd(),
            std::ptr::null_mut(),
            libc::COPYFILE_ACL,
        )
    } == 0
    {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(all(windows, test))]
#[test]
fn review_guard_lost_destination_is_restored_or_named() {
    let dir = crate::test_temp::dir("replacement-repair");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("dest");
    let temp = dir.join("new");
    for code in [1176, 1177] {
        fs::write(&temp, b"revision").unwrap();
        repair(
            &mut Stage(temp.clone()),
            &path,
            io::Error::from_raw_os_error(code),
        )
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"revision");
        fs::write(&temp, b"another").unwrap();
        let e = repair(
            &mut Stage(temp.clone()),
            &path,
            io::Error::from_raw_os_error(code),
        )
        .unwrap_err();
        assert!(e.to_string().contains(temp.to_str().unwrap()));
        assert_eq!(fs::read(&temp).unwrap(), b"another");
        assert_eq!(fs::read(&path).unwrap(), b"revision");
        assert!(
            repair(
                &mut Stage(temp.clone()),
                &path,
                io::Error::from_raw_os_error(1175)
            )
            .is_err()
        );
        assert!(!temp.exists());
        fs::remove_file(&path).unwrap();
    }
}
