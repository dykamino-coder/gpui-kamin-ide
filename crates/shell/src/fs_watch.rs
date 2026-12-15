//! Watcher воркспейса (chokidar-аналог оригинала): notify (ReadDirectoryChangesW)
//! рекурсивно на root; события дебаунсятся 300ms → RefreshTree (перечитка
//! root + раскрытых) + FilesChanged(пути) — reload чистых открытых табов.
//! Смена воркспейса пересоздаёт watcher (старый дропается).

use crate::host::events::EdEvent;
use crate::host::events::TreeEvent;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use notify::{RecursiveMode, Watcher};
use smol::channel::Sender;

use crate::host_link::ShellEvent;

static WATCHER: Mutex<Option<notify::RecommendedWatcher>> = Mutex::new(None);

const QUIET: Duration = Duration::from_millis(300);
const MAX_BATCH: Duration = Duration::from_millis(1200);

#[derive(Default)]
struct PendingPaths {
    // true: путь изменился в последние QUIET перед очередным обновлением.
    recent: BTreeMap<Box<str>, bool>,
}

impl PendingPaths {
    fn record(&mut self, paths: Vec<PathBuf>, now: Instant, deadline: Instant) {
        let recent = now + QUIET > deadline;
        for path in paths {
            let text = path
                .into_os_string()
                .into_string()
                .unwrap_or_else(|path| path.to_string_lossy().into_owned());
            self.recent.insert(text.into_boxed_str(), recent);
        }
    }

    fn take_quiet(&mut self) -> Vec<String> {
        // Перенесённые пути успеют остыть к следующему сроку, если не придут снова.
        self.recent
            .extract_if(.., |_, recent| !std::mem::take(recent))
            .map(|(path, _)| path.into_string())
            .collect()
    }

    fn finish(self) -> Vec<String> {
        self.recent
            .into_keys()
            .map(|path| path.into_string())
            .collect()
    }
}

fn debounce(rx: Receiver<Vec<PathBuf>>, mut flush: impl FnMut(Vec<String>)) {
    while let Ok(first) = rx.recv() {
        let mut last = Instant::now();
        let mut next_flush = last + MAX_BATCH;
        let mut paths = PendingPaths::default();
        paths.record(first, last, next_flush);
        loop {
            let deadline = next_flush.min(last + QUIET);
            match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(batch) => {
                    last = Instant::now();
                    paths.record(batch, last, next_flush);
                }
                Err(RecvTimeoutError::Disconnected) => return,
                Err(RecvTimeoutError::Timeout) if Instant::now() >= last + QUIET => {
                    flush(paths.finish());
                    break;
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
            let now = Instant::now();
            if now >= next_flush {
                flush(paths.take_quiet());
                next_flush = now + MAX_BATCH;
            }
        }
    }
}

/// Следить за `root`; None — остановить.
pub fn watch(root: Option<String>, tx: Sender<ShellEvent>) {
    let mut guard = WATCHER.lock().unwrap();
    *guard = None; // дроп старого (смена сессии/воркспейса)
    let Some(root) = root else { return };

    // Обход и доставка накопленных путей идут вне потока notify.
    let (dtx, drx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("kamin-fswatch-debounce".into())
        .spawn(move || {
            debounce(drx, |paths| {
                if !paths.is_empty() {
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::FilesChanged(paths)));
                }
                let _ = tx.try_send(ShellEvent::Tree(TreeEvent::RefreshTree));
            });
        })
        .ok();

    let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(ev) = res {
            let _ = dtx.send(ev.paths);
        }
    });
    match watcher {
        Ok(mut w) => {
            if let Err(e) = w.watch(std::path::Path::new(&root), RecursiveMode::Recursive) {
                eprintln!("fs watch {root}: {e}");
                return;
            }
            *guard = Some(w);
        }
        Err(e) => eprintln!("fs watcher create: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn periodic_flush_keeps_recent_writes_and_delivers_quiet_paths_once() {
        let first = Instant::now();
        let deadline = first + MAX_BATCH;
        let mut paths = PendingPaths::default();
        paths.record(
            vec!["old-name".into(), "new-name".into(), "busy".into()],
            first,
            deadline,
        );
        paths.record(vec!["busy".into()], deadline, deadline);
        assert_eq!(paths.take_quiet(), ["new-name", "old-name"]);
        paths.record(
            vec!["busy".into()],
            deadline + MAX_BATCH - QUIET,
            deadline + MAX_BATCH,
        );
        assert_eq!(paths.take_quiet(), ["busy"]);
        assert!(paths.finish().is_empty());
    }
}
