//! Полоса прокрутки терминала: общая полоса приложения поверх истории сетки.

use std::sync::{Arc, Mutex};

use alacritty_terminal::Term;
use alacritty_terminal::grid::{Dimensions as _, Scroll};
use gpui::prelude::*;
use gpui::{Bounds, Pixels, Point, Size, div, point, px, size};
use gpui_component::scroll::{Scrollbar, ScrollbarHandle};

use crate::root::TERM_CELL_H;
use crate::term::Proxy;

#[derive(Clone)]
struct History {
    term: Arc<Mutex<Term<Proxy>>>,
    shared: Arc<crate::term::Shared>,
    /// Высота сетки: она бывает больше целого числа строк.
    height: f32,
    history: usize,
    shown: usize,
}

/// На сколько строк листать, чтобы сверху оказалась строка `top` истории.
fn lines_to(top: f32, history: usize, shown: usize) -> i32 {
    let top = top.round().clamp(0.0, history as f32) as i32;
    history as i32 - top - shown as i32
}

impl ScrollbarHandle for History {
    fn viewport_bounds(&self) -> Bounds<Pixels> {
        Bounds::default() // берётся из раскладки полосы
    }

    fn offset(&self) -> Point<Pixels> {
        let above = self.history.saturating_sub(self.shown);
        point(px(0.0), px(-(above as f32) * TERM_CELL_H))
    }

    fn set_offset(&self, offset: Point<Pixels>) {
        let mut term = self.term.lock().unwrap();
        let shown = term.grid().display_offset();
        let by = lines_to(
            -f32::from(offset.y) / TERM_CELL_H,
            term.history_size(),
            shown,
        );
        term.scroll_display(Scroll::Delta(by));
        self.shared
            .dirty
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    fn content_size(&self) -> Size<Pixels> {
        let history = self.history;
        size(px(0.0), px(self.height + history as f32 * TERM_CELL_H))
    }
}

/// Полоса в правом поле терминала, во всю высоту сетки.
pub(crate) fn term_scrollbar(
    term: &crate::term::TermSession,
    height: f32,
    screen: &crate::term::screen::Screen,
) -> impl IntoElement + use<> {
    let history = History {
        term: term.term.clone(),
        shared: term.shared.clone(),
        history: screen.history,
        shown: screen.offset,
        height,
    };
    div()
        .absolute()
        .top_0()
        .bottom_0()
        .right(px(-20.0))
        .w(px(16.0))
        .child(crate::probe::registry::probe_area("term-scrollbar"))
        .child(
            Scrollbar::vertical(&history)
                .id(("term-scrollbar", term.id as usize))
                .viewport_from_layout(),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bar_lands_on_whole_lines_and_stops_at_the_ends() {
        assert_eq!(lines_to(0.0, 100, 0), 100);
        assert_eq!(lines_to(100.0, 100, 30), -30);
        assert_eq!(lines_to(40.4, 100, 60), 0);
        assert_eq!(lines_to(400.0, 100, 0), 0);
    }

    #[test]
    fn review_busy_grid_preserves_history_and_offset() {
        let (session, _job) = crate::term::spawn::tests::fixture();
        let mut parser: alacritty_terminal::vte::ansi::Processor = Default::default();
        parser.advance(&mut *session.term.lock().unwrap(), &[10; 50]);
        let ink = crate::term::colors::Ink {
            fg: 0xffffffff,
            bg: 0xff,
            cursor: 0xffffffff,
        };
        let screen = session.screen(&ink, None);
        let history = History {
            term: session.term.clone(),
            shared: session.shared.clone(),
            height: 300.,
            history: screen.history,
            shown: screen.offset,
        };
        let first = (history.offset(), history.content_size());
        assert!(first.0.y < px(0.));
        let _held = session.term.lock().unwrap();
        assert_eq!(first, (history.offset(), history.content_size()));
    }
}
