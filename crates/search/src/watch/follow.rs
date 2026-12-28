//! Follows one root through its whole life: it may not exist yet, be renamed,
//! deleted, made again, or be a link that comes to point elsewhere.

use super::Event;
use super::filter::{Filter, Wanted};
use super::names::{long_name, without_repeats};
use super::reader::{Batch, Reader, event, raw};
use std::ffi::OsStr;
use std::io;
use std::os::windows::io::OwnedHandle;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
use windows::Win32::Storage::FileSystem::{
    FILE_NOTIFY_CHANGE_ATTRIBUTES, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
    FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
};
use windows::Win32::System::Threading::{
    INFINITE, SetEvent, WaitForMultipleObjects, WaitForSingleObject,
};

/// Reads that fail one after another before the root is given up.
const FAILURES_ALLOWED: u32 = 3;

/// A build writes thousands of files a second. After a change the system gathers
/// the next ones for this long, or each of them would wake the process.
const GATHER_MS: u32 = 50;

/// A running watch; dropping it stops it. The thread lets go of the folders at
/// once and is not waited for: a server that is away can hold it for long.
pub struct Thread(Arc<OwnedHandle>);

impl Drop for Thread {
    fn drop(&mut self) {
        // SAFETY: the event handle is owned by `self`.
        let _ = unsafe { SetEvent(raw(&self.0)) };
    }
}

struct Root<Tell> {
    path: PathBuf,
    /// The root itself. A rename does not name it to its own watch, so the
    /// folder it lies in is watched too, for the names of folders alone.
    folder: Option<Reader>,
    parent: Option<Reader>,
    filter: Arc<Mutex<Filter>>,
    tell: Tell,
}

fn open_root(path: &Path) -> io::Result<Reader> {
    Reader::open(
        path,
        true,
        FILE_NOTIFY_CHANGE_FILE_NAME
            | FILE_NOTIFY_CHANGE_DIR_NAME
            | FILE_NOTIFY_CHANGE_LAST_WRITE
            | FILE_NOTIFY_CHANGE_SIZE,
    )
}

/// Folders that come and go. A new junction is an empty folder first and turns
/// into a link a moment later, which counts as a change of its attributes.
fn open_parent(path: &Path) -> io::Result<Reader> {
    Reader::open(
        path,
        false,
        FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_ATTRIBUTES,
    )
}

pub fn start(
    path: PathBuf,
    filter: Arc<Mutex<Filter>>,
    tell: impl Fn(Event<'_>) + Send + 'static,
) -> Result<Thread, String> {
    if !path.is_absolute() {
        return Err("the path is not absolute".into());
    }
    let stop = Arc::new(event(true).map_err(|e| e.to_string())?);
    let stopped = stop.clone();
    std::thread::Builder::new()
        .name("watch".into())
        .stack_size(256 * 1024)
        .spawn(move || {
            // The parent first: a root made between the two is then not missed.
            let parent = path.parent().and_then(|dir| open_parent(dir).ok());
            let folder = match open_root(&path) {
                Ok(folder) => Some(folder),
                Err(e) if e.kind() == io::ErrorKind::NotFound && parent.is_some() => None,
                Err(e) => return tell(Event::Failed(&e.to_string())),
            };
            tell(Event::Ready);
            let mut root = Root {
                path,
                folder,
                parent,
                filter,
                tell,
            };
            if let Err(e) = root.follow(raw(&stopped)) {
                (root.tell)(Event::Failed(&e.to_string()));
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(Thread(stop))
}

impl<Tell: Fn(Event<'_>)> Root<Tell> {
    /// Returns when it is stopped, or when nothing is left to watch.
    fn follow(&mut self, stop: HANDLE) -> io::Result<()> {
        let mut failures = 0;
        loop {
            if self.folder.is_none() && self.parent.is_none() {
                return Err(io::ErrorKind::NotFound.into());
            }
            let events: Vec<HANDLE> = std::iter::once(stop)
                .chain(
                    [&self.folder, &self.parent]
                        .into_iter()
                        .flatten()
                        .map(Reader::event),
                )
                .collect();
            // SAFETY: the handles are owned by `self` and the caller for the whole wait.
            let signalled = unsafe { WaitForMultipleObjects(&events, false, INFINITE) };
            let index = signalled.0.wrapping_sub(WAIT_OBJECT_0.0) as usize;
            if index == 0 {
                return Ok(());
            }
            if index >= events.len() {
                return Err(io::Error::last_os_error());
            }
            if index == 1 && self.folder.is_some() {
                match self.heard_inside() {
                    Ok(()) => {
                        failures = 0;
                        // SAFETY: the caller owns the handle for the whole wait.
                        if unsafe { WaitForSingleObject(stop, GATHER_MS) } == WAIT_OBJECT_0 {
                            return Ok(());
                        }
                    }
                    // It was deleted, or its share went away.
                    Err(e) => {
                        failures += 1;
                        // Closed first: a deleted folder is gone only when nobody holds it.
                        self.folder = None;
                        if failures == FAILURES_ALLOWED {
                            return Err(e);
                        }
                        self.folder = open_root(&self.path).ok();
                        (self.tell)(Event::Lost);
                    }
                }
            } else {
                self.heard_beside();
            }
        }
    }

    fn heard_inside(&mut self) -> io::Result<()> {
        let Some(folder) = &mut self.folder else {
            return Ok(());
        };
        match folder.take()? {
            Batch::Overflow => (self.tell)(Event::Lost),
            Batch::Changes(mut changes) => {
                let Ok(filter) = self.filter.lock() else {
                    return Ok(());
                };
                if !filter.list {
                    if changes.any(|(name, moved)| filter.wants(&name, moved)) {
                        (self.tell)(Event::Changed);
                    }
                    return Ok(());
                }
                let changes = changes
                    .map(|(name, moved)| (long_name(&self.path, name), moved))
                    .filter(|(name, moved)| filter.wants(name, *moved));
                let list = without_repeats(changes);
                if !list.is_empty() {
                    (self.tell)(Event::Paths(&list));
                }
            }
        }
        Ok(())
    }

    /// The root may be another folder now, or none.
    fn heard_beside(&mut self) {
        let Some(parent) = &mut self.parent else {
            return;
        };
        let ours = self.path.file_name().unwrap_or(OsStr::new(""));
        let ours = ours.to_string_lossy().into_owned();
        let concerned = match parent.take() {
            Ok(Batch::Overflow) => true,
            Ok(Batch::Changes(mut changes)) => {
                let filter = Filter::new(&Wanted {
                    names: vec![ours],
                    ..Wanted::default()
                });
                changes.any(|(name, moved)| filter.wants(&name, moved))
            }
            Err(_) => {
                self.parent = None;
                true
            }
        };
        if concerned {
            self.folder = None;
            self.folder = open_root(&self.path).ok();
            (self.tell)(Event::Lost);
        }
    }
}

#[cfg(test)]
#[path = "follow_tests.rs"]
mod tests;
