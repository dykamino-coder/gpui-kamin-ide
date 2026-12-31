//! The grid occupies the remaining space above terminal status and exit messages.

use gpui::prelude::*;
use gpui::{div, px};

use crate::{
    root::{RootView, TERM_CELL_H, TERM_CELL_W},
    term::Dims,
};
use alacritty_terminal::{Term, event::EventListener, grid::Dimensions};
use std::sync::{Arc, Mutex};

pub(super) fn updated(
    id: u64,
    root: gpui::WeakEntity<RootView>,
    size: (u16, u16),
) -> impl Fn(u16, u16, &mut gpui::App) {
    move |cols, rows, cx| {
        if (cols, rows) == size {
            return;
        }
        let _ = root.update(cx, |root, cx| {
            let Some(tab) = root.term.terminals.iter_mut().find(|t| t.id == id) else {
                return;
            };
            if tab.exit.is_none() {
                tab.resize(cols, rows);
                return;
            }
            tab.cols = cols;
            tab.rows = rows;
            tab.invalidate();
            cx.notify();
        });
    }
}

pub(super) fn slot<T: EventListener + 'static>(
    grid: impl IntoElement,
    finished: Option<Arc<Mutex<Term<T>>>>,
    updated: impl Fn(u16, u16, &mut gpui::App) + 'static,
) -> gpui::Div {
    let updated = std::rc::Rc::new(updated);
    div()
        .relative()
        .flex_1()
        .min_h(px(0.))
        .flex()
        .flex_col()
        .child(grid)
        // Use this frame's grid after toolbars and banners. Only a settled
        // layout can resize a live PTY or reflow the history of a closed one.
        .on_children_prepainted(move |children, window, cx| {
            if kamin_metrics::layout_moving() {
                return;
            }
            let Some(grid) = children.first() else {
                return;
            };
            let cols = (f32::from(grid.size.width) / TERM_CELL_W).floor() as u16;
            let rows = (f32::from(grid.size.height) / TERM_CELL_H).floor() as u16;
            if cols < 4 || rows == 0 {
                return;
            }
            if let Some(term) = &finished {
                let Ok(mut terminal) = term.try_lock() else {
                    window.on_next_frame(|window, _| window.refresh());
                    return;
                };
                if terminal.columns() == usize::from(cols)
                    && terminal.screen_lines() == usize::from(rows)
                {
                    return;
                }
                terminal.resize(Dims {
                    cols: usize::from(cols),
                    rows: usize::from(rows),
                });
                terminal.scroll_display(alacritty_terminal::grid::Scroll::Bottom);
            }
            let notify = updated.clone();
            window.defer(cx, move |_, cx| notify(cols, rows, cx));
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::root::TERM_CELL_H;
    use crate::term::{Dims, colors::Ink, screen};
    use alacritty_terminal::{Term, event::VoidListener, vte::ansi::Processor};
    use gpui::{Context, TestAppContext, Window};
    use std::sync::{Arc, Mutex};

    struct Panel(Arc<Mutex<Term<VoidListener>>>);

    impl Render for Panel {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let grid = div()
                .debug_selector(|| "exit-grid".into())
                .flex_1()
                .min_h(px(0.));
            div()
                .flex()
                .flex_col()
                .w(px(200.))
                .h(px(8. * TERM_CELL_H))
                .child(slot(grid, Some(self.0.clone()), |_, _, _| {}))
                .child(
                    div()
                        .flex_shrink_0()
                        .h(px(2. * TERM_CELL_H))
                        .child("Shell exited with code 3"),
                )
        }
    }

    #[gpui::test]
    fn exit_banner_keeps_last_words_in_visible_rows(cx: &mut TestAppContext) {
        let mut grid = Term::new(
            Default::default(),
            &Dims { cols: 20, rows: 8 },
            VoidListener,
        );
        let mut parser: Processor = Processor::new();
        parser.advance(&mut grid, b"1\r\n2\r\n3\r\n4\r\n5\r\n6\r\nlast-words\r\n");
        let grid = Arc::new(Mutex::new(grid));
        let (view, cx) = cx.add_window_view(|_, _| Panel(grid.clone()));
        cx.update(|w, cx| w.draw(cx).clear(cx));
        cx.run_until_parked();
        cx.update(|w, cx| w.draw(cx).clear(cx));
        let height = f32::from(cx.debug_bounds("exit-grid").unwrap().size.height);
        let visible = (height / TERM_CELL_H).floor() as usize;
        assert_eq!(visible, 6);
        let ink = Ink {
            fg: 0xffffffff,
            bg: 0xff,
            cursor: 0xffffffff,
        };
        let frame = view.read_with(cx, |panel, _| {
            screen::capture(&panel.0.lock().unwrap(), &ink)
        });
        assert!(
            frame
                .rows
                .iter()
                .take(visible)
                .flat_map(|r| &r.spans)
                .any(|s| s.text.contains("last-words"))
        );
    }
}
