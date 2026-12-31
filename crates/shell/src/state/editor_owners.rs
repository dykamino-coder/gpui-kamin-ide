//! Ordered editor requests and durable state keyed by the session that issued them.
use super::{
    editor_journal::{DraftText, Entry, Journal, Sheet},
    editor_tab::EditorTab,
    model::RootView,
};
use crate::{editor_file::Document, host_link};
use gpui::Context;
use kamin_model::LayoutSnapshot;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

pub(super) struct Open {
    pub owner: String,
    pub ticket: u64,
    pub read_id: u64,
    pub entry: Entry,
    pub target: Option<(u32, u32)>,
    pub reply: Option<Result<Document, String>>,
    pub restore: bool,
    pub select: bool,
}
#[derive(Default)]
pub(super) struct Owners {
    #[cfg(test)]
    pub test_client: Option<Arc<kamin_ws::WsClient>>,
    pub journal: Journal,
    pub mirrors: super::extension_documents::Mirrors,
    pub sender: super::extension_documents::Outbox,
    /// Outer `None`: this connection was told nothing yet.
    pub focus: Option<Option<super::extension_documents::Focus>>,
    pub shown: super::extension_documents::Shown,
    pub painted: super::extension_documents::Painted,
    pub layouts: HashMap<String, LayoutSnapshot>,
    pub loaded: HashSet<String>,
    pub pending: Vec<Open>,
    pub serial: u64,
    pub announced: bool,
    pub offered: HashSet<String>,
    pub timer: bool,
    pub dirty_since_checkpoint: bool,
    pub changed: bool,
    pub generation: u64,
    pub errors: HashMap<String, HashMap<String, String>>,
    pub installer: Option<std::path::PathBuf>,
    pub launching: bool,
}

fn checkpoint_delay(last: std::time::Duration) -> std::time::Duration {
    use std::time::Duration;
    last.saturating_mul(10)
        .clamp(Duration::from_millis(250), Duration::from_secs(5))
}
impl Open {
    pub fn index(&self, tabs: &[EditorTab]) -> usize {
        tabs.iter()
            .position(|t| t.ticket > self.ticket)
            .unwrap_or(tabs.len())
    }
}
impl Owners {
    pub fn complete(&mut self, id: u64, result: Result<Document, String>) {
        if let Some(req) = self.pending.iter_mut().find(|r| r.read_id == id) {
            req.reply = Some(result);
        }
    }
    pub fn take(&mut self, owner: &str) -> Option<Open> {
        let (i, _) = self
            .pending
            .iter()
            .enumerate()
            .filter(|(_, r)| r.owner == owner && r.reply.is_some())
            .min_by_key(|(_, r)| !r.select)?;
        Some(self.pending.remove(i))
    }
    fn capture(&mut self, id: &str, tabs: &[EditorTab], index: usize, cx: &gpui::App) {
        let mut sheet = Sheet {
            active: tabs.get(index).map(|t| t.path.clone()),
            tabs: tabs
                .iter()
                .map(|t| Entry {
                    path: t.path.clone(),
                    pinned: t.pinned,
                    draft: t
                        .base
                        .filter(|_| t.dirty)
                        .map(|base| (base, DraftText(t.input.read(cx).text().clone()))),
                })
                .collect(),
        };
        for req in self.pending.iter().rev().filter(|r| r.owner == id) {
            if req.select {
                sheet.active = Some(req.entry.path.clone());
            }
            if !sheet.tabs.iter().any(|t| t.path == req.entry.path) {
                sheet.tabs.insert(req.index(tabs), req.entry.clone());
            }
        }
        self.journal.books.insert(id.into(), Arc::new(sheet));
    }
}

impl RootView {
    pub(super) fn checkpoint_if_changed(&mut self, cx: &gpui::App) {
        if self.ed.owners.changed {
            self.checkpoint(cx);
        }
    }

    pub(super) fn checkpoint(&mut self, cx: &gpui::App) {
        self.sync_documents(cx);
        let ed = &mut self.ed;
        if let Some(id) = &ed.editor_tabs_session {
            ed.owners.capture(id, &ed.editor_tabs, ed.editor_active, cx);
        }
        for (id, (tabs, i)) in &ed.editor_tabs_stash {
            ed.owners.capture(id, tabs, *i, cx);
        }
        ed.owners.changed = false;
        ed.owners.dirty_since_checkpoint = false;
        ed.owners.generation += 1;
        ed.owners.journal.write();
    }
    pub(super) fn schedule_checkpoint(&mut self, cx: &mut Context<Self>) {
        self.ed.owners.dirty_since_checkpoint = true;
        if self.ed.owners.timer {
            return;
        }
        self.ed.owners.timer = true;
        let delay = checkpoint_delay(self.ed.owners.journal.last_write());
        cx.spawn(async move |this, cx| {
            // The executor's own timer: one from smol wakes the task on its thread, and
            // the test scheduler aborts the process when that happens after a test.
            cx.background_executor().timer(delay).await;
            let _ = this.update(cx, |this, cx| {
                this.ed.owners.timer = false;
                if this.ed.owners.dirty_since_checkpoint {
                    this.checkpoint(cx);
                }
            });
        })
        .detach();
    }
    pub(super) fn open_owned(&mut self, path: String, target: Option<(u32, u32)>) {
        let owner = self.ed.editor_tabs_session.clone().unwrap_or_default();
        self.enqueue_open(
            owner,
            Entry {
                path,
                ..Default::default()
            },
            target,
            false,
            true,
        );
        self.ed.owners.changed = true;
    }
    pub(super) fn enqueue_open(
        &mut self,
        owner: String,
        mut entry: Entry,
        target: Option<(u32, u32)>,
        restore: bool,
        select: bool,
    ) {
        // Saved tabs come back as they were, each with its own draft.
        if !restore && let Some(known) = self.ed.known_name(&owner, &entry.path) {
            entry.path = known;
        }
        let state = &mut self.ed.owners;
        if select {
            for other in state.pending.iter_mut().filter(|r| r.owner == owner) {
                other.select = false;
            }
        }
        if let Some(req) = state
            .pending
            .iter_mut()
            .find(|r| r.owner == owner && r.entry.path == entry.path)
        {
            req.target = target;
            req.select |= select;
            return;
        }
        state.serial += 1;
        let ticket = state.serial;
        let reply = if let Some((base, text)) = &entry.draft {
            Some(Ok(Document {
                text: text.0.to_string(),
                base: Some(*base),
                real: None,
            }))
        } else {
            host_link::request_read_file(self.tx.clone(), entry.path.clone(), ticket);
            None
        };
        state.pending.push(Open {
            owner,
            ticket,
            read_id: ticket,
            entry,
            target,
            reply,
            restore,
            select,
        });
    }

    pub(super) fn restore_owned(&mut self, id: &str) {
        // A launch request can arrive before the first snapshot. Restore the
        // draft first, then merge the click without replacing it with disk text.
        let pending = &mut self.ed.owners.pending;
        let early: Vec<_> = pending.extract_if(.., |r| r.owner.is_empty()).collect();
        self.restore_once(id);
        for request in early {
            self.enqueue_open(id.into(), request.entry, request.target, false, true);
        }
    }

    fn restore_once(&mut self, id: &str) {
        if !self.ed.owners.loaded.insert(id.into()) {
            return;
        }
        let journal = &mut self.ed.owners.journal;
        let mut tabs = std::mem::take(&mut journal.legacy)
            .into_iter()
            .map(|path| Entry {
                path,
                ..Default::default()
            })
            .collect::<Vec<_>>();
        let mut active = tabs.last().map(|e| e.path.clone());
        if let Some(book) = journal.books.get(id) {
            tabs = book.tabs.clone();
            active = book.active.clone();
        }
        for entry in tabs {
            let select = Some(&entry.path) == active.as_ref();
            self.enqueue_open(id.into(), entry, None, true, select);
        }
    }
}

#[cfg(test)]
mod tests;
