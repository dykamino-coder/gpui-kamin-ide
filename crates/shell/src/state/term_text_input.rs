//! Текст, который собирает система: IME, мёртвые клавиши, эмодзи-панель,
//! диктовка. Обычные клавиши терминал кодирует сам (`term/keys.rs`).

use std::ops::Range;

use gpui::{App, Bounds, Entity, InputHandler, Pixels, Point, UTF16Selection, Window};

use crate::root::RootView;

pub(crate) struct TermTextInput {
    pub(crate) root: Entity<RootView>,
    /// Ячейка курсора: рядом с ней система ставит окно вариантов.
    pub(crate) cursor: Bounds<Pixels>,
}

impl TermTextInput {
    fn mark(&self, text: &str, cx: &mut App) {
        self.root.update(cx, |root, cx| {
            if root.term.marked != text {
                root.term.marked = text.to_string();
                cx.notify();
            }
        });
    }
}

impl InputHandler for TermTextInput {
    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut App,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: 0..0,
            reversed: false,
        })
    }

    fn marked_text_range(&mut self, _: &mut Window, cx: &mut App) -> Option<Range<usize>> {
        let len = self.root.read(cx).term.marked.encode_utf16().count();
        (len > 0).then_some(0..len)
    }

    fn text_for_range(
        &mut self,
        _: Range<usize>,
        _: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut App,
    ) -> Option<String> {
        None
    }

    fn replace_text_in_range(
        &mut self,
        _: Option<Range<usize>>,
        text: &str,
        _: &mut Window,
        cx: &mut App,
    ) {
        self.mark("", cx);
        if text.is_empty() {
            return;
        }
        self.root.update(cx, |root, cx| {
            if text.contains(['\r', '\n']) {
                root.terminal_paste(text.to_owned());
            } else if let Some(term) = root.active_terminal() {
                term.input(text.as_bytes());
            }
            cx.notify();
        });
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        _: Option<Range<usize>>,
        text: &str,
        _: Option<Range<usize>>,
        _: &mut Window,
        cx: &mut App,
    ) {
        self.mark(text, cx);
    }

    fn unmark_text(&mut self, _: &mut Window, cx: &mut App) {
        self.mark("", cx);
    }

    fn bounds_for_range(
        &mut self,
        _: Range<usize>,
        _: &mut Window,
        _: &mut App,
    ) -> Option<Bounds<Pixels>> {
        Some(self.cursor)
    }

    fn character_index_for_point(
        &mut self,
        _: Point<Pixels>,
        _: &mut Window,
        _: &mut App,
    ) -> Option<usize> {
        None
    }
}
