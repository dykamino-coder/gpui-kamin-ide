//! Keep the parent directory watched across atomic file replacements, without polling.

use crate::{app::Browser, paths};
use futures::{StreamExt, channel::mpsc};
use gpui::{Context, Task, Window};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::path::PathBuf;

pub struct FileWatch {
    directory: PathBuf,
    _watcher: RecommendedWatcher,
    _task: Task<()>,
}

impl Browser {
    pub fn watch_current_file(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(directory) = self.current.as_ref().and_then(|path| path.parent()) else {
            self.file_watch = None;
            return;
        };
        if self
            .file_watch
            .as_ref()
            .is_some_and(|watch| watch.directory == directory)
        {
            return;
        }
        self.file_watch = None;
        let directory = directory.to_path_buf();
        let (sender, mut receiver) = mpsc::unbounded();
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
                            // Preserve paths and receipt time through the GUI queue.
                            // A neighboring notification must not claim or drop this one.
                            let _ = sender.unbounded_send(crate::source_event::Received {
                                start: received.start,
                                value: event,
                            });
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
                let task = cx.spawn_in(window, async move |this, cx| {
                    while let Some(event) = receiver.next().await {
                        if this
                            .update_in(cx, |this, window, cx| {
                                if this.current.as_ref().is_some_and(|path| {
                                    event.value.paths.contains(path)
                                        && paths::stamp(path) != this.stamp
                                }) {
                                    this.reload_started(event.start, window, cx);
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
                    _watcher: watcher,
                    _task: task,
                });
            }
            Err(error) => eprintln!("Cannot watch {}: {error}", directory.display()),
        }
    }
}
