//! Snapshot the whole saveAll set before any write. Disk checks and
//! serialization run outside the GPUI thread.
use super::{Action, EditorTab, RootView, mirror, protocol};
use crate::editor_file::{self, Revision, Save};
use gpui::Context;
use gpui_component::input::Rope;
use ropey::extra::esoterica::ropes_are_instances;
use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};

mod verify;

struct Buffer {
    failure: Option<String>,
    owner: String,
    path: String,
    published: bool,
    revision: u64,
    base: Revision,
    dirty: bool,
    text: Rope,
}

impl Buffer {
    fn matches(&self, tab: &EditorTab, cx: &gpui::App) -> bool {
        self.owner == tab.document_owner
            && self.path == tab.path
            && self.revision == tab.edit_revision
            && tab.base == Some(self.base)
            && self.dirty == tab.dirty
            && tab.eligible(cx)
            && ropes_are_instances(&self.text, tab.input.read(cx).text())
    }
}

type Writes = Vec<std::io::Result<Save>>;
pub(super) struct Batch {
    buffers: Vec<Buffer>,
    all: bool,
    skipped: Vec<String>,
    edits: Option<Vec<protocol::Edit>>,
    progress: Arc<AtomicUsize>,
    replacement: Option<protocol::Replacement>,
}

fn unopened(view: &RootView) -> impl Iterator<Item = &str> {
    let owners = &view.ed.owners;
    let waiting = owners.pending.iter().map(|p| &p.entry);
    let restored = owners
        .journal
        .books
        .iter()
        // Checkpoints mirror live tabs too. Those owners are already included
        // by all_documents and must not be counted as competing drafts.
        .filter(|(id, _)| {
            !owners.loaded.contains(*id)
                && view.ed.editor_tabs_session.as_ref() != Some(*id)
                && !view.ed.editor_tabs_stash.contains_key(*id)
        })
        .flat_map(|(_, sheet)| &sheet.tabs);
    waiting
        .chain(restored)
        .filter(|e| e.draft.is_some())
        .map(|e| e.path.as_str())
}

impl Batch {
    pub(super) fn capture(view: &RootView, action: Action, cx: &gpui::App) -> Option<Self> {
        let published = view.published_tabs();
        let mut batch = Self {
            buffers: Vec::new(),
            skipped: Vec::new(),
            all: matches!(action, Action::SaveAll),
            edits: None,
            progress: Default::default(),
            replacement: None,
        };
        let tabs = match &action {
            Action::View(_) => return None,
            Action::SaveAll => {
                batch.skipped.extend(unopened(view).map(str::to_owned));
                view.all_documents().filter(|t| t.dirty).collect::<Vec<_>>()
            }
            Action::Apply(target, _) | Action::Save(target) => {
                let tab = *published.get(target.uri.as_str())?;
                if tab.document_owner != target.owner || tab.edit_revision != target.version {
                    return None;
                }
                if let Action::Apply(_, edits) = action {
                    batch.edits = Some(edits);
                }
                vec![tab]
            }
        };
        for tab in tabs {
            if !tab.eligible(cx) {
                if !batch.all {
                    return None;
                }
                batch.skipped.push(tab.path.clone());
                continue;
            }
            batch.buffers.push(Buffer {
                failure: None,
                published: published
                    .get(tab.path.as_str())
                    .is_some_and(|other| other.document_owner == tab.document_owner),
                owner: tab.document_owner.clone(),
                path: tab.path.clone(),
                revision: tab.edit_revision,
                base: tab.base?,
                dirty: tab.dirty,
                text: tab.input.read(cx).text().clone(),
            });
        }
        Some(batch)
    }

    pub(super) fn writes(&self) -> bool {
        self.edits.is_none() && self.buffers.iter().any(|b| b.dirty)
    }
    pub(super) fn affected(&self) -> impl Iterator<Item = &str> {
        self.buffers
            .iter()
            .filter(|b| b.published)
            .map(|b| b.path.as_str())
    }

    pub(super) fn ready(&mut self, view: &RootView, cx: &gpui::App) -> bool {
        // Revalidate every owner before committing. Save All may proceed with
        // independent buffers even when one has changed during the disk check.
        self.current(view, cx) || self.all
    }

    pub(super) fn current(&mut self, view: &RootView, cx: &gpui::App) -> bool {
        if self.all {
            let dirty: HashMap<_, _> = view
                .all_documents()
                .filter(|t| t.dirty)
                .map(|t| (t.document_owner.as_str(), t))
                .collect();
            let published = view.published_tabs();
            let mut complete = self.skipped.is_empty()
                && unopened(view).next().is_none()
                && dirty.len() == self.buffers.len();
            for b in &mut self.buffers {
                let visible = published
                    .get(b.path.as_str())
                    .is_some_and(|t| t.document_owner == b.owner);
                if visible != b.published
                    || !dirty
                        .get(b.owner.as_str())
                        .is_some_and(|t| b.matches(t, cx))
                {
                    b.failure
                        .get_or_insert_with(|| "Buffer changed during save".into());
                    complete = false;
                }
            }
            return complete;
        }
        let b = &self.buffers[0];
        view.published_tabs()
            .get(b.path.as_str())
            .is_some_and(|t| b.matches(t, cx))
    }

    pub(super) fn start(&self, view: &mut RootView) {
        view.ed.writes.start(
            self.buffers.iter().map(|b| b.path.clone()).collect(),
            self.progress.clone(),
        );
    }

    pub(super) fn check(mut self) -> Result<Self, String> {
        self.verify_files()?;
        if let Some(edits) = self.edits.as_mut() {
            let text = self.buffers[0].text.to_string();
            let next =
                protocol::prepare(&text, std::mem::take(edits)).ok_or("Invalid extension edit")?;
            if next.text != text {
                self.replacement = Some(next);
            }
        }
        Ok(self)
    }

    pub(super) fn commit(mut self) -> (Self, Writes) {
        let mut results = Vec::new();
        for (i, b) in self.buffers.iter_mut().enumerate() {
            self.progress.store(i, Ordering::Relaxed);
            results.push(match b.failure.take() {
                Some(reason) => Err(std::io::Error::other(reason)),
                None => editor_file::save(b.path.as_ref(), &b.text.to_string(), Some(b.base)),
            });
        }
        (self, results)
    }

    pub(super) fn install(
        &self,
        view: &mut RootView,
        results: Writes,
        cx: &mut Context<RootView>,
    ) -> bool {
        let sender = view.ed.owners.sender.clone();
        let mut ok = results.len() == self.buffers.len();
        for (b, result) in self.buffers.iter().zip(results) {
            match result {
                Ok(Save::Saved(base)) => {
                    if let Some(tab) = view.document_mut(&b.owner) {
                        let unchanged = b.matches(tab, cx);
                        tab.base = Some(base);
                        if unchanged {
                            tab.dirty = false;
                            tab.publish_save(&sender);
                        }
                    }
                }
                other => {
                    ok = false;
                    view.push_syslog(
                        "error",
                        "editor",
                        &format!("Save failed for {}: {other:?}", b.path),
                    );
                }
            }
        }
        view.checkpoint(cx);
        ok
    }

    pub(super) fn apply(&mut self, view: &mut RootView, cx: &mut Context<RootView>) -> bool {
        let Some(next) = self.replacement.take() else {
            return true;
        };
        let owner = &self.buffers[0].owner;
        super::apply::replace(view, owner, next, cx)
    }
}
