//! Фокус-хэндлы колец живут с нарисованным: окно из W строк, проехавшее по
//! N различным строкам, держит не больше W + 1 хэндлов, а `begin_frame`
//! осматривает только живые записи. Фокус переживает уход строки из окна и
//! её удаление; порядок Tab — порядок строк.

use super::*;
use gpui::{Context, IntoElement, Render, Rgba, TestAppContext, VisualTestContext};

/// Окно списка: строки `first..first + count`, кроме удалённой.
pub(super) struct Rows {
    first: usize,
    count: usize,
    removed: Option<usize>,
}

pub(super) const ACCENT: Rgba = Rgba {
    r: 1.,
    g: 0.,
    b: 0.,
    a: 1.,
};

pub(super) fn row(index: usize) -> String {
    format!("vrow:{index}")
}

impl Render for Rows {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        let mut list = div().w(px(200.)).flex().flex_col();
        for index in self.first..self.first + self.count {
            if self.removed == Some(index) {
                continue;
            }
            let id = row(index);
            list = list.child(
                div()
                    .id(gpui::SharedString::from(id.clone()))
                    .h(px(20.))
                    .focus_ring(&id, 2., ACCENT)
                    .child(id),
            );
        }
        list
    }
}

pub(super) fn draw(cx: &mut VisualTestContext) {
    for _ in 0..3 {
        cx.update(|window, cx| window.draw(cx).clear(cx));
    }
}

fn fixture(count: usize, cx: &mut TestAppContext) -> (gpui::Entity<Rows>, &mut VisualTestContext) {
    reset_for_tests();
    let (rows, cx) = cx.add_window_view(|_, _| Rows {
        first: 0,
        count,
        removed: None,
    });
    draw(cx);
    (rows, cx)
}

fn show(rows: &gpui::Entity<Rows>, first: usize, cx: &mut VisualTestContext) {
    rows.update(cx, |rows, cx| {
        rows.first = first;
        cx.notify();
    });
    draw(cx);
}

/// Tab / Shift+Tab, как их выполняет `RootView` (`frame_focus`).
fn step(forward: bool, cx: &mut VisualTestContext) {
    cx.update(|window, cx| {
        if forward {
            window.focus_next(cx);
        } else {
            window.focus_prev(cx);
        }
    });
    draw(cx);
}

pub(super) fn ring_painted(cx: &mut VisualTestContext) -> bool {
    cx.update(|window, _| {
        window
            .painted_quads()
            .into_iter()
            .any(|q| q.border_color == ACCENT.into() && q.border_widths.top > px(0.).scale(1.))
    })
}

#[gpui::test]
fn retained_handles_are_bounded_by_the_drawn_rows_not_by_rows_ever_drawn(cx: &mut TestAppContext) {
    let _guard = keymap_tests::SERIAL
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    const WINDOW: usize = 20;
    const DISTINCT: usize = 2000;
    let (rows, cx) = fixture(WINDOW, cx);
    let outside = cx.update(|_, cx| cx.focus_handle());
    for first in (0..DISTINCT).step_by(WINDOW) {
        show(&rows, first, cx);
        // Несовпадение заставляет пройти весь реестр, а не быстрый путь PIN.
        cx.update(|window, cx| window.focus(&outside, cx));
        draw(cx);
        assert_eq!(debug_counts(), (WINDOW, WINDOW), "full scan at {first}");
        step(true, cx);
        let (retained, visited) = debug_counts();
        assert!(
            retained <= WINDOW + 1,
            "window at {first}: {retained} handles retained for {WINDOW} drawn rows"
        );
        assert!(
            visited <= retained,
            "begin_frame visited {visited} entries with {retained} live"
        );
        assert_eq!(focused_id(), Some(row(first)), "Tab lands in the window");
    }
    assert_eq!(debug_counts().0, WINDOW, "after {DISTINCT} distinct rows");
}

#[gpui::test]
fn changing_a_row_identity_keeps_only_the_new_row_and_parked_focus(cx: &mut TestAppContext) {
    let _guard = keymap_tests::SERIAL
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    let (rows, cx) = fixture(1, cx);
    step(true, cx);
    // Путь входит в id строки дерева: rename заменяет id, а не его хэндл.
    show(&rows, 1, cx);
    assert_eq!(focused_id(), Some(row(0)));
    assert_eq!(debug_counts().0, 2);
    step(true, cx);
    assert_eq!(focused_id(), Some(row(1)));
    assert_eq!(debug_state().2, vec![row(1)]);
    assert_eq!(debug_counts().0, 1);
}

#[gpui::test]
fn focus_survives_scrolling_out_and_back_with_the_ring(cx: &mut TestAppContext) {
    let _guard = keymap_tests::SERIAL
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    let (rows, cx) = fixture(10, cx);
    step(true, cx);
    assert!(cx.update(|window, cx| focus_id(&row(3), window, cx)));
    draw(cx);
    assert_eq!(focused_id(), Some(row(3)));
    assert!(ring_painted(cx), "keyboard focus shows the ring");
    // Строка уехала из окна на много кадров: фокус ждёт на закреплённом хэндле.
    for first in [50, 60, 70] {
        show(&rows, first, cx);
        assert_eq!(focused_id(), Some(row(3)));
        assert_eq!(debug_counts().0, 10 + 1, "drawn rows + the focused one");
        assert!(!ring_painted(cx), "no ring without the element");
    }
    show(&rows, 0, cx);
    assert_eq!(focused_id(), Some(row(3)));
    assert!(cx.update(|window, _| is_focused(&row(3), window)));
    assert!(ring_painted(cx), "the row brings its focus and ring back");
    assert_eq!(debug_counts().0, 10);
    step(true, cx);
    assert_eq!(focused_id(), Some(row(4)), "Tab continues from the row");
}

#[gpui::test]
fn removing_the_focused_row_parks_focus_until_it_moves_then_frees_it(cx: &mut TestAppContext) {
    let _guard = keymap_tests::SERIAL
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    let (rows, cx) = fixture(10, cx);
    step(true, cx);
    assert!(cx.update(|window, cx| focus_id(&row(3), window, cx)));
    draw(cx);
    rows.update(cx, |rows, cx| {
        rows.removed = Some(3);
        cx.notify();
    });
    draw(cx);
    assert_eq!(focused_id(), Some(row(3)), "focus is parked, not moved");
    assert_eq!(debug_counts().0, 9 + 1);
    step(true, cx);
    assert_eq!(
        focused_id(),
        Some(row(0)),
        "Tab from a removed row: first stop"
    );
    draw(cx);
    assert_eq!(debug_counts().0, 9, "the removed row's handle is gone");
    assert!(!debug_state().2.contains(&row(3)));
}

#[gpui::test]
fn tab_order_follows_rows_across_window_moves(cx: &mut TestAppContext) {
    let _guard = keymap_tests::SERIAL
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    let (rows, cx) = fixture(10, cx);
    step(true, cx);
    assert_eq!(focused_id(), Some(row(0)));
    step(true, cx);
    assert_eq!(focused_id(), Some(row(1)));
    show(&rows, 1, cx);
    for expected in 2..11 {
        step(true, cx);
        assert_eq!(focused_id(), Some(row(expected)));
    }
    for expected in (1..10).rev() {
        step(false, cx);
        assert_eq!(focused_id(), Some(row(expected)));
    }
}
