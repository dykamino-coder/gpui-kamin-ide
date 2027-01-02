//! Recycle only after a complete copy and a second walk. A mismatch or
//! unreadable item keeps the entire source. Later changes travel to the bin.
use std::{
    ffi::OsString,
    fs,
    io::{self, Read},
    path::Path,
};
#[cfg(windows)]
pub(super) mod recycle;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(crate) use recycle::put;
#[cfg(not(windows))]
pub(crate) fn put(path: &Path) -> io::Result<()> {
    trash::delete(path).map_err(io::Error::other)
}

#[cfg(test)]
pub(super) fn cross_volume(
    src: &Path,
    dst: &Path,
    copied: impl FnOnce(),
    bin: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<()> {
    copy_recursive(src, dst)?;
    copied();
    finish_cut(src, dst, bin)
}

pub(super) fn finish_cut(
    src: &Path,
    dst: &Path,
    bin: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<()> {
    verify(src, dst, 0).map_err(|e| {
        io::Error::other(format!(
            "Copied to {}. The original was kept because verification failed. {e}",
            dst.display()
        ))
    })?;
    bin(src).map_err(|_| {
        io::Error::other(
            "Copied. The original was kept because it cannot be moved to the Recycle Bin.",
        )
    })
}

pub(super) fn copy_recursive(src: &Path, dst: &Path) -> io::Result<()> {
    // Только полностью собранная копия получает конечное имя. При сбое
    // процесса останется явно временный каталог, при ошибке его уберёт TempDir.
    let parent = dst
        .parent()
        .ok_or_else(|| io::Error::other("Missing destination folder"))?;
    let scratch = tempfile::Builder::new()
        .prefix(".kamin-partial-")
        .tempdir_in(parent)?;
    let staged = scratch.path().join("item");
    copy(src, &staged, 0)?;
    crate::disk_entry::when_free(|| crate::disk_entry::move_new(&staged, dst))
}

fn copy(src: &Path, dst: &Path, depth: usize) -> io::Result<()> {
    let meta = inspect(src, depth)?;
    if meta.is_symlink() {
        #[cfg(windows)]
        return windows::link(src, dst);
        #[cfg(unix)]
        return std::os::unix::fs::symlink(fs::read_link(src)?, dst);
    }
    if meta.is_dir() {
        fs::create_dir(dst)?;
        for child in fs::read_dir(src)? {
            let child = child?;
            copy(&child.path(), &dst.join(child.file_name()), depth + 1)?;
        }
        return Ok(());
    }
    super::copy_new(src, dst)
}

fn inspect(path: &Path, depth: usize) -> io::Result<fs::Metadata> {
    if depth > 256 {
        return Err(io::Error::other("Too many nested folders"));
    }
    // Windows std recognizes name surrogates, including junctions, as symlinks.
    let m = path.symlink_metadata()?;
    if m.is_symlink() || m.is_dir() || m.is_file() {
        Ok(m)
    } else {
        Err(io::Error::other("Special files cannot be copied safely"))
    }
}

fn names(path: &Path) -> io::Result<Vec<OsString>> {
    let mut names = fs::read_dir(path)?
        .map(|item| item.map(|e| e.file_name()))
        .collect::<io::Result<Vec<_>>>()?;
    names.sort_unstable();
    Ok(names)
}

fn changed(path: &Path) -> io::Error {
    io::Error::other(format!("{} changed during the move", path.display()))
}

fn verify(src: &Path, dst: &Path, depth: usize) -> io::Result<()> {
    let a = inspect(src, depth)?;
    let b = inspect(dst, depth)?;
    if a.file_type() != b.file_type() {
        return Err(changed(src));
    }
    if a.is_symlink() {
        if fs::read_link(src)? != fs::read_link(dst)? {
            return Err(changed(src));
        }
    } else if a.is_dir() {
        let children = names(src)?;
        if children != names(dst)? {
            return Err(changed(src));
        }
        for name in children {
            verify(&src.join(&name), &dst.join(&name), depth + 1)?;
        }
    } else {
        if a.len() != b.len() {
            return Err(changed(src));
        }
        let (mut input, mut output) = (fs::File::open(src)?, fs::File::open(dst)?);
        let (mut left, mut right) = (vec![0; 65536], vec![0; 65536]);
        loop {
            let n = input.read(&mut left)?;
            output.read_exact(&mut right[..n])?;
            if left[..n] != right[..n] || (n == 0 && output.read(&mut right[..1])? != 0) {
                return Err(changed(src));
            }
            if n == 0 {
                break;
            }
        }
    }
    Ok(())
}
