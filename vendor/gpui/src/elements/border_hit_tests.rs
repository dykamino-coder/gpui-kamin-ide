//! KaminIDE patch: the border of a box that clips its content belongs to the box.

use crate::{Context, Modifiers, TestAppContext, Window, div, point, prelude::*, px, size};
use std::cell::RefCell;
use std::rc::Rc;

/// Rows without a gap, each with a border and clipped content, in a list whose
/// own clip ends inside the third row.
struct Rows {
    clicked: Rc<RefCell<Vec<usize>>>,
}

impl Render for Rows {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .w(px(100.))
            .h(px(50.))
            .overflow_hidden()
            .children((0..3).map(|row| {
                let clicked = self.clicked.clone();
                div()
                    .id(row)
                    .h(px(20.))
                    .overflow_hidden()
                    .border_1()
                    .border_color(crate::transparent_black())
                    .on_click(move |_, _, _| clicked.borrow_mut().push(row))
            }))
    }
}

#[crate::test]
fn rows_that_touch_leave_no_dead_line_between_them(cx: &mut TestAppContext) {
    let clicked = Rc::new(RefCell::new(Vec::new()));
    let (_, cx) = cx.add_window_view(|_, _| Rows { clicked: clicked.clone() });
    cx.simulate_resize(size(px(200.), px(200.)));
    cx.run_until_parked();
    for y in [0.5, 10., 19.5, 20.5, 39.5, 40.5] {
        cx.simulate_click(point(px(50.), px(y)), Modifiers::default());
    }
    assert_eq!(*clicked.borrow(), [0, 0, 0, 1, 1, 2]);

    // The clip of the list still cuts its rows.
    clicked.borrow_mut().clear();
    cx.simulate_click(point(px(50.), px(50.5)), Modifiers::default());
    assert!(clicked.borrow().is_empty());
}