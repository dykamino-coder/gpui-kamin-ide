//! Compare the entry itself, even when its link target is absent.
use std::{
    fs, io,
    os::unix::fs::{MetadataExt, symlink},
    path::{Path, PathBuf},
};

pub(super) struct Guard(PathBuf);
#[derive(PartialEq)]
pub(super) struct Stamp {
    id: (u64, u64),
    change: (i64, i64),
    modified: (i64, i64),
    pub(super) size: u64,
    pub(super) directory: bool,
    pub(super) link: bool,
}

impl Stamp {
    pub(super) fn matches(&self, now: &Self) -> bool {
        if self.directory {
            self.id == now.id && now.directory
        } else {
            self == now
        }
    }
}
impl Guard {
    pub(super) fn open(path: &Path, _: bool) -> io::Result<Self> {
        Ok(Self(path.into()))
    }
    pub(super) fn shared(path: &Path) -> io::Result<Self> {
        Self::open(path, false)
    }
    pub(super) fn stamp(&self) -> io::Result<Stamp> {
        let meta = fs::symlink_metadata(&self.0)?;
        if !meta.is_symlink() && !meta.is_dir() && !meta.is_file() {
            return Err(io::Error::other("Special files cannot be copied safely"));
        }
        Ok(Stamp {
            id: (meta.dev(), meta.ino()),
            change: (meta.ctime(), meta.ctime_nsec()),
            modified: (meta.mtime(), meta.mtime_nsec()),
            size: meta.len(),
            directory: meta.is_dir(),
            link: meta.is_symlink(),
        })
    }
    pub(super) fn copy_link(&self, dst: &Path) -> io::Result<()> {
        symlink(fs::read_link(&self.0)?, dst)
    }
    pub(super) fn remove(self, stamp: &Stamp) -> io::Result<()> {
        if !stamp.matches(&self.stamp()?) {
            return Err(super::changed(&self.0));
        }
        if stamp.directory {
            fs::remove_dir(self.0)
        } else {
            fs::remove_file(self.0)
        }
    }
}
