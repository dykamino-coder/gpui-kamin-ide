//! Publish snapshots and acknowledge flushes in the same serial worker.
use super::*;
impl Journal {
    pub(super) fn connect(
        tx: smol::channel::Sender<ShellEvent>,
        path: std::path::PathBuf,
        lock: io::Result<fs::File>,
    ) -> Self {
        let mut result = Self::default();
        let lock = match lock {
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
            Err(e) if e.kind() == io::ErrorKind::InvalidData => warn(&tx, e),
            Err(e) => {
                warn(&tx, e);
                result.failed = true;
                return result;
            }
        }
        let mut migrated = !result.legacy.is_empty();
        let (writer, rx) = mpsc::channel();
        let elapsed = result.elapsed.clone();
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
                    let start = Instant::now();
                    let published = publish(&path, books, LIMIT);
                    elapsed.store(
                        start.elapsed().as_nanos().min(u64::MAX as u128) as u64,
                        Ordering::Relaxed,
                    );
                    match published {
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
                    let _ = reply.try_send(pending.as_ref().is_none_or(clean_exit));
                }
            }
        });
        result.writer = Some(writer);
        result
    }
}
