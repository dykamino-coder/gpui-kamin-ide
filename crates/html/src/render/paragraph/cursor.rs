//! Text reads the precomputed cascade context; geometry retains the result.

use crate::style::computed::BoxStyle;
use gpui::CursorStyle;

pub(super) fn of_text(style: &BoxStyle) -> CursorStyle {
    if let Some(cursor) = crate::interactive::hitbox::box_cursor(style) {
        return cursor;
    }
    let selection = style.tree.selection;
    if selection.control() || selection.no_select() == Some(true) {
        CursorStyle::Arrow
    } else {
        CursorStyle::IBeam
    }
}
