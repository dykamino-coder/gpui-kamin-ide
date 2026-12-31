//! Меню и поповеры окна: открыто не больше одного, нажатие мимо закрывает.

use crate::activity::PanelSlot;
use crate::host_link::ShellEvent;
use crate::overlay::diag_states::open_overlays;
use crate::state::model::RootView;

#[derive(Default)]
pub struct PopoverTrack {
    /// Оверлеи прошлого кадра: по ним видно, какой открылся последним.
    shown: Vec<&'static str>,
    // GPUI may render the previous tooltip again under a stationary pointer.
    pub(super) tooltip_blocked_at: Option<(f32, f32)>,
    /// Меню, закрытые текущим нажатием мыши; с его концом забываются.
    dismissed: Vec<&'static str>,
    /// Чей «+» держал закрытый этим нажатием выбор тула.
    dismissed_slot: Option<PanelSlot>,
}

impl RootView {
    /// Перед кадром: открылось новое меню, поиск или диалог — прежнее меню
    /// закрывается, кто бы его ни открыл (каскад внутри меню не считается).
    pub(crate) fn keep_one_popover(&mut self) {
        let open = open_overlays(self);
        if self.popovers.shown != open {
            self.tooltip_live = None;
            self.popovers.tooltip_blocked_at = Some(self.last_mouse);
        }
        let new = open.iter().find(|name| !self.popovers.shown.contains(name));
        if let (Some(new), true) = (new, open.len() > 1) {
            self.close_popovers_except(new);
        }
        self.popovers.shown = open_overlays(self);
    }

    /// Нажатие в окне до его адресата: мимо карт оверлеев оно закрывает меню,
    /// даже если кнопка или страница под курсором заберёт его себе.
    pub(crate) fn press_outside(&mut self, x: f32, y: f32) -> bool {
        self.forget_press();
        if crate::web::covered_by_overlay(x, y) {
            return false;
        }
        let before = open_overlays(self);
        self.popovers.dismissed_slot = self.tool_picker.map(|picker| picker.0);
        if let Some(qp) = self.quick_pick.take_if(|q| !q.ignore_focus_out) {
            self.qp_input = None;
            let _ = self
                .tx
                .try_send(ShellEvent::QuickPickResolve(qp.req_id, None));
        }
        self.close_popovers_except("");
        let open = open_overlays(self);
        self.popovers.dismissed = before;
        self.popovers.dismissed.retain(|name| !open.contains(name));
        !self.popovers.dismissed.is_empty()
    }

    pub(crate) fn forget_press(&mut self) {
        self.popovers.dismissed.clear();
        self.popovers.dismissed_slot = None;
    }

    /// Контекст клавиш окна: открытому меню Escape принадлежит, даже если фокус
    /// остался у страницы.
    pub(crate) fn keys_go_to(&self) -> &'static str {
        if open_overlays(self).is_empty() {
            "Root"
        } else {
            "Root Overlay"
        }
    }

    /// Открывать ли меню по его кнопке: нажатие на ней уже закрыло меню само.
    pub(crate) fn toggles_open(&self, name: &str) -> bool {
        !self.popovers.dismissed.contains(&name) && !open_overlays(self).contains(&name)
    }

    /// То же для «+» слотов: выбор тула один, а кнопок несколько.
    pub(crate) fn toggles_picker(&self, slot: PanelSlot) -> bool {
        self.popovers.dismissed_slot != Some(slot)
            && self.tool_picker.is_none_or(|open| open.0 != slot)
    }

    fn close_popovers_except(&mut self, keep: &str) {
        if keep != "tabs_overflow" {
            self.tabs_overflow_open = None;
        }
        if keep != "file_tabs_overflow" {
            self.ed.file_tabs_overflow_open = false;
        }
        if keep != "session_menu" {
            self.session_menu = None;
        }
        if keep != "file_menu" {
            self.file_menu = None;
        }
        if keep != "tool_picker" {
            self.tool_picker = None;
        }
        if keep != "file_panel_menu" {
            self.file_panel_menu = None;
        }
        if keep != "editor_tab_menu" {
            self.ed.editor_tab_menu = None;
        }
        if keep != "layout_popover" {
            self.layout_popover = false;
        }
        if keep != "style_window" {
            self.style_window = false;
        }
        if keep != "new_session_menu" {
            self.new_session_menu = None;
        }
        if keep != "term_menu" {
            self.term.term_menu_open = false;
        }
        if keep != "tool_tab_menu" {
            self.tool_tab_menu = None;
            self.tool_menu_sub = false;
        }
        self.retain_opening();
    }
}

#[cfg(test)]
mod tests;
