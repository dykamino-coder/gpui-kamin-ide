//! Unverified collisions leave the load path before publication. Never copy
//! across volumes or replace an earlier rescue, even on a repeated repair.
use crate::retired::{metadata, ordinary, valid_name};
use anyhow::{Context, Result, bail};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
};

pub const FOLDER: &str = "replaced-files";

pub fn reserved(name: &Path) -> bool {
    let Some(first) = name.iter().next().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = first.to_ascii_lowercase();
    lower == FOLDER
        || lower
            .strip_prefix("replaced-files-")
            .is_some_and(|n| n.parse::<u32>().is_ok())
}

// Hold the checked file against writes and renames until removal by handle.
// An unreadable file never qualifies for deletion.
pub fn verified(path: &Path, expected: &[&str]) -> Option<(File, String)> {
    if expected.iter().all(|h| h.is_empty()) {
        return None;
    }
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{
            DELETE, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        options
            .access_mode(0x80000000 | DELETE.0)
            .share_mode(FILE_SHARE_READ.0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
    }
    let mut file = options.open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !ordinary(&meta) || !meta.is_file() {
        return None;
    }
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash).ok()?;
    let digest = format!("{:x}", hash.finalize());
    expected
        .iter()
        .any(|h| h.eq_ignore_ascii_case(&digest))
        .then_some((file, digest))
}

fn directory(path: &Path) -> Result<bool> {
    if let Some(m) = metadata(path)? {
        return Ok(ordinary(&m) && m.is_dir());
    }
    fs::create_dir(path)?;
    Ok(true)
}

fn numbered(name: &str, n: u32) -> String {
    if n == 1 {
        name.into()
    } else {
        format!("{name}-{n}")
    }
}

fn destination(root: &Path, rel: &Path) -> Result<PathBuf> {
    valid_name(rel)?;
    let mut folder = root.join(FOLDER);
    for n in 2.. {
        if directory(&folder)? {
            break;
        }
        folder = root.join(numbered(FOLDER, n));
    }
    'generation: for n in 1.. {
        let mut dst = folder.join(numbered(env!("CARGO_PKG_VERSION"), n));
        for component in rel {
            if !directory(&dst)? {
                continue 'generation;
            }
            dst.push(component);
        }
        if metadata(&dst)?.is_none() {
            return Ok(dst);
        }
    }
    bail!("No free preservation path")
}

pub fn archive(root: &Path, path: &Path) -> Result<PathBuf> {
    crate::recovery::retry(
        || archive_once(root, path),
        |ms| std::thread::sleep(std::time::Duration::from_millis(ms)),
    )
}

pub fn archive_once(root: &Path, path: &Path) -> Result<PathBuf> {
    archive_as(root, path, path.strip_prefix(root)?)
}

pub fn archive_as(root: &Path, path: &Path, rel: &Path) -> Result<PathBuf> {
    let dst = destination(root, rel)
        .with_context(|| format!("Cannot prepare {FOLDER} for {}", path.display()))?;
    move_new(path, &dst)
        .with_context(|| format!("Cannot preserve {} as {}", path.display(), dst.display()))?;
    #[cfg(not(test))]
    crate::steps::klog(&format!("Preserved existing file as {}", dst.display()));
    Ok(dst)
}

#[cfg(windows)]
pub fn move_new(from: &Path, to: &Path) -> Result<()> {
    use windows::{
        Win32::Storage::FileSystem::{MOVE_FILE_FLAGS, MoveFileExW},
        core::HSTRING,
    };
    // SAFETY: both UTF-16 buffers live through the call. Zero flags forbid
    // replacement and the implicit copy/delete fallback of MoveFileW.
    unsafe {
        MoveFileExW(&HSTRING::from(from), &HSTRING::from(to), MOVE_FILE_FLAGS(0))?;
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn move_new(from: &Path, to: &Path) -> Result<()> {
    fs::hard_link(from, to)?;
    fs::remove_file(from)?;
    Ok(())
}

#[cfg(windows)]
pub fn remove(file: File, _: &Path) -> Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            FILE_DISPOSITION_INFO, FileDispositionInfo, SetFileInformationByHandle,
        },
    };
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // SAFETY: the file lives through the call and the buffer matches the class.
    unsafe {
        SetFileInformationByHandle(
            HANDLE(file.as_raw_handle()),
            FileDispositionInfo,
            (&raw const disposition).cast(),
            size_of_val(&disposition) as u32,
        )?;
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn remove(_file: File, path: &Path) -> Result<()> {
    Ok(fs::remove_file(path)?)
}

// Keep the archive visible even if dozens of unrelated items precede it.
pub fn remaining(dir: &Path, me: &Path) -> io::Result<Vec<String>> {
    let mut folders = Vec::new();
    let mut other = Vec::new();
    for item in fs::read_dir(dir)? {
        let item = item?;
        if item.path() == me {
            continue;
        }
        let name = item.file_name().to_string_lossy().into_owned();
        if reserved(Path::new(&name)) {
            folders.push(name);
        } else if other.len() < 12 {
            other.push(name);
        }
    }
    other.truncate(12usize.saturating_sub(folders.len()));
    folders.extend(other);
    Ok(folders)
}
