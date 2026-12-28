//! Keeps the active row of a picker in view while the arrow keys move it.

use gpui::prelude::*;
use gpui::{ScrollHandle, canvas, px};
use std::cell::Cell;
use std::rc::Rc;

/// The scroll position of the open picker's list. One is enough: the pickers
/// share the keyboard, so one of them is open at a time.
#[derive(Clone, Default)]
pub struct RowReveal {
    pub(crate) scroll: ScrollHandle,
    pending: Rc<Cell<bool>>,
}

impl RowReveal {
    /// The active row was moved by the keyboard, or the list changed under it.
    /// Moving the mouse does not ask: the row under it is already visible.
    pub(crate) fn request(&self) {
        self.pending.set(true);
    }

    /// True once after a request, for a list that knows where its rows are.
    pub(crate) fn take(&self) -> bool {
        self.pending.take()
    }

    /// Goes into the active row, which must be `relative()`.
    pub(crate) fn marker(&self) -> impl IntoElement + use<> {
        let this = self.clone();
        canvas(
            move |row, window, _| {
                if !this.pending.take() {
                    return;
                }
                let view = this.scroll.bounds();
                let shift = shift_into(
                    [f32::from(row.top()), f32::from(row.bottom())],
                    [f32::from(view.top()), f32::from(view.bottom())],
                );
                if shift != 0.0 {
                    let mut offset = this.scroll.offset();
                    offset.y += px(shift);
                    this.scroll.set_offset(offset);
                    window.on_next_frame(|window, _| window.refresh());
                }
            },
            |_, _, _, _| {},
        )
        .absolute()
        .inset_0()
    }
}

/// How far the content moves so that the row lies inside the view.
fn shift_into(row: [f32; 2], view: [f32; 2]) -> f32 {
    if row[0] < view[0] {
        view[0] - row[0]
    } else if row[1] > view[1] {
        view[1] - row[1]
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::shift_into;

    #[test]
    fn a_hidden_row_moves_just_into_view() {
        let view = [100.0, 300.0];
        assert_eq!(shift_into([120.0, 150.0], view), 0.0);
        assert_eq!(shift_into([290.0, 320.0], view), -20.0);
        assert_eq!(shift_into([70.0, 100.0], view), 30.0);
    }
}
