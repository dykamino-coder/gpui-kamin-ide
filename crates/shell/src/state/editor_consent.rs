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
        if self.ed.writes.delay_quit(false, cx) {
            return;
        }
        if self.dirty_revisions().iter().any(|r| !allowed.contains(r)) {
            self.request_quit(false, cx);
            return;
        }
        // Keep the tab metadata in the final snapshot. If quitting fails,
        // invalidate the discarded input until the file has been read again.
        let ed = &mut self.ed;
        let discard = |tab: &mut super::editor_tab::EditorTab| {
            if !allowed.contains(&tab.revision()) {
                return false;
            }
            tab.dirty = false;
            tab.base = None;
            true
        };
        let error = "Could not reload the file after discarding edits.";
        for tab in &mut ed.editor_tabs {
            if discard(tab) {
                ed.editor_errors.insert(tab.path.clone(), error.into());
                ed.pending_reload.push(tab.path.clone());
            }
        }
        for (id, (tabs, _)) in &mut ed.editor_tabs_stash {
            for tab in tabs {
                if discard(tab) {
                    ed.owners
                        .errors
                        .entry(id.clone())
                        .or_default()
                        .insert(tab.path.clone(), error.into());
                }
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
    pub(super) fn announce_recovery(&mut self) {
        let Some(sessions) = &self.sessions else {
            return;
        };
        let state = &mut self.ed.owners;
        if state.announced || state.journal.unavailable() {
            return;
        }
        state.announced = true;
        let names = sessions
            .sessions
            .iter()
            .filter_map(|session| state.journal.books.get(&session.id))
            .flat_map(|book| &book.tabs)
            .filter(|entry| entry.draft.is_some())
            .map(|entry| crate::file_names::basename_of(&entry.path))
            .collect::<Vec<_>>();
        if let Some(message) = restored_message(&names) {
            let _ = self
                .tx
                .try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                    id: "restored-editors".into(),
                    severity: "info".into(),
                    title: None,
                    message,
                    actions: Vec::new(),
                    duration_ms: None,
                    sticky: false,
                }));
        }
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
        let Some(files) = orphan_files(sheet) else {
            return;
        };
        if self.ed.editor_tabs_session.is_none() {
            self.ask_discard_orphan(id);
            return;
        }
        let body = format!(
            "This removed session has unsaved edits in {files}. Open them here? Files already open will stay in recovery."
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
        let Some(files) = orphan_files(sheet) else {
            return;
        };
        let body =
            format!("The removed session has unsaved edits in {files}. Discard these edits?");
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
}

fn restored_message(names: &[impl std::fmt::Display]) -> Option<String> {
    let files = match names {
        [] => return None,
        [one] => one.to_string(),
        [one, two] => format!("{one} and {two}"),
        [one, rest @ ..] => format!("{one} and {} more files", rest.len()),
    };
    Some(format!("Restored unsaved edits in {files}."))
}

fn orphan_files(sheet: &super::editor_journal::Sheet) -> Option<String> {
    let mut names = sheet
        .tabs
        .iter()
        .filter(|entry| entry.draft.is_some())
        .map(|entry| crate::file_names::basename_of(&entry.path));
    let first = names.next()?;
    Some(match 1 + names.count() {
        1 => format!("1 file, “{first}”"),
        n => format!("{n} files, including “{first}”"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn live_review_notice_has_singular_and_summary() {
        assert_eq!(
            restored_message(&["a2.txt"]).unwrap(),
            "Restored unsaved edits in a2.txt."
        );
        assert_eq!(
            restored_message(&["a2.txt", "b2.txt", "c2.txt"]).unwrap(),
            "Restored unsaved edits in a2.txt and 2 more files."
        );
    }
}
