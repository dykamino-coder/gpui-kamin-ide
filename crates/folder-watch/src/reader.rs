//! One `ReadDirectoryChangesW` watch of one folder.

use std::fs::File;
use std::io;
use std::os::windows::fs::OpenOptionsExt as _;
use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
use std::path::Path;
use windows::Win32::Foundation::{ERROR_NOTIFY_ENUM_DIR, HANDLE};
use windows::Win32::Storage::FileSystem::{
    FILE_ACTION_MODIFIED, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED, FILE_LIST_DIRECTORY,
    FILE_NOTIFY_CHANGE, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    ReadDirectoryChangesW,
};
use windows::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
use windows::Win32::System::Threading::CreateEventW;
use windows::core::PCWSTR;

/// The most a network share accepts; a local disk is served with the same.
const BUFFER_BYTES: usize = 64 * 1024;
/// `FILE_NOTIFY_INFORMATION` before its name: next offset, action, name length.
const RECORD_HEAD: usize = 12;

/// An event handle that a wait can take.
pub fn event(manual: bool) -> io::Result<OwnedHandle> {
    // SAFETY: no attributes and no name are passed; the returned handle is owned once.
    unsafe {
        Ok(OwnedHandle::from_raw_handle(
            CreateEventW(None, manual, false, PCWSTR::null())?.0,
        ))
    }
}

pub fn raw(handle: &OwnedHandle) -> HANDLE {
    HANDLE(handle.as_raw_handle())
}

/// What the system reported.
pub enum Batch<'a> {
    Changes(Changes<'a>),
    /// More changed than it could keep: any of it may be missing.
    Overflow,
}

pub struct Reader {
    folder: File,
    event: OwnedHandle,
    /// Both are the system's while a read is pending, so neither moves or goes.
    overlapped: Box<OVERLAPPED>,
    buffer: Box<[u32]>,
    done: Box<[u32]>,
    pending: bool,
    tree: bool,
    filter: FILE_NOTIFY_CHANGE,
}

impl Reader {
    /// Everything that happens in the folder after this call is reported.
    pub fn open(path: &Path, tree: bool, filter: FILE_NOTIFY_CHANGE) -> io::Result<Self> {
        let folder = File::options()
            .access_mode(FILE_LIST_DIRECTORY.0)
            // Without the right to delete, nobody could rename or remove the folder.
            .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE).0)
            .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED).0)
            .open(path)?;
        if !folder.metadata()?.is_dir() {
            return Err(io::ErrorKind::NotADirectory.into());
        }
        let space = || vec![0_u32; BUFFER_BYTES / size_of::<u32>()].into_boxed_slice();
        let mut reader = Self {
            folder,
            event: event(true)?,
            overlapped: Box::default(),
            buffer: space(),
            done: space(),
            pending: false,
            tree,
            filter,
        };
        reader.read()?;
        Ok(reader)
    }

    pub fn event(&self) -> HANDLE {
        raw(&self.event)
    }

    fn handle(&self) -> HANDLE {
        HANDLE(self.folder.as_raw_handle())
    }

    fn read(&mut self) -> io::Result<()> {
        *self.overlapped = OVERLAPPED {
            hEvent: self.event(),
            ..Default::default()
        };
        // SAFETY: the handle was opened for overlapped reads; the buffer and the OVERLAPPED are
        // on the heap and stay there until the read has ended (`take` and `drop` wait for it).
        unsafe {
            ReadDirectoryChangesW(
                self.handle(),
                self.buffer.as_mut_ptr().cast(),
                u32::try_from(BUFFER_BYTES).unwrap_or(u32::MAX),
                self.tree,
                self.filter,
                None,
                Some(&raw mut *self.overlapped),
                None,
            )?;
        }
        self.pending = true;
        Ok(())
    }

    /// The read whose event was signalled. The next one starts before its
    /// records are looked at: the system keeps no more than one buffer meanwhile.
    pub fn take(&mut self) -> io::Result<Batch<'_>> {
        let mut bytes = 0;
        self.pending = false;
        // SAFETY: the OVERLAPPED belongs to the read that this waits for.
        let result = unsafe {
            GetOverlappedResult(
                self.handle(),
                &raw const *self.overlapped,
                &raw mut bytes,
                true,
            )
        };
        std::mem::swap(&mut self.buffer, &mut self.done);
        match result {
            Err(error) if error.code() != ERROR_NOTIFY_ENUM_DIR.to_hresult() => {
                return Err(error.into());
            }
            _ => self.read()?,
        }
        if result.is_err() || bytes == 0 {
            return Ok(Batch::Overflow);
        }
        // SAFETY: a `u32` slice is readable as four times as many bytes.
        let all =
            unsafe { std::slice::from_raw_parts(self.done.as_ptr().cast::<u8>(), BUFFER_BYTES) };
        Ok(Batch::Changes(Changes {
            rest: all.get(..bytes as usize),
            last: &[],
        }))
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        if !self.pending {
            return;
        }
        let mut bytes = 0;
        // SAFETY: the buffer and the OVERLAPPED live until the cancelled read has ended.
        unsafe {
            let _ = CancelIoEx(self.handle(), Some(&raw const *self.overlapped));
            let _ = GetOverlappedResult(
                self.handle(),
                &raw const *self.overlapped,
                &raw mut bytes,
                true,
            );
        }
    }
}

/// The records of one read: the name and whether it came or went. A write is
/// several records in a row, of which the first says all: the rest are left out.
pub struct Changes<'a> {
    rest: Option<&'a [u8]>,
    last: &'a [u8],
}

impl Iterator for Changes<'_> {
    type Item = (String, bool);

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            let record = self.rest.take()?;
            let word =
                |at: usize| Some(u32::from_ne_bytes(record.get(at..at + 4)?.try_into().ok()?));
            let (next, action, length) = (word(0)? as usize, word(4)?, word(8)? as usize);
            let name = record.get(RECORD_HEAD..RECORD_HEAD + length)?;
            self.rest = if next == 0 { None } else { record.get(next..) };
            let moved = action != FILE_ACTION_MODIFIED.0;
            if !moved && name == self.last {
                continue;
            }
            self.last = name;
            let units: Vec<u16> = name
                .chunks_exact(2)
                .map(|pair| u16::from_ne_bytes([pair[0], pair[1]]))
                .collect();
            return Some((String::from_utf16_lossy(&units), moved));
        }
    }
}
