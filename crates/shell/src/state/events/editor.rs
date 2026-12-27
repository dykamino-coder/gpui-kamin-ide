//! Редактор: вкладки, сохранение, диагностика, quick-open
//! и файловые операции (удаление в корзину, перечитывание изменённых).
//!
//! Кого сюда зовут — решает `state/events/dispatch.rs`; связку
//! «вариант события → модуль» проверяет `scripts/check_event_routing.py`.

use crate::events::CzEvent;
use crate::events::EdEvent;
use crate::events::TreeEvent;
use crate::file_names::norm_path;
use crate::host_link::{self, ShellEvent};
use crate::state::fs_ops::report_failure;
use crate::ui::modal::{Modal, ModalAction};
use gpui::Context;

use crate::root::RootView;

impl RootView {
    /// Редактор: вкладки, сохранение, диагностика, quick-open.
    pub(crate) fn apply_editor(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        match event {
            ShellEvent::Ed(EdEvent::Document {
                generation,
                id,
                action,
            }) => {
                self.extension_request(generation, id, *action, cx);
            }
            ShellEvent::OpenDevtools(view_id) => {
                crate::web::open_devtools(&view_id);
            }
            ShellEvent::Cz(CzEvent::DiagSnapshot(v)) => {
                self.diags.clear();
                if let Some(arr) = v.as_array() {
                    for e in arr {
                        self.apply_diag_set(e);
                    }
                }
            }
            ShellEvent::Cz(CzEvent::DiagSet(v)) => self.apply_diag_set(&v),
            ShellEvent::OpenToolTabMenu(slot, id, x, y) => {
                // Каждое открытие начинается со свёрнутого сабменю
                // (`ActivityContextMenu.tsx:65`); клик-мимо гасил только само
                // меню, и следующий RMB показывал сабменю у старого якоря
                self.tool_menu_sub = false;
                self.tool_tab_menu = Some((slot, id, x, y));
            }
            ShellEvent::Ed(EdEvent::OpenInTerminal(dir)) => {
                // Терминал-тул в mainBottom + новый шелл в каталоге узла
                use crate::activity::PanelSlot;
                self.activity.pin(PanelSlot::MainBottom, "terminal");
                self.activity.set_active(PanelSlot::MainBottom, "terminal");
                self.save_activity();
                if let Some(profile) = crate::term::profiles().first() {
                    self.spawn_shell_in(profile, Some(dir));
                } else {
                    self.term.pending_cwd = Some(dir);
                }
            }
            ShellEvent::OpenModal(modal) => {
                // Настройка «удалять без подтверждения» гасит РОВНО две
                // модалки — сессии и проекта. Развилка одна и здесь, а не в
                // местах открытия: их четыре (пилюля сессии, пилюля группы,
                // RMB по строке проекта, контекст-меню сессии), и все живут в
                // `ui/`, которому про `state/` знать нельзя (ARCHITECTURE.md) —
                // пронести туда значение префа было бы нечем.
                if self.cz.app_prefs.is_some_and(|(_, skip)| skip)
                    && matches!(
                        modal.action,
                        ModalAction::DeleteSession(_) | ModalAction::DeleteProject(_)
                    )
                {
                    self.run_modal_action(modal, None, cx);
                    return;
                }
                // Запоминаем, кто был в фокусе, и просим автофокус Confirm
                self.modal_focus_return = crate::ui::focus_ring::focused_id();
                self.modal_autofocus_pending = true;
                self.modal = Some(modal);
                self.modal_at = Some(std::time::Instant::now());
            }
            ShellEvent::OpenToolPicker(slot, x, y, up) => {
                let open = self.toggles_picker(slot);
                self.tool_picker = open.then_some((slot, x, y, up));
            }
            ShellEvent::OpenFilePanelMenu(x, y) => {
                let open = self.toggles_open("file_panel_menu");
                self.file_panel_menu = open.then_some((x, y));
            }
            ShellEvent::Cz(CzEvent::OpenCustomizePanel(id)) => {
                if !self.cz.customize_open {
                    let _ = self.tx.try_send(ShellEvent::Cz(CzEvent::ToggleCustomize));
                }
                let _ = self
                    .tx
                    .try_send(ShellEvent::Cz(CzEvent::SetCustomizePanel(id)));
            }
            ShellEvent::Ed(EdEvent::CloseEditorTab(i)) => {
                self.request_editor_close(|index| index == i)
            }
            ShellEvent::Ed(EdEvent::SelectEditorTab(i)) => {
                if i < self.ed.editor_tabs.len() {
                    self.ed.editor_active = i;
                    for request in &mut self.ed.owners.pending {
                        if Some(&request.owner) == self.ed.editor_tabs_session.as_ref() {
                            request.select = false;
                        }
                    }
                    self.ed.owners.changed = true;
                    self.ed.tabs_reveal_active = true;
                }
            }
            ShellEvent::Ed(EdEvent::CloseOtherEditorTabs(i)) => {
                if i < self.ed.editor_tabs.len() {
                    self.request_editor_close(|index| index != i);
                }
            }
            ShellEvent::Ed(EdEvent::CloseEditorTabsRight(i)) => {
                self.request_editor_close(|index| index > i);
            }
            ShellEvent::Ed(EdEvent::CloseAllEditorTabs) => self.request_editor_close(|_| true),
            ShellEvent::Ed(EdEvent::OpenEditorTabMenu(index, path, x, y)) => {
                let pinned = self.ed.editor_tabs.get(index).is_some_and(|t| t.pinned);
                self.ed.editor_tab_menu = Some(crate::ui::editor_tabs::EditorTabMenu {
                    index,
                    path,
                    x,
                    y,
                    pinned,
                });
            }
            ShellEvent::Ed(EdEvent::TogglePinEditorTab(i)) => {
                if let Some(tab) = self.ed.editor_tabs.get_mut(i) {
                    tab.pinned = !tab.pinned;
                    self.sort_tabs_pinned_first();
                    self.ed.owners.changed = true;
                }
            }
            ShellEvent::Ed(EdEvent::CloseEditorTabMenu) => self.ed.editor_tab_menu = None,
            ShellEvent::OpenSaveLayoutPrompt => {
                self.layout_popover = false;
                self.modal = Some(Modal {
                    title: "Save layout".into(),
                    body: "".into(),
                    confirm_label: "OK".into(),
                    danger: false,
                    prompt: Some(String::new()),
                    placeholder: Some("Layout name".into()),
                    validate: None,
                    cancel_label: None,
                    action: ModalAction::SaveLayoutPreset,
                });
            }
            ShellEvent::ToggleQuickOpen => {
                self.sov.quickopen_open = !self.sov.quickopen_open;
                if self.sov.quickopen_open {
                    host_link::request_find_file(self.tx.clone(), String::new(), self.sov.qo_gen);
                } else {
                    self.sov.quickopen_input = None;
                    self.sov.quickopen_sub = None;
                    self.sov.quickopen_results.clear();
                }
            }
            ShellEvent::CloseQuickOpen => {
                self.sov.quickopen_open = false;
                self.sov.quickopen_input = None;
                self.sov.quickopen_sub = None;
                self.sov.quickopen_results.clear();
            }
            ShellEvent::QuickOpenResults(g, hits) if self.sov.qo_gen == g => {
                self.sov.quickopen_results = hits;
            }
            ShellEvent::Ed(EdEvent::EditorFind) => self.probe_editor_find = true,
            ShellEvent::Ed(EdEvent::FsDelete(path)) => {
                if !self.allow_file_removal(&path) {
                    return;
                }
                let tx = self.tx.clone();
                let project = self.undo_project();
                std::thread::spawn(move || {
                    match trash::delete(&path) {
                        Ok(()) => {
                            crate::file_undo::record(
                                &tx,
                                project.as_deref(),
                                crate::host_link::FsUndo::Delete(path),
                            );
                        }
                        Err(e) => report_failure(&tx, "delete", &path, &e.to_string()),
                    }
                    let _ = tx.try_send(ShellEvent::Tree(TreeEvent::RefreshTree));
                });
            }
            ShellEvent::Ed(EdEvent::PathMoved(from, to)) => self.relink_editors(&from, &to, cx),
            ShellEvent::Ed(EdEvent::FilesChanged(paths)) => {
                let clean = self.ed.editor_tabs.iter().filter(|tab| !tab.dirty);
                queue_file_reloads(
                    paths,
                    clean.map(|tab| tab.path.as_str()),
                    &mut self.ed.pending_reload,
                );
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}

fn queue_file_reloads<'a>(
    changes: Vec<String>,
    clean_tabs: impl Iterator<Item = &'a str>,
    pending: &mut Vec<String>,
) {
    let changed: std::collections::HashSet<_> = changes.iter().map(|p| norm_path(p)).collect();
    for tab in clean_tabs {
        if changed.contains(&norm_path(tab)) && !pending.iter().any(|path| path == tab) {
            pending.push(tab.to_owned());
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn file_changes_queue_each_matching_tab_only_once() {
        let mut pending = vec!["D:/src/already.rs".to_owned()];
        let changes = [
            r"d:\src\ALREADY.rs",
            "d:/other.rs",
            r"d:\src\.\ФАЙЛ.rs",
            "D:/SRC/файл.rs",
        ];
        super::queue_file_reloads(
            changes.map(str::to_owned).into(),
            ["D:/src/already.rs", "D:/src/файл.rs", "D:/unrelated.rs"].into_iter(),
            &mut pending,
        );
        assert_eq!(pending, ["D:/src/already.rs", "D:/src/файл.rs"]);
    }

    #[test]
    fn file_guard_reload_uses_the_tab_spelling() {
        let mut pending = Vec::new();
        super::queue_file_reloads(vec!["A.txt".into()], ["a.txt"].into_iter(), &mut pending);
        assert_eq!(pending, ["a.txt"]);
    }
}
