//! Editor and layout ownership must move before another event can use the new selection.
use super::{model::RootView, session_stash::session_alive};
use crate::host_link::ShellEvent;
use gpui::Context;
use std::mem;

impl RootView {
    pub(super) fn sync_editor_owner(&mut self, cx: &mut Context<Self>) {
        let next = self
            .sessions
            .as_ref()
            .and_then(|s| s.active_session_id.clone());
        if next == self.ed.editor_tabs_session {
            return;
        }
        if self.ed.editor_tabs_session.is_some() {
            self.checkpoint(cx);
        }
        if let Some(old) = self.ed.editor_tabs_session.take() {
            if session_alive(&old, self.sessions.as_ref()) {
                self.queue_session_layout(old.clone(), serde_json::json!(self.layout));
                self.ed
                    .owners
                    .layouts
                    .insert(old.clone(), self.layout.clone());
                if let Some(url) = self.page_address.page.clone() {
                    self.browser_url_stash.insert(old.clone(), url);
                }
            }
            self.ed
                .owners
                .errors
                .insert(old.clone(), mem::take(&mut self.ed.editor_errors));
            self.ed.editor_tabs_stash.insert(
                old,
                (
                    mem::take(&mut self.ed.editor_tabs),
                    mem::take(&mut self.ed.editor_active),
                ),
            );
        }
        self.ed.pending_goto.clear();
        self.ed.pending_reload.clear();
        self.ed.reloads.generation += 1;
        self.ed.tab_drag = None;
        self.ed.editor_tab_menu = None;
        self.tree_synced_path = None;
        self.ed.editor_tabs_session = next.clone();
        if let Some(id) = next {
            let session = self
                .sessions
                .as_ref()
                .and_then(|s| s.sessions.iter().find(|s| s.id == id));
            let saved = self
                .ed
                .owners
                .layouts
                .remove(&id)
                .or_else(|| session.and_then(|s| s.layout.clone()));
            if !self.layout_booted {
                self.layout_booted = true;
                self.layout = crate::layout_store::select_startup_layout(
                    crate::layout_store::load_default_preset(),
                    saved,
                    Some(self.layout.clone()),
                );
            } else {
                self.layout = saved
                    .or_else(crate::layout_store::load_default_preset)
                    .unwrap_or_default();
            }
            self.remember_panel_origin();
            self.file_w_live = None;
            self.persist_active_session_layout();
            self.ed.editor_errors = self.ed.owners.errors.remove(&id).unwrap_or_default();
            if let Some((tabs, index)) = self.ed.editor_tabs_stash.remove(&id) {
                self.ed.editor_tabs = tabs;
                self.ed.editor_active = index;
                self.ed.tabs_reveal_active = true;
                self.ed.pending_reload.extend(
                    self.ed
                        .editor_tabs
                        .iter()
                        .filter(|t| !t.dirty)
                        .map(|t| t.path.clone()),
                );
            }
            if let Some(url) = self.browser_url_stash.get(&id).cloned() {
                self.restore_page(url);
            }
            self.restore_owned(&id);
            self.checkpoint(cx);
        }
        cx.notify();
    }

    pub(super) fn guard_removal(
        &mut self,
        id: &str,
        project: bool,
        cx: &mut Context<Self>,
    ) -> bool {
        self.checkpoint(cx);
        let Some(snap) = &self.sessions else {
            return false;
        };
        let dirty = snap
            .sessions
            .iter()
            .filter(|s| {
                if project {
                    s.project_id == id
                } else {
                    s.id == id
                }
            })
            .filter_map(|s| self.ed.owners.journal.books.get(&s.id))
            .flat_map(|book| book.tabs.iter())
            .find(|t| t.draft.is_some());
        let Some(entry) = dirty else { return true };
        let name = crate::file_names::basename_of(&entry.path);
        let message =
            format!("Save or discard changes to “{name}” before removing this session or project.");
        let _ = self
            .tx
            .try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                id: "delete-unsaved".into(),
                severity: "warning".into(),
                title: None,
                message,
                actions: vec![],
                duration_ms: None,
                sticky: true,
            }));
        false
    }
}
