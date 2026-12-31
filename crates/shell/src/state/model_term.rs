//! Поля `RootView`, вынесенные группой `term`

#[derive(Default)]
pub struct TerminalState {
    /// Локальные терминалы (portable-pty + alacritty grid), мульти-шелл;
    /// Focus для ввода; term_menu_open — «+» дропдаун профилей.
    pub terminals: Vec<crate::term::TermSession>,
    pub term_active: usize,
    pub term_menu_open: bool,
    pub skip_paste_warning: bool,
    /// Persist-дефолтный шелл («звёздочка» в пикере, им открываются новые).
    pub term_default_shell: Option<String>,
    /// Open-in-terminal requested before the first profile snapshot arrived.
    pub pending_cwd: Option<String>,
    /// A reported no-folder workspace is ready. Startup before any report is not.
    pub workspace_ready: bool,
    pub requested_profiles: Vec<crate::term::ShellProfile>,
    /// Coalesce shell requests until the event pump handles them.
    pub spawn_pending: bool,
    /// Клавиатура сейчас у терминала, и окно активно.
    pub focused: bool,
    /// Набираемый в IME текст, ещё не принятый.
    pub marked: String,
    /// Кнопка мыши, нажатие которой ушло программе.
    pub held: Option<u8>,
    /// Последняя ячейка, о которой программе сообщила мышь.
    pub reported: Option<(usize, usize)>,
    /// Последнее нажатие клавиши: сразу после него курсор не мигает.
    pub typed_at: Option<std::time::Instant>,
    /// Доля строки (или щелчка), не докрученная тачпадом.
    pub wheel_rest: f32,
    /// Идёт mouse-выделение в терминале (drag от mouse-down).
    pub term_selecting: bool,
    /// Открытая полоса поиска.
    pub find: Option<crate::state::term_find::TermFind>,
    /// Окно видимых табов терминала: индекс первого (overflow-шевроны).
    /// Горизонтальный скролл полосы табов терминала (`overflow-x: auto`).
    pub term_tab_scroll: gpui::ScrollHandle,
    pub reveal_active: bool,
    /// Its tab was clicked: the keyboard goes to it with the next frame.
    pub takes_keys: bool,
}

impl TerminalState {
    pub(super) fn activate_tab(&mut self, index: usize) {
        self.term_active = index;
        self.reveal_active = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::prelude::*;
    use gpui::{Context, TestAppContext, Window, div, px};

    struct Strip(TerminalState, usize);

    impl Render for Strip {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            crate::ui::term_toolbar::tab_strip(
                &self.0.term_tab_scroll,
                self.0.term_active,
                std::mem::take(&mut self.0.reveal_active),
            )
            .w(px(if self.1 == 1 { 175. } else { 120. }))
            .flex_none()
            .h(px(30.))
            .children((0..self.1).map(|_| div().w(px(80.)).h(px(30.)).flex_shrink_0()))
        }
    }

    #[gpui::test]
    fn terminal_strip_reveals_new_and_selected_tabs_once(cx: &mut TestAppContext) {
        let (view, cx) = cx.add_window_view(|_, _| Strip(TerminalState::default(), 1));
        let scroll = view.read_with(cx, |v, _| v.0.term_tab_scroll.clone());
        cx.update(|w, cx| w.draw(cx).clear(cx));
        for index in [1, 0] {
            view.update(cx, |v, cx| {
                v.1 = 2;
                v.0.activate_tab(index);
                cx.notify();
            });
            cx.update(|w, cx| w.draw(cx).clear(cx));
            cx.update(|w, cx| w.draw(cx).clear(cx));
            let tab = scroll.bounds_for_item(index).unwrap();
            let visible = scroll.bounds();
            let x = scroll.offset().x;
            assert!(
                tab.left() + x >= visible.left() && tab.right() + x <= visible.right(),
                "tab {index} {tab:?} at {x:?} outside {visible:?}"
            );
        }
        scroll.set_offset(gpui::point(px(-30.), px(0.)));
        cx.update(|w, cx| w.draw(cx).clear(cx));
        assert_eq!(scroll.offset().x, px(-30.), "manual scrolling should stick");
    }
}

impl TerminalState {
    pub(crate) fn wants_shell(&self, shown: bool) -> bool {
        shown && self.terminals.is_empty() && (self.workspace_ready || self.pending_cwd.is_some())
    }
}
