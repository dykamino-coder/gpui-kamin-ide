//! Follows the open project on disk for the tree and the open files.
//!
//! A build writes thousands of files the panel does not show. The watch
//! gathers them by folder on its own thread, and the state is told only of
//! folders and names (`DiskChanges`): it looks up what it shows among them.

mod changes;
#[cfg(not(windows))]
mod other_systems;

pub use changes::DiskChanges;

use crate::events::TreeEvent;
use crate::host_link::ShellEvent;
use smol::channel::Sender;
use std::sync::Mutex;
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::{Duration, Instant};

#[cfg(windows)]
type Watch = kamin_folder_watch::Thread;
#[cfg(not(windows))]
type Watch = other_systems::Watch;

static WATCH: Mutex<Option<Watch>> = Mutex::new(None);

/// A save is several events. The watch itself gathers for up to 50 ms more.
const QUIET: Duration = Duration::from_millis(200);
const MAX_BATCH: Duration = Duration::from_millis(1200);

enum Heard {
    /// Names in the root and whether each came, went or was renamed.
    Names(Vec<(String, bool)>),
    /// Anything may have changed.
    Everything,
}

fn gather(rx: Receiver<Heard>, root: &str, mut flush: impl FnMut(DiskChanges)) {
    let mut changes = DiskChanges::new(root);
    while let Ok(first) = rx.recv() {
        let mut last = Instant::now();
        let mut look = last + MAX_BATCH;
        record(&mut changes, first, false);
        loop {
            let deadline = look.min(last + QUIET);
            match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(heard) => {
                    last = Instant::now();
                    record(&mut changes, heard, last + QUIET > look);
                }
                Err(RecvTimeoutError::Disconnected) => return,
                Err(RecvTimeoutError::Timeout) if Instant::now() >= last + QUIET => break,
                Err(RecvTimeoutError::Timeout) => {}
            }
            let now = Instant::now();
            if now >= look {
                flush(changes.take_quiet());
                look = now + MAX_BATCH;
            }
        }
        // It is quiet now, so nothing has to wait.
        flush(std::mem::replace(&mut changes, DiskChanges::new(root)));
    }
}

fn record(changes: &mut DiskChanges, heard: Heard, recent: bool) {
    match heard {
        Heard::Everything => changes.everything(),
        Heard::Names(names) => {
            for (name, moved) in names {
                changes.record(&name, moved, recent);
            }
        }
    }
}

/// Follow `root` instead of the project before; `None` follows nothing.
pub fn watch(root: Option<String>, tx: Sender<ShellEvent>) {
    let mut guard = WATCH.lock().unwrap();
    *guard = None;
    let Some(root) = root else { return };
    let (heard, rx) = channel();
    let name = root.clone();
    let gathering = std::thread::Builder::new()
        .name("kamin-fswatch".into())
        .spawn(move || {
            gather(rx, &name, |changes| {
                if !changes.is_empty() {
                    let event = TreeEvent::DiskChanged(changes.into());
                    let _ = tx.try_send(ShellEvent::Tree(event));
                }
            });
        });
    match gathering
        .map_err(|e| e.to_string())
        .and_then(|_| open(&root, heard))
    {
        Ok(watch) => *guard = Some(watch),
        Err(e) => eprintln!("fs watch {root}: {e}"),
    }
}

#[cfg(windows)]
fn open(root: &str, heard: std::sync::mpsc::Sender<Heard>) -> Result<Watch, String> {
    use kamin_folder_watch::{Event, Filter, Wanted, start};
    let all = Filter::new(&Wanted {
        names: vec![String::new()],
        list: true,
        ..Wanted::default()
    });
    let name = root.to_owned();
    let all = std::sync::Arc::new(Mutex::new(all));
    start(root.into(), all, move |event| {
        let _ = heard.send(match event {
            Event::Paths(names) => Heard::Names(names),
            // What the panel read before `Ready` may be older than the watch.
            Event::Ready | Event::Changed | Event::Lost => Heard::Everything,
            Event::Failed(why) => return eprintln!("fs watch {name}: {why}"),
        });
    })
}

#[cfg(not(windows))]
fn open(root: &str, heard: std::sync::mpsc::Sender<Heard>) -> Result<Watch, String> {
    other_systems::open(root, heard).map_err(|e| e.to_string())
}

#[cfg(all(test, windows))]
#[path = "fs_watch/tests.rs"]
mod tests;
