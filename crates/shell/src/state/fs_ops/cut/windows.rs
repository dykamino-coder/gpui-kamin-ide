//! Guard the checked object against writes or replacement until deletion.
//! Reparse points are opened as entries, including directory junctions.
use std::{
    fs::File,
    io,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
};
use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::*, System::IO::DeviceIoControl};

mod verify;
pub(super) struct Guard(File, std::path::PathBuf);
#[derive(PartialEq)]
pub(super) struct Stamp {
    id: crate::disk_entry::Info,
    change: i64,
    written: i64,
    pub(super) size: u64,
    pub(super) link: bool,
    pub(super) directory: bool,
}

impl Stamp {
    pub(super) fn lost_link(&self, now: &Self) -> bool {
        !self.directory
            && !self.link
            && !now.directory
            && !now.link
            && self.size == now.size
            && self.written == now.written
            && self.id.links > now.id.links
            && self.id.same_object(now.id)
    }
    pub(super) fn matches(&self, now: &Self) -> bool {
        if self.directory && !self.link {
            // Child additions and removals update directory timestamps.
            self.id.same_object(now.id) && now.directory && !now.link
        } else {
            self == now
        }
    }
}

fn options() -> std::fs::OpenOptions {
    let mut op = File::options();
    op.custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
        .share_mode(FILE_SHARE_READ.0);
    op
}

impl Guard {
    pub(super) fn open(path: &Path, delete: bool) -> io::Result<Self> {
        let rights = 0x80000000 | if delete { DELETE.0 } else { 0 };
        options()
            .access_mode(rights)
            .open(path)
            .map(|file| Self(file, path.into()))
    }
    // Publishing children needs FILE_ADD_FILE on the new directory. Still
    // deny deletion or renaming of the directory while it is being populated.
    pub(super) fn destination_dir(path: &Path) -> io::Result<Self> {
        options()
            .access_mode(FILE_READ_ATTRIBUTES.0)
            .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0)
            .open(path)
            .map(|file| Self(file, path.into()))
    }
    pub(super) fn shared(path: &Path) -> io::Result<Self> {
        options()
            .access_mode(FILE_READ_ATTRIBUTES.0)
            .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE).0)
            .open(path)
            .map(|f| Self(f, path.into()))
    }
    fn handle(&self) -> HANDLE {
        HANDLE(self.0.as_raw_handle())
    }

    pub(super) fn stamp(&self) -> io::Result<Stamp> {
        let mut info = FILE_BASIC_INFO::default();
        // SAFETY: the result buffer is sized for FileBasicInfo and the handle is borrowed.
        unsafe {
            GetFileInformationByHandleEx(
                self.handle(),
                FileBasicInfo,
                (&raw mut info).cast(),
                size_of_val(&info) as u32,
            )
        }
        .map_err(io::Error::other)?;
        let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
        if info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            // SAFETY: FileAttributeTagInfo writes exactly FILE_ATTRIBUTE_TAG_INFO.
            unsafe {
                GetFileInformationByHandleEx(
                    self.handle(),
                    FileAttributeTagInfo,
                    (&raw mut tag).cast(),
                    size_of_val(&tag) as u32,
                )
            }
            .map_err(io::Error::other)?;
        }
        Ok(Stamp {
            id: crate::disk_entry::info(&self.0)?,
            size: self.0.metadata()?.len(),
            written: info.LastWriteTime,
            change: info.ChangeTime,
            link: link_type(info.FileAttributes, tag.ReparseTag),
            directory: info.FileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0,
        })
    }

    pub(super) fn remove(self, _: &Stamp) -> io::Result<()> {
        let extended = FILE_DISPOSITION_INFO_EX {
            Flags: FILE_DISPOSITION_INFO_EX_FLAGS(
                FILE_DISPOSITION_FLAG_DELETE.0
                    | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS.0
                    | FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE.0,
            ),
        };
        // SAFETY: the borrowed handle was opened for deletion and the buffer matches the class.
        let result = unsafe {
            SetFileInformationByHandle(
                self.handle(),
                FileDispositionInfoEx,
                (&raw const extended).cast(),
                size_of_val(&extended) as u32,
            )
        };
        match result {
            Ok(()) => return Ok(()),
            // Invalid function, not supported, or invalid parameter on older filesystems.
            Err(e) if matches!(e.code().0 & 0xffff, 1 | 50 | 87) => {}
            Err(e) => return Err(io::Error::other(e)),
        }
        // Never strip READONLY to make legacy deletion succeed.
        let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
        // SAFETY: FileDispositionInfo takes a borrowed FILE_DISPOSITION_INFO.
        unsafe {
            SetFileInformationByHandle(
                self.handle(),
                FileDispositionInfo,
                (&raw const disposition).cast(),
                size_of_val(&disposition) as u32,
            )
        }
        .map_err(io::Error::other)
    }

    pub(super) fn copy_link(&self, dst: &Path) -> io::Result<()> {
        const GET: u32 = 0x000900a8; // FSCTL_GET_REPARSE_POINT
        const SET: u32 = 0x000900a4; // FSCTL_SET_REPARSE_POINT
        let mut data = [0u8; 16384];
        let mut count = 0;
        // SAFETY: synchronous calls with live handles and bounded, owned buffers.
        unsafe {
            DeviceIoControl(
                self.handle(),
                GET,
                None,
                0,
                Some(data.as_mut_ptr().cast()),
                data.len() as u32,
                Some(&raw mut count),
                None,
            )
        }
        .map_err(io::Error::other)?;
        if count < 8
            || !matches!(
                u32::from_le_bytes(data[..4].try_into().unwrap()),
                0xa0000003 | 0xa000000c
            )
        {
            return Err(io::Error::other(
                "Unsupported reparse point. The source was kept.",
            ));
        }
        let is_dir = self.stamp()?.directory;
        if data[0] == 0x0c {
            let target = std::fs::read_link(&self.1)?;
            return if is_dir {
                std::os::windows::fs::symlink_dir(target, dst)
            } else {
                std::os::windows::fs::symlink_file(target, dst)
            };
        }
        if !is_dir {
            return Err(super::changed(&self.1));
        }
        let mut opts = options();
        opts.write(true)
            .access_mode(0x40000000 | FILE_READ_ATTRIBUTES.0);
        std::fs::create_dir(dst)?;
        let output = Guard(opts.open(dst)?, dst.into());
        let stamp = output.stamp()?;
        if stamp.link {
            return Err(super::changed(dst));
        }
        let mut returned = 0;
        // SAFETY: reuse exactly the bytes returned by GET, preserving the link tag and target.
        unsafe {
            DeviceIoControl(
                output.handle(),
                SET,
                Some(data.as_ptr().cast()),
                count,
                None,
                0,
                Some(&raw mut returned),
                None,
            )
        }
        .map_err(io::Error::other)
    }
}

fn link_type(attributes: u32, tag: u32) -> bool {
    attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 && tag & 0x20000000 != 0
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cut_review_name_surrogates_only() {
        let attr = FILE_ATTRIBUTE_REPARSE_POINT.0;
        assert!(link_type(attr, 0xa0000003));
        assert!(link_type(attr, 0xa000000c));
        assert!(!link_type(attr, 0x80000013)); // IO_REPARSE_TAG_DEDUP
        assert!(!link_type(attr, 0x9000001a)); // IO_REPARSE_TAG_CLOUD
    }
}
