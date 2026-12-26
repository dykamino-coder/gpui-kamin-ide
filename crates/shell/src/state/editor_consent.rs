//! Consent is scoped to the exact buffer versions shown by the warning.
use super::{model::RootView, session_stash::session_alive};
use crate::{
    host_link::ShellEvent,
    ui::modal::{Modal, ModalAction},
};
use gpui::{Context, EntityId};

impl RootView {
    pub(super) fn dirty_revisions(&self) -> Vec<(EntityId, u64)> {
        self.ed
            .editor_tabs
            .iter()
            .chain(
                self.ed
                    .editor_tabs_stash
                    .values()
                    .flat_map(|(tabs, _)| tabs),
            )
            .filter(|t| t.dirty)
            .map(|t| t.revision())
            .collect()
    }
    pub(super) fn discard_and_quit(&mut self, allowed: &[(EntityId, u64)], cx: &mut Context<Self>) {
        if self.dirty_revisions().iter().any(|r| !allowed.contains(r)) {
            self.request_quit(false, cx);
            return;
        }
        self.finish_editor_close(allowed);
        for (tabs, active) in self.ed.editor_tabs_stash.values_mut() {
            let mut paths = vec![];
            tabs.retain(|t| {
                if !allowed.contains(&t.revision()) {
                    return true;
                }
                paths.push(t.path.clone());
                false
            });
            *active = (*active).min(tabs.len().saturating_sub(1));
            if !paths.is_empty() {
                crate::editor_lsp::HostLsp::close(paths);
            }
        }
        self.save_and_quit(false, cx);
    }
    pub(super) fn allow_removal(&mut self, cx: &mut Context<Self>) -> bool {
        if !std::mem::take(&mut self.pending_quit) {
            return false;
        }
        if self.unsaved_files().is_empty() {
            return true;
        }
        self.request_quit(false, cx);
        false
    }
    pub(super) fn offer_orphan(&mut self) {
        if self.modal.is_some() {
            return;
        }
        let state = &mut self.ed.owners;
        let Some((id, sheet)) = state.journal.books.iter().find(|(id, s)| {
            !session_alive(id, self.sessions.as_ref())
                && !state.offered.contains(*id)
                && s.tabs.iter().any(|t| t.draft.is_some())
        }) else {
            return;
        };
        state.offered.insert(id.clone());
        let id = id.clone();
        let count = sheet.tabs.iter().filter(|t| t.draft.is_some()).count();
        if self.ed.editor_tabs_session.is_none() {
            self.ask_discard_orphan(id);
            return;
        }
        let body = format!(
            "Open {count} recovered file(s) here? Files already open will stay in recovery."
        );
        let _ = self.tx.try_send(ShellEvent::OpenModal(Modal {
            title: "Unsaved files from a removed session".into(),
            body: body.into(),
            confirm_label: "Open recovered files".into(),
            cancel_label: Some("Other options".into()),
            danger: false,
            prompt: None,
            placeholder: None,
            validate: None,
            action: ModalAction::RecoverOwner(id),
        }));
    }
    pub(super) fn ask_discard_orphan(&self, id: String) {
        let Some(sheet) = self.ed.owners.journal.books.get(&id) else {
            return;
        };
        let mut names = sheet
            .tabs
            .iter()
            .filter(|t| t.draft.is_some())
            .map(|t| crate::file_names::basename_of(&t.path));
        let Some(first) = names.next() else { return };
        let count = 1 + names.count();
        let body =
            format!("Discard {count} unsaved file(s) from a removed session, including “{first}”?");
        let _ = self.tx.try_send(ShellEvent::OpenModal(Modal {
            title: "Discard recovered edits permanently?".into(),
            body: body.into(),
            confirm_label: "Discard edits".into(),
            cancel_label: Some("Keep for later".into()),
            danger: true,
            prompt: None,
            placeholder: None,
            validate: None,
            action: ModalAction::DiscardOrphan(id, self.ed.owners.generation),
        }));
    }
    pub(super) fn discard_orphan(&mut self, id: String, generation: u64) {
        if !session_alive(&id, self.sessions.as_ref()) && generation == self.ed.owners.generation {
            self.ed.owners.journal.books.remove(&id);
            self.ed.owners.journal.write();
        } else {
            self.ed.owners.offered.remove(&id);
        }
        self.offer_orphan();
    }
    pub(super) fn recover_owner(&mut self, id: String, cx: &mut Context<Self>) {
        if session_alive(&id, self.sessions.as_ref()) {
            return;
        }
        let Some(owner) = self.ed.editor_tabs_session.clone() else {
            return;
        };
        let Some(mut sheet) = self.ed.owners.journal.books.remove(&id) else {
            return;
        };
        let mut keep = vec![];
        for entry in std::mem::take(&mut std::sync::Arc::make_mut(&mut sheet).tabs) {
            if entry.draft.is_none() {
                continue;
            }
            if self.ed.editor_tabs.iter().any(|t| t.path == entry.path)
                || self
                    .ed
                    .owners
                    .pending
                    .iter()
                    .any(|r| r.owner == owner && r.entry.path == entry.path)
            {
                keep.push(entry);
            } else {
                self.enqueue_open(owner.clone(), entry, None, true, true);
            }
        }
        if !keep.is_empty() {
            std::sync::Arc::make_mut(&mut sheet).tabs = keep;
            self.ed.owners.journal.books.insert(id.clone(), sheet);
        }
        self.checkpoint(cx);
        if self.ed.owners.journal.books.contains_key(&id) {
            self.ask_discard_orphan(id);
        } else {
            self.offer_orphan();
        }
        cx.notify();
    }

    pub(super) fn offer_recovery(&self, editors: Vec<(gpui::EntityId, u64)>) {
        if editors.is_empty() || self.modal.is_some() {
            return;
        }
        let count = editors.len();
        let body = format!(
            "Opened {count} recovered file(s) for review. The files on disk are unchanged."
        );
        let _ = self.tx.try_send(ShellEvent::OpenModal(Modal {
            title: "Recovered unsaved edits".into(),
            body: body.into(),
            confirm_label: "Discard recovered edits".into(),
            cancel_label: Some("Keep editing".into()),
            danger: true,
            prompt: None,
            placeholder: None,
            validate: None,
            action: ModalAction::DiscardEditorTabs(editors.into()),
        }));
    }
}
