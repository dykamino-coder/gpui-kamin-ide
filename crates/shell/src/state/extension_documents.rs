//! Node requests are only authoritative while the same connection, tab,
//! published revision and disk baseline still exist.
mod mirror;
mod outbox;
mod protocol;
use super::{editor_tab::EditorTab, model::RootView};
use crate::{editor_file, host_link};
use gpui::Context;
pub(crate) use mirror::{Mirrors, owner};
pub(crate) use outbox::Outbox;
pub(crate) use protocol::Action;

fn current(tab: &EditorTab, cx: &gpui::App) -> bool {
    tab.writable(cx) && editor_file::read(&tab.path).is_ok_and(|doc| doc.base == tab.base)
}

impl RootView {
    fn all_documents(&self) -> impl Iterator<Item = &EditorTab> {
        self.ed.editor_tabs.iter().chain(
            self.ed
                .editor_tabs_stash
                .values()
                .flat_map(|(tabs, _)| tabs),
        )
    }
    fn document_mut(&mut self, id: &str) -> Option<&mut EditorTab> {
        self.ed
            .editor_tabs
            .iter_mut()
            .chain(
                self.ed
                    .editor_tabs_stash
                    .values_mut()
                    .flat_map(|(tabs, _)| tabs),
            )
            .find(|t| t.document_owner == id)
    }

    pub(super) fn extension_request(
        &mut self,
        generation: u64,
        id: u64,
        action: Action,
        cx: &mut Context<Self>,
    ) {
        let Some((_, client)) = host_link::current_link().filter(|(g, _)| *g == generation) else {
            return;
        };
        let require_save = match &action {
            Action::SaveAll => true,
            Action::Save(target) => self
                .published_tabs()
                .get(target.uri.as_str())
                .is_some_and(|tab| tab.dirty),
            Action::Apply(..) => false,
        };
        let affected = match &action {
            Action::Apply(target, _) | Action::Save(target) => vec![target.uri.clone()],
            Action::SaveAll => self
                .published_tabs()
                .into_iter()
                .filter(|(_, tab)| tab.dirty)
                .map(|(uri, _)| uri.to_owned())
                .collect(),
        };
        if !self.perform_document_action(action, cx) {
            client.respond(id, Ok(false.into()));
            return;
        }
        // A no-op still has a current stamp. It needs no new change event.
        let tabs = self.published_tabs();
        let expected = affected
            .into_iter()
            .map(|uri| {
                let stamp = tabs.get(uri.as_str())?.stamp(cx);
                Some((uri, stamp))
            })
            .collect::<Option<Vec<_>>>();
        let Some(expected) = expected else {
            client.respond(id, Ok(false.into()));
            return;
        };
        self.ed
            .owners
            .sender
            .reply(&client, id, expected, require_save);
    }

    pub(super) fn perform_document_action(
        &mut self,
        action: Action,
        cx: &mut Context<Self>,
    ) -> bool {
        if self.modal.is_some() || self.pending_quit || self.saving_for_quit.is_some() {
            return false;
        }
        let (target, edits) = match action {
            Action::SaveAll => return self.save_all_documents(cx),
            Action::Save(target) => (target, None),
            Action::Apply(target, edits) => (target, Some(edits)),
        };
        let Some(tab) = self.published_tabs().get(target.uri.as_str()).copied() else {
            return false;
        };
        if tab.document_owner != target.owner
            || tab.edit_revision != target.version
            || !current(tab, cx)
        {
            return false;
        }
        if let Some(edits) = edits {
            let input = tab.input.clone();
            let state = input.read(cx);
            let text = state.text().to_string();
            let range = state.selected_range();
            let backwards = state.cursor() == range.start;
            let offset = state.scroll_offset();
            let Some((next, selection)) = protocol::apply_selected(&text, edits, range) else {
                return false;
            };
            if next == text {
                return true;
            }
            let Some(handle) = cx
                .windows()
                .into_iter()
                .find(|h| h.downcast::<gpui_component::Root>().is_some())
            else {
                return false;
            };
            if handle
                .update(cx, |_, window, cx| {
                    input.update(cx, |state, cx| {
                        state.replace_all(next, window, cx);
                        let selection = if backwards {
                            selection.end..selection.start
                        } else {
                            selection
                        };
                        state.set_selected_range(selection, cx);
                        state.set_scroll_offset(offset, cx);
                    })
                })
                .is_err()
            {
                return false;
            }
            // Account for the edit synchronously so the reply follows this
            // exact version, even if another request arrives in the same turn.
            self.record_editor_change(input.entity_id(), false, true, cx);
            true
        } else {
            !tab.dirty || self.save_owners(vec![target.owner], cx)
        }
    }

    pub(super) fn record_editor_change(
        &mut self,
        id: gpui::EntityId,
        reload: bool,
        extension: bool,
        cx: &mut Context<Self>,
    ) {
        let ed = &mut self.ed;
        let others = ed.editor_tabs_stash.values_mut().flat_map(|(tabs, _)| tabs);
        let Some(tab) = ed
            .editor_tabs
            .iter_mut()
            .chain(others)
            .find(|tab| tab.input.entity_id() == id)
        else {
            return;
        };
        // Multiple replace_all calls can queue Change events in one update.
        // Each callback sees the latest text, so all matching echoes must be
        // ignored until a different edit or a reload retires the snapshot.
        if extension {
            tab.reported_edit = Some(tab.input.read(cx).text().clone());
        } else if !reload
            && tab
                .reported_edit
                .as_ref()
                .is_some_and(|reported| reported == tab.input.read(cx).text())
        {
            return;
        } else {
            tab.reported_edit = None;
        }
        tab.minimap_stale = true;
        tab.edit_revision += 1;
        if !reload {
            tab.dirty = true;
            self.schedule_checkpoint(cx);
        }
        self.sync_documents(cx);
        cx.notify();
    }

    fn save_all_documents(&mut self, cx: &mut Context<Self>) -> bool {
        let state = &self.ed.owners;
        if state.pending.iter().any(|p| p.entry.draft.is_some())
            || state.journal.books.iter().any(|(id, sheet)| {
                !state.loaded.contains(id) && sheet.tabs.iter().any(|e| e.draft.is_some())
            })
        {
            return false;
        }
        let mut paths = std::collections::HashSet::new();
        let mut owners = Vec::new();
        for tab in self.all_documents().filter(|t| t.dirty) {
            let Ok(path) = std::fs::canonicalize(&tab.path) else {
                return false;
            };
            if !paths.insert(path) || !current(tab, cx) {
                return false;
            }
            owners.push(tab.document_owner.clone());
        }
        self.save_owners(owners, cx)
    }

    fn save_owners(&mut self, owners: Vec<String>, cx: &mut Context<Self>) -> bool {
        if owners.is_empty() {
            return true;
        }
        let sender = self.ed.owners.sender.clone();
        let success = owners.into_iter().all(|owner| {
            self.document_mut(&owner).is_some_and(|tab| {
                matches!(
                    tab.commit_document(tab.base, &sender, cx),
                    Ok(editor_file::Save::Saved(_))
                )
            })
        });
        // A later write can fail after an earlier one committed.
        self.checkpoint(cx);
        cx.notify();
        success
    }
}
