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
    links: u64,
    change: (i64, i64),
    modified: (i64, i64),
    pub(super) size: u64,
    pub(super) directory: bool,
    pub(super) link: bool,
}

impl Stamp {
    pub(super) fn lost_link(&self, now: &Self) -> bool {
        !self.directory
            && !self.link
            && !now.directory
            && !now.link
            && self.size == now.size
            && self.modified == now.modified
            && self.links > now.links
            && self.id == now.id
    }
    pub(super) fn matches(&self, now: &Self) -> bool {
        if self.directory {
            self.id == now.id && now.directory
        } else {
            self == now
        }
    }
}
impl Guard {
    pub(super) fn check_folder(&self) -> io::Result<()> {
        Ok(())
    }
    pub(super) fn verify(&self, other: &Self) -> io::Result<()> {
        use io::Read;
        let mut a = fs::File::open(&self.0)?;
        let mut b = fs::File::open(&other.0)?;
        let (mut left, mut right) = (vec![0; 65536], vec![0; 65536]);
        loop {
            let n = a.read(&mut left)?;
            b.read_exact(&mut right[..n])?;
            if left[..n] != right[..n] || (n == 0 && b.read(&mut right[..1])? != 0) {
                return Err(super::changed(&self.0));
            }
            if n == 0 {
                return Ok(());
            }
        }
    }
    pub(super) fn publish(&self, dst: &Path) -> io::Result<Stamp> {
        let mut src = fs::File::open(&self.0)?;
        let mut out = fs::File::create_new(dst)?;
        io::copy(&mut src, &mut out)?;
        out.set_permissions(src.metadata()?.permissions())?;
        out.sync_all()?;
        Self::from_meta(out.metadata()?)
    }
    pub(super) fn open(path: &Path, _: bool) -> io::Result<Self> {
        Ok(Self(path.into()))
    }
    pub(super) fn destination_dir(path: &Path) -> io::Result<Self> {
        Self::open(path, false)
    }
    pub(super) fn shared(path: &Path) -> io::Result<Self> {
        Self::open(path, false)
    }
    pub(super) fn stamp(&self) -> io::Result<Stamp> {
        Self::from_meta(fs::symlink_metadata(&self.0)?)
    }
    fn from_meta(meta: fs::Metadata) -> io::Result<Stamp> {
        if !meta.is_symlink() && !meta.is_dir() && !meta.is_file() {
            return Err(io::Error::other("Special files cannot be copied safely"));
        }
        Ok(Stamp {
            id: (meta.dev(), meta.ino()),
            links: meta.nlink(),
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
