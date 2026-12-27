//! Cross-device moves copy the whole tree before retiring any source entry.
//! The manifest contains only entries observed during this copy, never a fresh
//! recursive listing for deletion. Directory removal succeeds only when empty.
use std::{ffi::OsString, fs, io, path::Path};

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as platform;
#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix as platform;

use platform::{Guard, Stamp};

struct Entry {
    name: OsString,
    source: Stamp,
    copy: Stamp,
    children: Vec<Entry>,
}

pub(super) fn cross_volume(src: &Path, dst: &Path, copied: impl FnOnce()) -> io::Result<()> {
    let tree = copy(src, dst, true, 0)?;
    copied();
    tree.retire(src, dst).map_err(|error| {
        io::Error::other(format!(
            "Copied to {}. New, changed or unverified items were kept at the source. {error}",
            dst.display()
        ))
    })
}

pub(super) fn copy_recursive(src: &Path, dst: &Path) -> io::Result<()> {
    copy(src, dst, false, 0).map(drop)
}

fn copy(src: &Path, dst: &Path, cut: bool, depth: usize) -> io::Result<Entry> {
    if depth > 256 {
        return Err(io::Error::other("Too many nested folders"));
    }
    let original = if cut {
        Guard::open(src, false)?
    } else {
        Guard::shared(src)?
    };
    let source = original.stamp()?;
    let mut children = Vec::new();
    let copy = if source.link {
        original.copy_link(dst)?;
        let output = Guard::open(dst, false)?;
        if fs::read_link(src)? != fs::read_link(dst)? {
            return Err(changed(dst));
        }
        output.stamp()?
    } else if source.directory {
        if cut {
            original.check_folder()?;
        }
        fs::create_dir(dst)?;
        let output = Guard::destination_dir(dst)?;
        let folder = output.stamp()?;
        if !folder.directory || folder.link {
            return Err(changed(dst));
        }
        for child in fs::read_dir(src)? {
            let child = child?;
            let entry = copy(&child.path(), &dst.join(child.file_name()), cut, depth + 1)?;
            if cut {
                children.push(entry);
            }
        }
        if !folder.matches(&Guard::open(dst, false)?.stamp()?) {
            return Err(changed(dst));
        }
        folder
    } else if cut {
        let published = original.publish(dst)?;
        #[cfg(test)]
        super::cut_tests::after_publish(dst);
        published
    } else {
        super::copy_new(src, dst)?;
        Guard::shared(dst)?.stamp()?
    };
    if source.link != copy.link
        || source.directory != copy.directory
        || (cut && !source.link && !source.directory && source.size != copy.size)
    {
        return Err(changed(dst));
    }
    Ok(Entry {
        name: src.file_name().unwrap_or_default().into(),
        source,
        copy,
        children,
    })
}

fn changed(path: &Path) -> io::Error {
    io::Error::other(format!("{} changed during the move", path.display()))
}

impl Entry {
    fn retire(&self, src: &Path, dst: &Path) -> io::Result<()> {
        let source = Guard::open(src, true)?;
        let copy = Guard::open(dst, false)?;
        if !self.copy.matches(&copy.stamp()?) {
            return Err(changed(dst));
        }
        let now = source.stamp()?;
        // Removing an earlier sibling can change the link count and change time.
        if !self.source.matches(&now) && !self.source.lost_link(&now) {
            return Err(changed(src));
        }
        if !now.directory && !now.link {
            // Verify bytes once, as late as possible. Metadata alone can match
            // on a coarse clock even if a same-size write raced publication.
            source.verify(&copy)?;
            if now != source.stamp()? || self.copy != copy.stamp()? {
                return Err(changed(src));
            }
        }
        if now.directory && !now.link {
            source.check_folder()?;
        }
        let mut result = Ok(());
        for entry in &self.children {
            let next = entry.retire(&src.join(&entry.name), &dst.join(&entry.name));
            result = result.and(next);
        }
        result?;
        if now.directory && !now.link {
            source.check_folder()?;
        }
        source.remove(&now)
    }
}
