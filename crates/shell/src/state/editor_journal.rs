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

mod private_file;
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
}

fn acquire(path: &Path) -> io::Result<fs::File> {
    fs::create_dir_all(path.parent().unwrap())?;
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .read(true)
        .open(path.with_extension("lock"))?;
    lock.try_lock()?;
    match fs::remove_file(path.with_extension("staging")) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    Ok(lock)
}
fn read(path: &Path) -> io::Result<Option<Books>> {
    let file = match fs::File::open(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    if file.metadata()?.len() > LIMIT as u64 {
        return Err(io::Error::other("Recovery journal exceeds 32 MiB"));
    }
    let entries: HashMap<String, Sheet> = serde_json::from_reader(io::BufReader::new(file))?;
    Ok(Some(
        entries.into_iter().map(|(k, v)| (k, Arc::new(v))).collect(),
    ))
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
    let Some(mut saved) = read(path)? else {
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
        title: Some("Editor recovery unavailable".into()),
        message: e.to_string(),
        actions: vec![],
        duration_ms: None,
        sticky: true,
    }));
}

impl Journal {
    pub fn start(tx: smol::channel::Sender<ShellEvent>) -> Self {
        let path = crate::host_link::data_dirs().0.join("editors-v1.json");
        let mut result = Self::default();
        let lock = match acquire(&path) {
            Ok(lock) => lock,
            Err(e) => {
                warn(&tx, e);
                result.failed = true;
                return result;
            }
        };
        match read(&path) {
            Ok(Some(books)) => result.books = books,
            Ok(None) => result.legacy = crate::layout_store::load_string_list("openFiles"),
            Err(e) => {
                warn(&tx, e);
                result.failed = true;
                return result;
            }
        }
        let mut migrated = !result.legacy.is_empty();
        let (writer, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let _lock = lock;
            let mut pending = None;
            let mut near = false;
            let mut warned = false;
            while let Ok(command) = rx.recv() {
                let mut flush = Vec::new();
                for item in std::iter::once(command).chain(rx.try_iter()) {
                    match item {
                        Command::Write(snapshot) => pending = Some(snapshot),
                        Command::Flush(reply) => flush.push(reply),
                    }
                }
                if let Some(books) = &pending {
                    match publish(&path, books, LIMIT) {
                        Ok(size) => {
                            pending = None;
                            warned = false;
                            if migrated {
                                crate::layout_store::save_patch(
                                    serde_json::json!({"openFiles":[]}),
                                );
                                migrated = false;
                            }
                            let high = size >= LIMIT * 3 / 4;
                            if high && !near {
                                let message = "Recovery data is nearing 32 MiB. Save files or discard unwanted drafts to make space.";
                                let _ = tx.try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                                    id: "journal-near-limit".into(),
                                    severity: "warning".into(),
                                    title: None,
                                    message: message.into(),
                                    actions: vec![],
                                    duration_ms: None,
                                    sticky: true,
                                }));
                            }
                            near = high;
                        }
                        Err(e) => {
                            if !warned {
                                warn(&tx, e);
                                warned = true;
                            }
                            if let Err(e) = retire(&path, books) {
                                warn(&tx, e);
                            }
                        }
                    }
                }
                for reply in flush {
                    let _ = reply.try_send(pending.is_none());
                }
            }
        });
        result.writer = Some(writer);
        result
    }

    pub fn write(&self) {
        if !self.legacy.is_empty() {
            return;
        }
        if let Some(writer) = &self.writer {
            let _ = writer.send(Command::Write(self.books.clone()));
        }
    }

    pub fn flush(&self) -> smol::channel::Receiver<bool> {
        let (tx, rx) = smol::channel::bounded(1);
        if let Some(writer) = &self.writer {
            let _ = writer.send(Command::Flush(tx));
        } else {
            let _ = tx.try_send(!self.failed);
        }
        rx
    }
}

#[cfg(test)]
mod tests;
