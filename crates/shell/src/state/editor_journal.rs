//! Session journal. A single worker publishes complete snapshots, never partial drafts.
use crate::editor_file::Revision;
use crate::host_link::ShellEvent;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs, io,
    path::Path,
    sync::{Arc, mpsc},
};

pub(crate) mod private_file;
mod startup;
mod storage;
mod writer;
use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use storage::{acquire, read};
const LIMIT: usize = 32 * 1024 * 1024;
#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
pub(super) struct Entry {
    pub path: String,
    pub pinned: bool,
    pub draft: Option<(Revision, DraftText)>,
}
#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
pub(super) struct Sheet {
    pub tabs: Vec<Entry>,
    pub active: Option<String>,
}
#[derive(Clone, Debug, PartialEq)]
pub(super) struct DraftText(pub gpui_component::input::Rope);
impl Serialize for DraftText {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0.to_string())
    }
}
impl<'de> Deserialize<'de> for DraftText {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let value = String::deserialize(d)?;
        Ok(Self(gpui_component::input::Rope::from_str(&value)))
    }
}
type Books = HashMap<String, Arc<Sheet>>;
enum Command {
    Write(Books),
    Flush(smol::channel::Sender<bool>),
}

#[derive(Default)]
pub(super) struct Journal {
    pub books: Books,
    pub legacy: Vec<String>,
    writer: Option<mpsc::Sender<Command>>,
    failed: bool,
    elapsed: Arc<AtomicU64>,
}

fn publish(path: &Path, books: &Books, limit: usize) -> io::Result<usize> {
    let view: HashMap<_, _> = books.iter().map(|(k, v)| (k, v.as_ref())).collect();
    if books
        .values()
        .flat_map(|s| &s.tabs)
        .filter_map(|t| t.draft.as_ref())
        .map(|(_, t)| t.0.len())
        .sum::<usize>()
        > limit
    {
        return Err(io::Error::other(
            "Recovery journal full (32 MiB). Save your files to protect recent edits.",
        ));
    }
    let bytes = serde_json::to_vec(&view)?;
    if bytes.len() > limit {
        return Err(io::Error::other(
            "Recovery journal full (32 MiB). Save your files to protect recent edits.",
        ));
    }
    private_file::replace(path, &bytes)?;
    Ok(bytes.len())
}

// When a new draft is too large, still remove saved or discarded versions
// from the last good image. Never shorten a surviving draft to make room.
fn retire(path: &Path, current: &Books) -> io::Result<()> {
    let Some(mut saved) = storage::decode(path)? else {
        return Ok(());
    };
    for (id, s) in &mut saved {
        let sheet = Arc::make_mut(s);
        sheet.tabs.retain_mut(|tab| {
            if tab.draft.is_none() {
                return true;
            }
            if let Some(entry) = current
                .get(id)
                .and_then(|book| book.tabs.iter().find(|entry| entry.path == tab.path))
            {
                if entry.draft.is_none() {
                    tab.draft = None;
                }
                return true;
            }
            // A recovered orphan may have moved to another owner.
            current
                .values()
                .flat_map(|s| &s.tabs)
                .any(|entry| entry.path == tab.path && entry.draft == tab.draft)
        });
    }
    publish(path, &saved, LIMIT).map(drop)
}
fn warn(tx: &smol::channel::Sender<ShellEvent>, e: io::Error) {
    let _ = tx.try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
        id: "editor-recovery".into(),
        severity: "error".into(),
        title: Some(
            if e.kind() == io::ErrorKind::InvalidData {
                "Editor recovery restarted"
            } else {
                "Editor recovery unavailable"
            }
            .into(),
        ),
        message: e.to_string(),
        actions: vec![],
        duration_ms: None,
        sticky: true,
    }));
}

impl Journal {
    #[cfg(test)]
    pub(super) fn fixture(path: std::path::PathBuf) -> Self {
        let (tx, _) = smol::channel::unbounded();
        let lock = acquire(&path);
        Self::connect(tx, path, lock)
    }
    pub fn unavailable(&self) -> bool {
        self.failed
    }
    pub fn last_write(&self) -> Duration {
        Duration::from_nanos(self.elapsed.load(Ordering::Relaxed))
    }
    pub fn write(&self) {
        if !self.legacy.is_empty() {
            return;
        }
        if let Some(writer) = &self.writer {
            let _ = writer.send(Command::Write(self.books.clone()));
        }
    }

    pub fn draft_receipt(
        &self,
        session: &str,
        path: &str,
        text: &str,
    ) -> Option<smol::channel::Receiver<bool>> {
        if self.writer.is_none() || !self.legacy.is_empty() {
            return None;
        }
        let entry = self
            .books
            .get(session)?
            .tabs
            .iter()
            .find(|entry| entry.path == path)?;
        let (_, draft) = entry.draft.as_ref()?;
        if draft.0 != text {
            return None;
        }
        Some(self.flush())
    }
    pub fn flush(&self) -> smol::channel::Receiver<bool> {
        let (tx, rx) = smol::channel::bounded(1);
        if let Some(writer) = &self.writer {
            let _ = writer.send(Command::Flush(tx));
        } else {
            let _ = tx.try_send(!self.failed || clean_exit(&self.books));
        }
        rx
    }
}

fn clean_exit(books: &Books) -> bool {
    if books
        .values()
        .flat_map(|book| &book.tabs)
        .any(|e| e.draft.is_some())
    {
        return false;
    }
    crate::web::startup_log(
        "[quit] Editor recovery unavailable, no unsaved text to flush".to_owned(),
    );
    true
}

#[cfg(test)]
mod tests;
