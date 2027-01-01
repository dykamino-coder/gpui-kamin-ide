//! Фокус кадра: шаг табуляции, замер строки для probe, кольца фокуса.

use crate::state::model::RootView;
use crate::ui::typo::UI_FONT;
use gpui::{Context, Window, px};

/// Клавиши окна принадлежат корню: он в фокусе на старте и получает их, пока
/// элемента с фокусом нет на экране (панель скрыли, строка ушла из списка).
pub(crate) fn own_keys(root: &gpui::FocusHandle, window: &mut Window, cx: &mut gpui::App) {
    window.focus(root, cx);
    window.set_focus_fallback(root);
    crate::web::own_keys(root, cx);
}

/// What had the keyboard is gone for good, a page with its chat for one. A key
/// finds the root by itself then. Text without a key (dictation, the emoji panel)
/// does not: it goes only to what has the focus.
pub(crate) fn keep_keys(root: &gpui::FocusHandle, window: &mut Window, cx: &mut gpui::App) {
    if window.focused(cx).is_none() {
        window.focus(root, cx);
    }
}

impl RootView {
    pub(crate) fn frame_focus(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        keep_keys(&self.focus_handle, window, cx);
        self.return_session_keys();
        if std::mem::take(&mut self.term.takes_keys) {
            window.focus(&self.terminal_focus, cx);
        }
        if let Some(view) = self.pending_keyboard_view.take() {
            #[cfg(windows)]
            let taken = crate::web::focus_mounted_view(&view, window, cx);
            #[cfg(not(windows))]
            let taken = true;
            let asked = self
                .session_select
                .asked
                .take()
                .filter(|(of, _)| *of == view);
            // The person may have gone on to a field of the window meanwhile.
            let at = window.focused(cx);
            let stays = asked.as_ref().is_none_or(|(_, was)| *was == at);
            let comes = matches!(self.chat_cover, Some((_, None))) && stays;
            let starts = crate::web::held::hears() && self.focus_handle.is_focused(window);
            if taken {
                crate::web::held::has_keyboard(&view);
            } else if comes || starts {
                // Behind Customize the page comes on the screen with this frame:
                // one more look at once. A page that comes later brings a frame
                // of its own, and one that never comes asks for none.
                if asked.is_none() {
                    window.request_animation_frame();
                }
                self.session_select.asked = Some((view.clone(), at));
                self.pending_keyboard_view = Some(view);
            }
        }
        self.open_chat_takes_keys(window, cx);
        // Апдейт готов к установке: закрываем окно ШТАТНО — main() после
        // цикла сделает web::shutdown(), CEF-кэш останется чистым.
        if self.allow_removal(cx) {
            crate::shutdown::closing();
            window.remove_window();
            return;
        }
        // Выполнить отложенный шаг до кадрового снимка `:focus-visible`.
        if let Some(forward) = self.pending_focus_step.take() {
            if forward {
                window.focus_next(cx);
            } else {
                window.focus_prev(cx);
            }
        }
        // probe `shape`: считаем ширину строки ЭТИМ ЖЕ шейпером, что и рендер
        if let Some(req) = crate::probe::registry::take_shape_request() {
            let font = gpui::Font {
                family: if req.mono {
                    "JetBrains Mono".into()
                } else {
                    UI_FONT.into()
                },
                features: gpui::FontFeatures::default(),
                fallbacks: None,
                weight: gpui::FontWeight(req.weight),
                style: gpui::FontStyle::Normal,
                // Ширина начертания у шрифтов оболочки обычная.
                stretch: gpui::FontStretch::Normal,
            };
            let run = gpui::TextRun {
                len: req.text.len(),
                font,
                color: gpui::black(),
                background_color: None,
                // Поля строчного бокса вокруг фона прогона: здесь их нет.
                font_size: None,
                background_pad: Default::default(),
                background_radius: Default::default(),
                background_line_gap: false,
                background_owner: 0,
                background_border: None,
                underline: None,
                strikethrough: None,
            };
            let w = f32::from(
                window
                    .text_system()
                    .shape_line_spaced(
                        gpui::SharedString::from(req.text.clone()),
                        px(req.size),
                        &[run],
                        None,
                        px(req.spacing),
                    )
                    .width,
            );
            crate::probe::registry::record_shape(req.text, w);
        }
        crate::ui::focus_ring::begin_frame(window, cx);
        let focused = self.terminal_focus.is_focused(window) && window.is_window_active();
        if std::mem::replace(&mut self.term.focused, focused) != focused {
            self.term.marked.clear();
            if let Some(term) = self.active_terminal() {
                term.report_focus(focused);
            }
        }
    }
}
