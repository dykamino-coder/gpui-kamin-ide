//! Snapshot the whole saveAll set before any write. Disk checks and
//! serialization run outside the GPUI thread.
use super::{Action, EditorTab, RootView, mirror, protocol};
use crate::editor_file::{self, Revision, Save};
use gpui::Context;
use gpui_component::input::Rope;
use ropey::extra::esoterica::ropes_are_instances;
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};

struct Buffer {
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
    edits: Option<Vec<protocol::Edit>>,
    progress: Arc<AtomicUsize>,
    replacement: Option<protocol::Replacement>,
}

fn loaded(view: &RootView) -> bool {
    let state = &view.ed.owners;
    !state.pending.iter().any(|p| p.entry.draft.is_some())
        && !state.journal.books.iter().any(|(id, sheet)| {
            !state.loaded.contains(id) && sheet.tabs.iter().any(|e| e.draft.is_some())
        })
}

impl Batch {
    pub(super) fn capture(view: &RootView, action: Action, cx: &gpui::App) -> Option<Self> {
        let published = view.published_tabs();
        let mut batch = Self {
            buffers: Vec::new(),
            all: matches!(action, Action::SaveAll),
            edits: None,
            progress: Default::default(),
            replacement: None,
        };
        let tabs = match &action {
            Action::SaveAll => {
                if !loaded(view) {
                    return None;
                }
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
                return None;
            }
            batch.buffers.push(Buffer {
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

    pub(super) fn current(&self, view: &RootView, cx: &gpui::App) -> bool {
        if self.all {
            let dirty: HashMap<_, _> = view
                .all_documents()
                .filter(|t| t.dirty)
                .map(|t| (t.document_owner.as_str(), t))
                .collect();
            let published = view.published_tabs();
            return loaded(view)
                && dirty.len() == self.buffers.len()
                && self.buffers.iter().all(|b| {
                    let visible = published
                        .get(b.path.as_str())
                        .is_some_and(|t| t.document_owner == b.owner);
                    visible == b.published
                        && dirty
                            .get(b.owner.as_str())
                            .is_some_and(|t| b.matches(t, cx))
                });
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
        let mut paths = HashSet::new();
        for (i, b) in self.buffers.iter().enumerate() {
            self.progress.store(i, Ordering::Relaxed);
            let path = &b.path;
            let failure = |err: std::io::Error| format!("Cannot verify {path}: {err}");
            if self.all && !paths.insert(std::fs::canonicalize(path).map_err(failure)?) {
                return Err(format!("Multiple unsaved buffers for {path}"));
            }
            if !mirror::disk_writable(path) {
                return Err(format!("Cannot write {path}"));
            }
            if editor_file::read(path).map_err(failure)?.base != Some(b.base) {
                return Err(format!("File changed on disk: {path}"));
            }
        }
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

    pub(super) fn commit(self) -> (Self, Writes) {
        let mut results = Vec::new();
        if self.writes() {
            for (i, b) in self.buffers.iter().enumerate() {
                self.progress.store(i, Ordering::Relaxed);
                let result = editor_file::save(b.path.as_ref(), &b.text.to_string(), Some(b.base));
                let ok = matches!(result, Ok(Save::Saved(_)));
                results.push(result);
                if !ok {
                    break;
                }
            }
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
