//! Поля `RootView`, вынесенные группой `ed`

use crate::state::drag::TabDrag;
use crate::state::editor_tab::EditorTab;
use crate::ui::modal::{Modal, ModalAction};

#[derive(Default)]
pub struct EditorState {
    pub(super) writes: super::editor_writes::Writes,
    pub(crate) pending_modals: std::collections::VecDeque<crate::ui::modal::Modal>,
    pub(crate) panels: super::editor_panels::Panels,
    /// RMB-меню файл-таба редактора.
    pub editor_tab_menu: Option<crate::ui::editor_tabs::EditorTabMenu>,
    pub(crate) sticky_cache: crate::ui::sticky_scroll::Cache,
    /// `editor.*` settings of the project, sent by the host.
    pub(crate) indentation: crate::indentation::Options,
    /// Drag-reorder файл-таба: (src, start, started, over-таб).
    pub tab_drag: Option<TabDrag>,
    /// Поповер «N ▾» скрытых файл-табов.
    pub file_tabs_overflow_open: bool,
    /// Пути на reload в render (внешние изменения из watcher) +
    /// подавление dirty от программного set_value.
    pub(crate) reloads: super::frame::reload::Reloads,
    pub pending_reload: Vec<String>,
    pub reload_suppress: std::collections::HashSet<gpui::EntityId>,
    /// Переход к строке после открытия файла (scroll-to-line из поиска).
    pub pending_goto: Vec<(String, u32, u32)>,
    /// Путь → текст ошибки чтения: вкладка рисует карточку `.error`.
    pub editor_errors: std::collections::HashMap<String, String>,
    /// Открытый файл-просмотрщик (path + строки + целевая строка).
    /// Scroll-хэндл viewer (для scroll_to_item на строку из поиска).
    /// РЕДАКТОР центра: мульти-табы (code_editor per файл) + активный.
    pub editor_tabs: Vec<EditorTab>,
    pub editor_active: usize,
    /// Сессия, чьи файл-табы сейчас загружены (табы привязаны к сессии,
    /// как веб-страницы в Web-режиме); None = ещё не привязаны.
    pub(crate) editor_tabs_session: Option<String>,
    /// Отложенные наборы табов других сессий: id → (tabs, active).
    pub(crate) editor_tabs_stash: std::collections::HashMap<String, (Vec<EditorTab>, usize)>,
    pub(super) owners: super::editor_owners::Owners,
    /// Скролл стрипа файл-табов (стрип прокручивается, а не
    /// только режется overflow'ом).
    pub tabs_scroll: gpui::ScrollHandle,
    /// true → на ближайшем рендере стрип довозит АКТИВНЫЙ таб в видимую
    /// зону (ставится при смене активного таба, снимается рендером).
    pub tabs_reveal_active: bool,
}

impl EditorState {
    /// The open tabs of every session. Extensions see an inactive one as well.
    pub(crate) fn all_tabs(&self) -> impl Iterator<Item = &EditorTab> {
        let others = self.editor_tabs_stash.values().flat_map(|(tabs, _)| tabs);
        self.editor_tabs.iter().chain(others)
    }

    pub(crate) fn queue_reload(&mut self, path: String) {
        if !self.pending_reload.contains(&path) {
            self.pending_reload.push(path);
        }
    }
}

impl super::model::RootView {
    pub(crate) fn present_modal(&mut self, modal: Modal) {
        if self.modal.is_some() || !self.ed.pending_modals.is_empty() {
            self.ed.pending_modals.push_back(modal);
        } else {
            self.display_modal(modal);
        }
    }

    fn display_modal(&mut self, modal: Modal) {
        if self.modal_focus_return.is_none() {
            self.modal_focus_return = crate::ui::focus_ring::focused_id();
        }
        self.modal_autofocus_pending = true;
        self.modal = Some(modal);
        self.modal_at = Some(std::time::Instant::now());
    }

    // Advance after draining events. A double click cannot answer the next question.
    pub(crate) fn advance_modals(&mut self) {
        loop {
            if let Some(modal) = &self.modal {
                if let ModalAction::WorkspaceEdit(ticket, _) = modal.action
                    && !crate::host::deferred::waiting(ticket)
                {
                    self.modal = None;
                } else {
                    break;
                }
            }
            let Some(next) = self.ed.pending_modals.pop_front() else {
                break;
            };
            self.modal_input = None;
            self.modal_input_sub = None;
            self.display_modal(next);
        }
    }

    pub(crate) fn cancel_modal(&mut self) {
        match self.modal.take().map(|m| m.action) {
            Some(ModalAction::WorkspaceEdit(ticket, _)) => {
                crate::host::deferred::reply(ticket, "Cancel".into());
            }
            Some(ModalAction::RecoverOwner(id)) => self.ask_discard_orphan(id),
            _ => self.offer_orphan(),
        }
    }
}
