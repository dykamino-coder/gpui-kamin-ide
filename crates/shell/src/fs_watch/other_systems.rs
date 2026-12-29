//! The watch of the project where `kamin-folder-watch` does not run.

use super::Heard;
use notify::event::ModifyKind;
use notify::{EventKind, RecursiveMode, Watcher};
use std::path::Path;
use std::sync::mpsc::Sender;

pub type Watch = notify::RecommendedWatcher;

pub fn open(root: &str, heard: Sender<Heard>) -> notify::Result<Watch> {
    let base = root.to_owned();
    let mut watch = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        // Reading a folder is an event too.
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        let moved = matches!(
            event.kind,
            EventKind::Any
                | EventKind::Create(_)
                | EventKind::Remove(_)
                | EventKind::Modify(ModifyKind::Name(_))
        );
        let names = event.paths.iter().filter_map(|path| {
            let name = path.strip_prefix(&base).ok()?;
            Some((name.to_string_lossy().into_owned(), moved))
        });
        let _ = heard.send(if event.need_rescan() {
            Heard::Everything
        } else {
            Heard::Names(names.collect())
        });
    })?;
    watch.watch(Path::new(root), RecursiveMode::Recursive)?;
    Ok(watch)
}
