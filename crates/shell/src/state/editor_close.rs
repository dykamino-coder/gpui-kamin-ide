//! Закрытие одной вкладки и групповые команды используют одну проверку правок.

use super::{editor_tab::EditorTab, model::RootView};
use crate::host_link::ShellEvent;
use crate::ui::modal::{Modal, ModalAction};

pub(super) fn close_request(
    tabs: &[EditorTab],
    selected: impl Fn(usize) -> bool,
) -> (Vec<(gpui::EntityId, u64)>, Option<String>) {
    let mut closing = Vec::new();
    let mut dirty = Vec::new();
    for (index, tab) in tabs.iter().enumerate() {
        if selected(index) {
            closing.push(tab.revision());
            if tab.dirty {
                dirty.push(tab.path.as_str());
            }
        }
    }
    if dirty.is_empty() {
        return (closing, None);
    }
    let first = crate::file_names::basename_of(dirty[0]);
    let body = match dirty.len() {
        1 => format!("Close “{first}” without saving your changes?"),
        count => {
            format!("Close {count} unsaved files, including “{first}”, and discard their changes?")
        }
    };
    (closing, Some(body))
}

impl RootView {
    pub(super) fn request_editor_close(&mut self, selected: impl Fn(usize) -> bool) {
        if self.modal.is_some() {
            return;
        }
        let (closing, body) = close_request(&self.ed.editor_tabs, selected);
        if self.ed.writes.busy {
            self.ed.writes.pending.push_back(Box::new(move |view, _| {
                let tabs = &view.ed.editor_tabs;
                let (selected, body) =
                    close_request(tabs, |i| closing.contains(&tabs[i].revision()));
                view.confirm_close(selected, body);
            }));
            return;
        }
        self.confirm_close(closing, body);
    }

    fn confirm_close(&mut self, closing: Vec<(gpui::EntityId, u64)>, body: Option<String>) {
        let Some(body) = body else {
            self.finish_editor_close(&closing);
            return;
        };
        let _ = self.tx.try_send(ShellEvent::OpenModal(Modal {
            title: "Discard unsaved changes?".into(),
            body: body.into(),
            confirm_label: "Discard changes".into(),
            cancel_label: Some("Keep editing".into()),
            danger: true,
            prompt: None,
            placeholder: None,
            validate: None,
            action: ModalAction::DiscardEditorTabs(closing.into()),
        }));
    }

    pub(super) fn finish_editor_close(&mut self, closing: &[(gpui::EntityId, u64)]) {
        // Вкладки могли поменять порядок, сессию или содержимое после показа диалога.
        if self.ed.writes.busy {
            let closing = closing.to_vec();
            self.ed
                .writes
                .pending
                .push_back(Box::new(move |view, _| view.finish_editor_close(&closing)));
            return;
        }
        let ed = &mut self.ed;
        let mut removed = false;
        let suppress = &mut ed.reload_suppress;
        ed.editor_active = retain_tabs(&mut ed.editor_tabs, ed.editor_active, |tab| {
            if !closing.contains(&tab.revision()) {
                return true;
            }
            suppress.remove(&tab.input.entity_id());
            removed = true;
            false
        });
        if removed {
            ed.tabs_reveal_active = true;
            ed.editor_tab_menu = None;
            self.ed.owners.changed = true;
        }
    }
}

/// Сохраняем активную вкладку. При её закрытии выбираем соседа справа,
/// а если справа никого нет — последнюю оставшуюся вкладку.
fn retain_tabs<T>(tabs: &mut Vec<T>, active: usize, mut keep: impl FnMut(&T) -> bool) -> usize {
    let mut before = 0;
    let mut index = 0;
    tabs.retain(|tab| {
        let stays = keep(tab);
        if index < active && stays {
            before += 1;
        }
        index += 1;
        stays
    });
    before.min(tabs.len().saturating_sub(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn active_tab_follows_the_file_or_its_surviving_neighbour() {
        for (removed, expected) in [
            ("a", Some('c')),
            ("d", Some('c')),
            ("ac", Some('d')),
            ("cd", Some('b')),
            ("abd", Some('c')),
            ("abcd", None),
        ] {
            let mut tabs = vec!['a', 'b', 'c', 'd'];
            let active = retain_tabs(&mut tabs, 2, |tab| !removed.contains(*tab));
            assert_eq!(tabs.get(active).copied(), expected);
        }
    }
}
