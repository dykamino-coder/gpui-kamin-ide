//! Ленивое создание инпутов кадра: переименование, палитра, поиск, модалка.

use crate::host_link::{self, ShellEvent};
use crate::state::consts::{
    FIF_DEBOUNCE_MS, LOG_FILTER_DEBOUNCE_MS, QO_DEBOUNCE_MS, WS_DEBOUNCE_MS,
};
use crate::state::model::RootView;
use gpui::prelude::*;
use gpui::{Context, Focusable, Window};
use gpui_component::input::{InputEvent, InputState};

mod search;
impl RootView {
    pub(crate) fn frame_inputs(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.advance_modals();
        if let Some(id) = self.renaming_session.clone() {
            if self.rename_input.is_none() {
                self.session_select.keys.from_row = window.focus_visible()
                    && crate::ui::focus_ring::is_focused(&format!("srow:{id}"), window);
                let seed = self
                    .sessions
                    .as_ref()
                    .and_then(|s| s.sessions.iter().find(|x| x.id == id))
                    .map(|x| x.name.clone())
                    .unwrap_or_default();
                let input = cx.new(|cx| {
                    let mut st = InputState::new(window, cx);
                    st.set_value(seed, window, cx);
                    st
                });
                // A field created during render has no previous focus path.
                // InputState::focus also starts its caret before the first paint.
                input.update(cx, |field, cx| field.focus(window, cx));
                // `ref.select()` при входе в правку (`SessionItem.tsx:41`):
                // имя выделено целиком, ввод сразу заменяет его
                window.dispatch_action(Box::new(gpui_component::input::SelectAll), cx);
                // `onBlur → commit` (`SessionItem.tsx:82`): уход фокуса
                // сохраняет имя, как Enter. Раньше правку можно было только
                // подтвердить Enter'ом или отменить Esc.
                self.rename_sub = Some(cx.subscribe(&input, |this, _, ev: &InputEvent, _| {
                    if matches!(ev, InputEvent::Blur) && this.renaming_session.is_some() {
                        let _ = this.tx.try_send(ShellEvent::CommitRename);
                    }
                }));
                self.rename_input = Some(input);
            }
        } else if self.rename_input.is_some() {
            self.rename_input = None;
        }
        if self.style_window && self.style.all {
            if self.style.find.is_none() {
                let hint = format!("Search {} themes", self.style.themes.len());
                let input = cx.new(|cx| InputState::new(window, cx).placeholder(hint));
                input.update(cx, |field, cx| field.focus(window, cx));
                self.style.find_sub =
                    Some(cx.subscribe(&input, |this, input, event: &InputEvent, cx| {
                        if matches!(event, InputEvent::Change) {
                            this.style.query = input.read(cx).value().to_string();
                            cx.notify();
                        }
                    }));
                self.style.find = Some(input);
            }
        } else if self.style.find.is_some() {
            self.style.find = None;
            self.style.find_sub = None;
        }
        // QuickPick: фильтр-инпут (Change → перефильтр)
        if self.quick_pick.is_some() && self.qp_input.is_none() {
            let input = cx.new(|cx| {
                InputState::new(window, cx).placeholder(
                    self.quick_pick
                        .as_ref()
                        .and_then(|q| q.placeholder.clone())
                        .unwrap_or_else(|| "Type to filter…".into()),
                )
            });
            input.update(cx, |field, cx| field.focus(window, cx));
            self.qp_sub = Some(cx.subscribe(&input, |this, _, event: &InputEvent, cx| {
                if let (InputEvent::Change, Some(pick)) = (event, this.quick_pick.as_mut()) {
                    pick.active = 0;
                    this.sov.reveal.request();
                }
                cx.notify();
            }));
            self.qp_input = Some(input);
        }
        // Семпл-инпут Design: создаём при показе страницы
        if self.cz.customize_open
            && self.cz.customize_panel == "design"
            && self.cz.design_input.is_none()
        {
            let input = cx.new(|cx| InputState::new(window, cx).placeholder("Sample input"));
            self.cz.design_input = Some(input);
            let search =
                cx.new(|cx| InputState::new(window, cx).placeholder("Find components or tokens"));
            cx.subscribe(&search, |this, input, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    this.design.index_page = 0;
                    this.design.close_details();
                    this.design.query = input.read(cx).value().trim().to_lowercase();
                    cx.notify();
                }
            })
            .detach();
            self.design.search = Some(search);
        }
        // Фильтр Logs/System: инпут + Change-подписка (перефильтр по вводу)
        if self.cz.customize_open
            && matches!(self.cz.customize_panel, "logs" | "system")
            && (self.cz.log_filter_input.is_none()
                || self.cz.log_filter_panel != self.cz.customize_panel)
        {
            // Плейсхолдеры РАЗНЫЕ: Logs — «Filter…» (`LogsPanel.tsx:103`),
            // System — «Filter logs…» (`SystemLogPanel.tsx:33`). Один общий
            // инпут ставил в Logs чужой текст (регрессия волны 10).
            let ph = if self.cz.customize_panel == "system" {
                "Filter logs…"
            } else {
                "Filter…"
            };
            let input = cx.new(|cx| InputState::new(window, cx).placeholder(ph));
            self.cz.log_filter_sub =
                Some(cx.subscribe(&input, |this, entity, _: &InputEvent, cx| {
                    // 150 мс, как `FILTER_DEBOUNCE_MS`: перефильтровка буфера
                    // на каждое нажатие перебирала весь канал
                    let q = entity.read(cx).value().to_string();
                    this.cz.log_filter_gen = this.cz.log_filter_gen.wrapping_add(1);
                    let g = this.cz.log_filter_gen;
                    cx.spawn(async move |this, cx| {
                        cx.background_executor()
                            .timer(std::time::Duration::from_millis(LOG_FILTER_DEBOUNCE_MS))
                            .await;
                        let _ = this.update(cx, |this, cx| {
                            if this.cz.log_filter_gen == g {
                                this.cz.log_filter_value = q;
                                cx.notify();
                            }
                        });
                    })
                    .detach();
                }));
            self.cz.log_filter_input = Some(input);
            self.cz.log_filter_panel = self.cz.customize_panel;
        }
        // Палитра команд: инпут + подписка на Change (перефильтр по вводу)
        if self.palette_open && self.palette_input.is_none() {
            let input =
                cx.new(|cx| InputState::new(window, cx).placeholder("Type a command name…"));
            input.update(cx, |field, cx| field.focus(window, cx));
            self.sov.palette_active = 0;
            self.palette_sub = Some(cx.subscribe(&input, |this, _, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    this.sov.palette_active = 0;
                    this.sov.reveal.request();
                }
                cx.notify();
            }));
            self.palette_input = Some(input);
        }
        self.search_inputs(window, cx);
        // Запрос парити-гейта в инпут оверлея. Ставим ПОСЛЕ создания инпутов:
        // `emit` открывает оверлей и задаёт текст одним прогоном, инпута на
        // момент `apply` ещё нет
        if let Some((which, text)) = self.probe_query.take() {
            let target = match which {
                "fif" => self.sov.fif_input.clone(),
                "qo" => self.sov.quickopen_input.clone(),
                "ws" => self.sov.ws_input.clone(),
                "palette" => self.palette_input.clone(),
                "qp" => self.qp_input.clone(),
                _ => None,
            };
            if let Some(input) = target {
                crate::state::input_value::set_value_emit(&input, text, window, cx);
            }
        }
        // Модалка: автофокус Confirm при открытии и возврат фокуса при
        // закрытии (`ConfirmModal.tsx:46-56`)
        if let Some(modal) = &self.modal {
            if self.modal_autofocus_pending
                && crate::ui::focus_ring::focus_id(modal.default_button(), window, cx)
            {
                self.modal_autofocus_pending = false;
            }
        } else if let Some(back) = self.modal_focus_return.take() {
            crate::ui::focus_ring::focus_id(&back, window, cx);
        }
        if std::mem::take(&mut self.probe_editor_find)
            && let Some(tab) = self.ed.editor_tabs.get(self.ed.editor_active)
        {
            window.focus(&tab.input.read(cx).focus_handle(cx), cx);
            window.dispatch_action(Box::new(gpui_component::input::Search), cx);
        }
    }
}
