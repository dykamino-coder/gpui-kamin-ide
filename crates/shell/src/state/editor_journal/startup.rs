//! Retry a contended lock off the UI thread and reconcile edits made meanwhile.
use super::*;
use crate::{file_names::same_path, state::model::RootView};
use gpui::Context;
impl Journal {
    pub(crate) fn start(tx: smol::channel::Sender<ShellEvent>, cx: &mut Context<RootView>) -> Self {
        let path = crate::host_link::data_dirs().0.join("editors-v1.json");
        match storage::try_acquire(&path) {
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {}
            lock => return Self::connect(tx, path, lock),
        }
        cx.spawn(async move |this, cx| {
            let journal = smol::unblock(move || {
                let lock = acquire(&path);
                Self::connect(tx, path, lock)
            })
            .await;
            if !journal.failed {
                let _ = this.update(cx, |this, cx| this.resume_journal(journal, cx));
            }
        })
        .detach();
        Self {
            failed: true,
            ..Default::default()
        }
    }
}
impl RootView {
    pub(in crate::state) fn resume_journal(&mut self, mut disk: Journal, cx: &mut Context<Self>) {
        self.checkpoint(cx);
        let current = std::mem::take(&mut self.ed.owners.journal.books);
        let mut conflicts = vec![];
        for (id, book) in current {
            let mut restore = disk
                .books
                .remove(&id)
                .map(|s| (*s).clone())
                .unwrap_or_default();
            if Some(&id) == self.ed.editor_tabs_session.as_ref() {
                for path in std::mem::take(&mut disk.legacy) {
                    restore.tabs.push(Entry {
                        path,
                        ..Default::default()
                    });
                }
            }
            for entry in restore.tabs {
                if book.tabs.iter().any(|t| same_path(&t.path, &entry.path)) {
                    if entry.draft.is_some() {
                        conflicts.push(entry);
                    }
                    continue;
                }
                let select = book.tabs.is_empty() && restore.active.as_ref() == Some(&entry.path);
                self.enqueue_open(id.clone(), entry, None, true, select);
            }
            disk.books.insert(id, book);
        }
        for entry in conflicts {
            let id = (1u64..)
                .map(|n| format!("recovery-conflict-{n}"))
                .find(|id| !disk.books.contains_key(id) && !self.ed.owners.loaded.contains(id))
                .unwrap();
            disk.books.insert(
                id,
                Arc::new(Sheet {
                    tabs: vec![entry],
                    active: None,
                }),
            );
        }
        self.ed.owners.journal = disk;
        self.checkpoint(cx);
        self.announce_recovery();
        self.offer_orphan();
        cx.notify();
    }
}
