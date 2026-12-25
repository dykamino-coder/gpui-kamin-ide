//! Keep the parent directory watched across atomic file replacements, without polling.

use crate::{app::Browser, paths};
use futures::{StreamExt, channel::mpsc};
use gpui::{Context, Task, Window};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

#[path = "file_watch/changes.rs"]
mod changes;
use changes::Changes;

pub struct FileWatch {
    directory: PathBuf,
    changes: Arc<Mutex<Changes>>,
    _watcher: RecommendedWatcher,
    _task: Task<()>,
}

impl Browser {
    pub fn watch_current_file(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(path) = self.current.as_ref() else {
            self.file_watch = None;
            return;
        };
        let Some(directory) = path.parent() else {
            return;
        };
        if let Some(watch) = self.file_watch.as_ref() {
            if watch.directory == directory {
                watch
                    .changes
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .select(path.clone());
                return;
            }
        }
        self.file_watch = None;
        let directory = directory.to_path_buf();
        let (mut sender, mut receiver) = mpsc::channel(1);
        let changes = Arc::new(Mutex::new(Changes::new(path.clone())));
        let source_changes = changes.clone();
        let watched = (|| -> notify::Result<_> {
            let mut watcher = RecommendedWatcher::new(
                move |event: notify::Result<notify::Event>| {
                    let received = crate::source_event::Received::new(
                        crate::origin::Source::FileWatcher,
                        event,
                    );
                    // Reads can produce access notifications on some backends.
                    // Only content/name changes may cause another read.
                    if let Ok(event) = received.value {
                        if !matches!(event.kind, notify::EventKind::Access(_)) {
                            // Inspect the open file, independent of notification path
                            // spelling. Metadata-only events cannot claim later saves.
                            if source_changes
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .observe(received.start)
                            {
                                let _ = sender.try_send(());
                            }
                        }
                    }
                },
                notify::Config::default(),
            )?;
            watcher.watch(&directory, RecursiveMode::NonRecursive)?;
            Ok(watcher)
        })();
        match watched {
            Ok(watcher) => {
                let queued_changes = changes.clone();
                let task = cx.spawn_in(window, async move |this, cx| {
                    while receiver.next().await.is_some() {
                        if this
                            .update_in(cx, |this, window, cx| {
                                let pending = queued_changes
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .take();
                                if let Some((path, start)) = pending {
                                    if this.current.as_ref() == Some(&path)
                                        && paths::stamp(&path) != this.stamp
                                    {
                                        this.reload_started(start, window, cx);
                                    }
                                }
                            })
                            .is_err()
                        {
                            break;
                        }
                    }
                });
                self.file_watch = Some(FileWatch {
                    directory,
                    changes,
                    _watcher: watcher,
                    _task: task,
                });
            }
            Err(error) => eprintln!("Cannot watch {}: {error}", directory.display()),
        }
    }
}
