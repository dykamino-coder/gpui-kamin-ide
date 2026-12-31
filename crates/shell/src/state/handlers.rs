//! Обработчики корня: действия, клавиши и мышь окна.
//!
//! Куски цепочки `render`, обобщённые по типу элемента, чтобы не зависеть от места в цепочке.

use crate::actions::{
    CloseOverlay, ToggleFindInFiles, TogglePalette, ToggleQuickOpen, ToggleWorkspaceSymbols,
};
use crate::host_link::{self, ShellEvent};
use crate::state::model::RootView;
use gpui::Context;

mod enter;

impl RootView {
    /// Действия и клавиши окна (палитра, поиск, Enter, Esc, undo).
    pub(crate) fn bind_actions<E>(&self, root: E, cx: &mut Context<Self>) -> E
    where
        E: gpui::InteractiveElement,
    {
        root.on_action(cx.listener(|this, _: &TogglePalette, _, cx| {
            this.palette_open = !this.palette_open;
            if this.palette_open {
                host_link::request_commands(this.tx.clone());
            } else {
                this.palette_input = None;
                this.palette_sub = None;
            }
            cx.notify();
        }))
        .on_action(cx.listener(|this, _: &ToggleQuickOpen, _, cx| {
            this.toggle_quick_open();
            cx.notify();
        }))
        .on_action(cx.listener(|this, _: &ToggleFindInFiles, _, cx| {
            this.sov.toggle_find();
            cx.notify();
        }))
        .on_action(cx.listener(|this, _: &ToggleWorkspaceSymbols, _, cx| {
            this.sov.ws_open = !this.sov.ws_open;
            if !this.sov.ws_open {
                this.close_ws();
            }
            cx.notify();
        }))
        .on_action(cx.listener(|this, _: &crate::actions::SaveFile, _, cx| {
            this.save_editor(cx);
        }))
        .on_action(
            cx.listener(|this, _: &crate::actions::CloseEditorFile, _, cx| {
                let active = this.ed.editor_active;
                this.request_editor_close(|index| index == active);
                cx.notify();
            }),
        )
        .on_action(cx.listener(|this, _: &crate::actions::UndoFileOp, _, cx| {
            this.undo_fs();
            cx.notify();
        }))
        // Contributed keybindings после action-биндингов и фокусных инпутов.
        .capture_key_down(cx.listener(|this, _, _, _| {
            this.forget_press();
            crate::web::frame_rhythm::input("input/key");
        }))
        .on_key_down(cx.listener(|this, ev: &gpui::KeyDownEvent, window, cx| {
            if this.tree_key(ev, window, cx) || this.contributed_tree_key(ev, window, cx) {
                cx.stop_propagation();
                return;
            }
            let norm = crate::contrib_keys::normalize_keystroke(&ev.keystroke);
            let context = || this.key_context(window, cx);
            if let Some(cmd) = this.contrib_keys.command(&norm, context).map(str::to_owned) {
                cx.stop_propagation();
                crate::host::rpc::fire("kamin:command:execute", vec![serde_json::json!(cmd)]);
            } else if this.focus_handle.is_focused(window)
                && crate::web::held::root_key(&ev.keystroke)
            {
                cx.stop_propagation();
            }
        }))
        .on_action(cx.listener(
            |this, _: &crate::actions::RenameActiveSession, window, cx| {
                if this.rename_tree_row(window, cx) {
                    return;
                }
                // A chat that has the keyboard is the active one.
                let in_chat = (window.context_stack().iter()).any(|keys| keys.contains("Chat"));
                if in_chat || this.zen_shown() {
                    let snap = this.sessions.as_ref();
                    if let Some(id) = snap.and_then(|snap| snap.active_session_id.clone()) {
                        let _ = this.tx.try_send(ShellEvent::BeginRename(id));
                    }
                    return;
                }
                // `onKeyDown` висит на САМОЙ строке (`SessionItem.tsx:98`):
                // F2 переименовывает строку ПОД ФОКУСОМ, а не активную
                // сессию. Фокуса на строке нет — F2 не делает ничего
                if let Some(id) = crate::ui::focus_ring::focused_id()
                    .filter(|id| crate::ui::focus_ring::is_focused(id, window))
                    .and_then(|f| f.strip_prefix("srow:").map(str::to_string))
                {
                    let _ = this.tx.try_send(ShellEvent::BeginRename(id));
                    cx.notify();
                }
            },
        ))
        .on_action(
            cx.listener(|this, _: &crate::actions::ToggleSidebarAction, _, cx| {
                let show = !this.layout.sidebar_visible;
                this.apply_layout_flags(&["sidebar"], show);
                cx.notify();
            }),
        )
        // Enter в инпут-оверлеях: их собственные `on_key_down` висят на
        // элементах OVERLAY-окна и клавиатуру не получают (фокус инпута в
        // main), поэтому действие обрабатываем здесь — по тому же
        // приоритету оверлеев, что и Escape.
        .on_action(cx.listener(Self::press_enter))
        .on_action(cx.listener(|_, _: &crate::actions::FocusNext, window, cx| {
            window.focus_next(cx);
            cx.notify();
        }))
        .on_action(
            cx.listener(|_, _: &crate::actions::FocusPrevious, window, cx| {
                window.focus_prev(cx);
                cx.notify();
            }),
        )
        .on_action(cx.listener(|this, _: &CloseOverlay, _, cx| {
            if this.modal.is_some() {
                this.cancel_modal();
                cx.notify();
                return;
            }
            if let Some(qp) = this.quick_pick.take() {
                this.qp_input = None;
                let _ = this
                    .tx
                    .try_send(ShellEvent::QuickPickResolve(qp.req_id, None));
                cx.notify();
                return;
            }
            if this.sov.ws_open {
                this.sov.ws_open = false;
                this.close_ws();
            } else if this.sov.fif_open {
                this.sov.close_find();
            } else if this.sov.quickopen_open {
                this.sov.close_quick_open();
            } else if this.palette_open {
                this.palette_open = false;
                this.palette_input = None;
                this.palette_sub = None;
            } else if this.session_menu.is_some() {
                this.close_session_menu();
            } else if this.file_menu.is_some() {
                this.file_menu = None;
            } else if this.tool_picker.is_some() || this.file_panel_menu.is_some() {
                this.tool_picker = None;
                this.file_panel_menu = None;
            } else if this.tool_tab_menu.is_some() {
                // Escape закрывает контекст-меню тула вместе с сабменю
                this.tool_tab_menu = None;
                this.tool_menu_sub = false;
            } else if this.term.term_menu_open {
                this.term.term_menu_open = false;
            } else if this.new_session_menu.is_some() {
                this.new_session_menu = None;
            } else if this.tabs_overflow_open.is_some() {
                this.tabs_overflow_open = None;
            } else if this.ed.editor_tab_menu.is_some() {
                this.ed.editor_tab_menu = None;
            } else if this.ed.file_tabs_overflow_open {
                this.ed.file_tabs_overflow_open = false;
            } else if this.layout_popover || this.style_window {
                this.layout_popover = false;
                this.style_window = false;
            } else if let Some(id) = this.renaming_session.take() {
                this.rename_input = None;
                // Как Enter: фокус возвращается строке, а не мёртвому инпуту.
                this.leave_rename(&id);
            }
            cx.notify();
        }))
    }
}
